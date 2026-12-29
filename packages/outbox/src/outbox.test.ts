import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { ErrorCode } from '@gp/contracts';
import { MAX_PAYLOAD_BYTES, drain, drainExclusive, enqueue, enqueueEvent, outboxLag, outboxMigrations, type OutboxMessage } from './index';

let db: TestDatabase | undefined;
beforeAll(async () => { db = await createTestDatabase('outbox', [outboxMigrations]); });
afterAll(async () => { await db?.drop(); });

describe('outbox', () => {
  it('publishes committed events in order and marks them published', async () => {
    await withTx(db!.pool, async (c) => {
      await enqueue(c, 't.one', 'k1', { n: 1n });
      await enqueue(c, 't.two', 'k2', { n: 2 });
    });
    const seen: OutboxMessage[] = [];
    const count = await drain(db!.pool, { publish: async (m) => { seen.push(m); } });
    expect(count).toBe(2);
    expect(seen.map((m) => m.topic)).toEqual(['t.one', 't.two']);
    expect(seen[0]!.payload).toEqual({ n: '1' });
    expect(await drain(db!.pool, { publish: async () => {} })).toBe(0);
  });

  it('never publishes events from a rolled-back transaction', async () => {
    await expect(withTx(db!.pool, async (c) => {
      await enqueue(c, 't.lost', 'k', {});
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const seen: OutboxMessage[] = [];
    await drain(db!.pool, { publish: async (m) => { seen.push(m); } });
    expect(seen).toEqual([]);
    const { rows } = await db!.pool.query("select count(*)::int as n from outbox where topic = 't.lost'");
    expect(rows[0].n).toBe(0);
  });

  it('leaves events unpublished when the publisher fails, then retries them', async () => {
    await withTx(db!.pool, (c) => enqueue(c, 't.retry', 'k', {}));
    await expect(drain(db!.pool, { publish: async () => { throw new Error('broker down'); } })).rejects.toThrow('broker down');
    const { rows } = await db!.pool.query("select published_at from outbox where topic = 't.retry'");
    expect(rows[0].published_at).toBeNull();
    const seen: OutboxMessage[] = [];
    expect(await drain(db!.pool, { publish: async (m) => { seen.push(m); } })).toBe(1);
    expect(seen[0]!.topic).toBe('t.retry');
  });

  it('throws a clear error when payload is undefined', async () => {
    await expect(enqueue(db!.pool, 't.undef', 'k', undefined)).rejects.toThrow(/payload/);
  });

  it('respects the batch limit', async () => {
    await withTx(db!.pool, async (c) => {
      for (let i = 0; i < 3; i++) await enqueue(c, 't.batch', `k${i}`, { i });
    });
    const pub = { publish: async () => {} };
    expect(await drain(db!.pool, pub, 2)).toBe(2);
    expect(await drain(db!.pool, pub, 2)).toBe(1);
  });

  it('concurrent drains publish each event exactly once (skip locked)', async () => {
    await withTx(db!.pool, async (c) => {
      for (let i = 0; i < 4; i++) await enqueue(c, 't.conc', `k${i}`, { i });
    });
    const mk = () => {
      const ids: number[] = [];
      return { ids, publish: async (m: OutboxMessage) => { await new Promise((r) => setTimeout(r, 50)); if (m.topic === 't.conc') ids.push(m.id); } };
    };
    const a = mk(), b = mk();
    await Promise.all([drain(db!.pool, a, 2), drain(db!.pool, b, 2)]);
    const all = [...a.ids, ...b.ids];
    expect(all).toHaveLength(4);
    expect(new Set(all).size).toBe(4);
    expect(a.ids.filter((i) => b.ids.includes(i))).toEqual([]);
  });
});

/** Polls until `cond` holds; fails after a generous deadline. */
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe('events with version and partition key', () => {
  let own: TestDatabase | undefined;
  beforeAll(async () => { own = await createTestDatabase('outbox_ex', [outboxMigrations]); });
  afterAll(async () => { await own?.drop(); });
  const pool = () => own!.pool;
  const collect = () => { const seen: OutboxMessage[] = []; return { seen, publish: async (m: OutboxMessage) => { seen.push(m); } }; };
  const n = (m: OutboxMessage) => (m.payload as { n: number }).n;
  const add = async (count: number, key: (i: number) => string = () => 'k') => {
    await withTx(pool(), async (c) => { for (let i = 0; i < count; i++) await enqueue(c, 't', key(i), { n: i }); });
  };

  it('carries version, partition key and creation time, with defaults', async () => {
    await enqueue(pool(), 't', 'bet', { a: 1 });
    await enqueue(pool(), 't', 'bet', { a: 1 }, { version: 3, partitionKey: 'player' });
    const pub = collect();
    await drain(pool(), pub);
    expect(pub.seen).toMatchObject([{ key: 'bet', version: 1, partitionKey: 'bet' }, { key: 'bet', version: 3, partitionKey: 'player' }]);
    expect(pub.seen[0]!.createdAt).toBeInstanceOf(Date);
  });

  it('refuses events that a broker could never accept', async () => {
    const bad: [string, string, unknown, object, RegExp][] = [
      ['', 'k', {}, {}, /topic/], ['t'.repeat(101), 'k', {}, {}, /topic/], ['t', '', {}, {}, /key/], ['t', 'k'.repeat(201), {}, {}, /key/],
      ['t', 'k', {}, { partitionKey: '' }, /partitionKey/], ['t', 'k', {}, { version: 0 }, /version/], ['t', 'k', {}, { version: 1.5 }, /version/],
      ['t', 'k', { x: 'é'.repeat(MAX_PAYLOAD_BYTES / 2) }, {}, /exceeds/],
    ];
    for (const [topic, key, payload, opts, message] of bad) await expect(enqueue(pool(), topic, key, payload, opts)).rejects.toThrow(message);
    expect((await outboxLag(pool())).unpublished).toBe(0);
  });

  it.each([['drain', drain], ['drainExclusive', drainExclusive]] as const)('%s keeps what was published before a failure and resumes at the failed event', async (name, fn) => {
    await add(5);
    const sent: number[] = [];
    let broken = true;
    const publish = async (m: OutboxMessage) => { if (broken && n(m) === 2) throw new Error('broker down'); sent.push(n(m)); };
    if (name === 'drain') await expect(fn(pool(), { publish })).rejects.toThrow('broker down');
    else expect(await fn(pool(), { publish })).toMatchObject({ leader: true, published: [{ topic: 't' }, { topic: 't' }], more: true, failure: { error: new Error('broker down') } });
    expect((await outboxLag(pool())).unpublished).toBe(3);
    broken = false;
    await fn(pool(), { publish });
    expect(sent).toEqual([0, 1, 2, 3, 4]);
  });

  it('drainExclusive lets one caller publish and turns the others away', async () => {
    await add(3);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const a: number[] = [];
    const first = drainExclusive(pool(), { publish: async (m) => { a.push(n(m)); await gate; } });
    await until(() => a.length === 1, 'the first publish');
    const other = collect();
    expect(await drainExclusive(pool(), other)).toEqual({ leader: false, published: [], more: false });
    expect(other.seen).toEqual([]);
    release();
    expect((await first).published).toHaveLength(3);
    expect(await drainExclusive(pool(), other)).toEqual({ leader: true, published: [], more: false });
  });

  it('keeps the order of every key with four competing drainers', async () => {
    await add(200, (i) => `k${i % 7}`);
    const sent: { key: string; n: number }[] = [];
    const publish = async (m: OutboxMessage) => { sent.push({ key: m.key, n: n(m) }); };
    const worker = async () => {
      while ((await outboxLag(pool())).unpublished > 0) await drainExclusive(pool(), { publish }, { batch: 9 });
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    expect(sent.map((s) => s.n)).toEqual(Array.from({ length: 200 }, (_, i) => i));
  });

  it('waits for the rows of a plain drain instead of overtaking them', async () => {
    await add(4);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const sent: number[] = [];
    const plain = drain(pool(), { publish: async (m) => { await gate; sent.push(n(m)); } }, 2);
    await until(async () => (await pool().query("select 1 from pg_locks where relation = 'outbox'::regclass and mode = 'RowShareLock' and granted")).rowCount! > 0, 'the plain drain to hold its rows');
    const exclusive = drainExclusive(pool(), { publish: async (m) => { sent.push(n(m)); } });
    await until(async () => (await pool().query('select 1 from pg_locks where not granted')).rowCount! > 0, 'the exclusive drain to wait');
    release();
    await Promise.all([plain, exclusive]);
    expect(sent).toEqual([0, 1, 2, 3]);
  });

  it('a successor takes over from the first unpublished event when the holder loses its connection', async () => {
    await add(6);
    const sent: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // The holder publishes 0-2, loses its connection, and goes on publishing as a zombie until it notices.
    const holder = drainExclusive(pool(), { publish: async (m) => { sent.push(n(m)); if (n(m) === 2) await gate; } });
    const outcome = holder.then(() => 'committed', () => 'failed');
    await until(() => sent.length === 3, 'three publishes');
    await pool().query("select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())");
    const next = { publish: async (m: OutboxMessage) => { sent.push(n(m)); if (n(m) === 1) release(); } };
    await until(async () => (await drainExclusive(pool(), next)).published.length === 6, 'the successor');
    expect(await outcome).toBe('failed');
    expect([...new Set(sent)], 'first occurrences are in order').toEqual([0, 1, 2, 3, 4, 5]);
    expect(sent.length, 'duplicates are expected').toBeGreaterThan(6);
    expect((await outboxLag(pool())).unpublished).toBe(0);
  });

  it('the database ends a holder that hangs, and frees the lock', async () => {
    await add(1);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let started = false;
    const hung = drainExclusive(pool(), { publish: async () => { started = true; await gate; } }, { idleTimeoutMs: 100 }).then(() => 'committed', () => 'failed');
    await until(() => started, 'the hanging publish');
    const pub = collect();
    await until(async () => (await drainExclusive(pool(), pub)).published.length === 1, 'the lock to be freed');
    release();
    expect(await hung).toBe('failed');
  });

  it('starts no further event once the batch has used its time, but always makes progress', async () => {
    await add(3);
    const pub = collect();
    expect(await drainExclusive(pool(), pub, { maxBatchMs: 0 })).toMatchObject({ published: [{}], more: true });
    expect(await drainExclusive(pool(), pub)).toMatchObject({ published: [{}, {}], more: false });
    expect(pub.seen.map(n)).toEqual([0, 1, 2]);
  });

  it('reports the backlog and its age', async () => {
    expect(await outboxLag(pool())).toEqual({ unpublished: 0, oldestAgeMs: null });
    await add(2);
    await pool().query("update outbox set created_at = now() - interval '1 hour' where id = (select min(id) from outbox where published_at is null)");
    const lag = await outboxLag(pool());
    expect(lag.unpublished).toBe(2);
    expect(lag.oldestAgeMs).toBeGreaterThanOrEqual(3_600_000);
    await drain(pool(), collect());
  });
});

describe('enqueueEvent', () => {
  const ID = 'aaaaaaaa-0000-4000-8000-000000000000';
  const reserved = { betId: 'b1', roundId: 'r1', playerId: 'p1', currency: 'USD', amount: 9223372036854775807n, payout: null, state: 'RESERVED' };
  const wallet = { type: 'wallet.reservation.reserved', version: 1, key: 'b1', producer: 'wallet' };
  const rows = async () => (await db!.pool.query('select topic, msg_key, partition_key, version, payload from outbox order by id')).rows;
  beforeEach(async () => { await db!.pool.query('truncate outbox'); });

  it('stores a valid event under the partition key that its contract prescribes', async () => {
    await enqueueEvent(db!.pool, { ...wallet, payload: reserved });
    expect(await rows()).toEqual([{ topic: 'wallet.reservation.reserved', msg_key: 'b1', partition_key: 'p1', version: 1, payload: { ...reserved, amount: '9223372036854775807' } }]);
  });

  it('refuses what consumers would refuse, before anything is written, without quoting the payload', async () => {
    const created = { type: 'player.created', version: 1, key: ID, producer: 'player' };
    const cases: [string, Parameters<typeof enqueueEvent>[1], RegExp][] = [
      ['wrong value', { ...wallet, payload: { ...reserved, currency: 'secret' } }, /wallet\.reservation\.reserved@1.*currency/],
      ['missing field', { ...wallet, payload: { ...reserved, roundId: undefined } }, /roundId/],
      ['extra field', { ...wallet, payload: { ...reserved, note: 'secret' } }, /unrecognized/],
      ['no payload', { ...wallet, payload: undefined }, /payload/],
      ['circular', { ...wallet, payload: (() => { const o: Record<string, unknown> = {}; o.o = o; return o; })() }, /payload/],
      ['unknown version', { ...created, version: 9, payload: { playerId: ID, jurisdiction: 'MT' } }, /player\.created@9.*registered/],
      ['unknown type', { ...created, type: 'player.vanished', payload: {} }, /registered/],
      ['event of another service', { ...created, producer: 'wallet', payload: { playerId: ID, jurisdiction: 'MT' } }, /registered/],
    ];
    for (const [name, event, message] of cases) {
      const e: any = await enqueueEvent(db!.pool, event).catch((x: unknown) => x);
      expect(e, name).toMatchObject({ name: 'PlatformError', code: ErrorCode.INTERNAL, message: expect.stringMatching(message) });
      expect(JSON.stringify([e.message, e.detail]), name).not.toContain('secret');
    }
    expect(await rows()).toEqual([]);
  });
});
