import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PoolConfigurationError, createPool, createTestDatabase, type PoolClient, type TestDatabase } from '@gp/db';
import { freezableProxy } from '@gp/db/src/testing';
import { ErrorCode, PlatformError, type EventEnvelope } from '@gp/contracts';
import type { Broker } from '@gp/broker';
import { TestBroker, deferred, until } from '@gp/broker/testing';
import {
  NonRetryableError, TransactionControlError, TransientError, consume, consumerMigrations, replayDeadLetters, pruneProcessedEvents, PRUNE_PROCESSED_EVENTS_SQL,
  type ConsumeOptions, type Consumer, type DeadLetterInfo, type EventHandler, type RetryInfo, type Tx,
} from './index';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase('consumer', [consumerMigrations]);
  await db.pool.query('create table effects (event_id text not null, reason text not null, at bigserial)'); // no unique key: a double effect would show
});
afterAll(async () => { await db.drop(); });

let broker: TestBroker;
let started: Consumer[] = [];
beforeEach(async () => { broker = new TestBroker(); await broker.createTopics([{ topic: 'player', partitions: 2 }]); });
afterEach(async () => {
  await Promise.all(started.map((c) => c.stop()));
  started = [];
  await broker.close();
  await db.pool.query('truncate effects, processed_events, dead_letters');
});

const KEY = 'aaaaaaaa-0000-4000-8000-000000000000';
let seq = 0;
const event = (reason: string, over: Partial<EventEnvelope> = {}): EventEnvelope => ({
  id: `player:${++seq}`, type: 'player.status_changed', version: 1, key: KEY, occurredAt: '2026-01-01T00:00:00.000Z', producer: 'player',
  payload: { playerId: KEY, from: 'active', to: 'blocked', reason, actor: 'a', selfExcludedUntil: null }, ...over,
});
const send = async (...events: EventEnvelope[]) => { for (const e of events) await broker.publish('player', e.key, e); };
type Handler = EventHandler<'player.status_changed@1'>;
const record: Handler = async (e, tx) => { await tx.query('insert into effects (event_id, reason) values ($1, $2)', [e.id, e.payload.reason]); };

const start = async (handler: Handler, over: Partial<ConsumeOptions> = {}) => {
  const retries: RetryInfo[] = [];
  const letters: DeadLetterInfo[] = [];
  const consumer = await consume({
    pool: db.pool, broker, group: 'g', topics: ['player'], handlers: { 'player.status_changed@1': handler }, ignore: ['player.created@1', 'player.kyc_level_set@1'],
    backoff: { baseMs: 1, maxMs: 5 }, hooks: { onRetry: (r) => { retries.push(r); }, onDeadLetter: (l) => { letters.push(l); } }, ...over,
  });
  started.push(consumer);
  return { consumer, retries, letters };
};
const caughtUp = () => until(async () => (await broker.lag('g', ['player'])) === 0n, 'the consumer');
const effects = async () => (await db.pool.query('select reason from effects order by at')).rows.map((r) => r.reason);
const letters = async () => (await db.pool.query('select * from dead_letters order by id')).rows;

describe('consume', () => {
  it('applies events in order and marks them in the same transaction', async () => {
    await send(event('1'), event('2'), event('3'));
    const seen: object[] = [];
    const { consumer } = await start(record, { hooks: { onProcessed: (p) => { seen.push(p); throw new Error('a hook must not matter'); } } });
    await caughtUp();
    expect(await effects()).toEqual(['1', '2', '3']);
    expect((await db.pool.query("select count(*)::int as n from processed_events where consumer = 'g'")).rows[0].n).toBe(3);
    expect(consumer.status()).toMatchObject({ running: true, processed: 3, duplicates: 0, deadLettered: 0, lastProcessedAt: expect.any(Date) });
    expect(seen).toHaveLength(3);
    expect(await consumer.lag()).toBe(0n);
    await consumer.stop();
    expect(consumer.status().running).toBe(false);
  });

  it('applies an event once however often it is published', async () => {
    const [a, b] = [event('a'), event('b')];
    await send(a, b, a, a, b);
    const { consumer } = await start(record);
    await caughtUp();
    expect(await effects()).toEqual(['a', 'b']);
    expect(consumer.status()).toMatchObject({ processed: 2, duplicates: 3 });
  });

  it('keeps consumers apart: each applies every event', async () => {
    await send(event('x'));
    await start(record);
    await start(record, { group: 'other' });
    await caughtUp();
    await until(async () => (await broker.lag('other', ['player'])) === 0n, 'the other consumer');
    expect(await effects()).toEqual(['x', 'x']);
  });

  it('a crash between the database commit and the offset commit does not repeat the effect', async () => {
    let crashes = 2;
    // The handler of `consume` has committed when it resolves; failing after that is what the broker sees of a crash.
    const crashing: Broker = {
      createTopics: (t) => broker.createTopics(t), publish: (t, k, e) => broker.publish(t, k, e), lag: (g, t) => broker.lag(g, t), resetOffsets: (g, t, o) => broker.resetOffsets(g, t, o), close: () => broker.close(),
      subscribe: (o) => broker.subscribe({ ...o, handler: async (m) => { await o.handler(m); if (crashes-- > 0) throw new Error('killed'); } }),
    };
    await send(event('1'), event('2'));
    const { consumer } = await start(record, { broker: crashing });
    await caughtUp();
    expect(await effects()).toEqual(['1', '2']);
    expect(consumer.status()).toMatchObject({ processed: 2, duplicates: 2 });
  });

  it('a crash before the database commit leaves no effect and no mark, and the event is applied later', async () => {
    let first = true;
    await send(event('1'));
    const { retries } = await start(async (e, tx) => {
      await record(e, tx);
      if (!first) return;
      first = false;
      await db.pool.query('select pg_terminate_backend($1)', [(await tx.query('select pg_backend_pid() as pid')).rows[0].pid]);
    });
    await caughtUp();
    expect(await effects()).toEqual(['1']);
    expect(retries[0]).toMatchObject({ transient: true });
  });

  it('two members that get the same event at the same time apply it once', async () => {
    const e = event('once');
    const gate = deferred();
    let inside = 0;
    const slow: Handler = async (ev, tx) => { inside++; await gate.promise; await record(ev, tx); };
    const other = new TestBroker();
    await other.createTopics([{ topic: 'player', partitions: 1 }]);
    await send(e);
    await other.publish('player', e.key, e);
    const a = await start(slow);
    const b = await start(slow, { broker: other });
    await until(() => inside === 1, 'one handler');
    await until(async () => (await db.pool.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount === 1, 'the other to wait');
    gate.resolve();
    await caughtUp();
    await until(async () => (await other.lag('g', ['player'])) === 0n, 'the other member');
    expect(await effects()).toEqual(['once']);
    expect(inside).toBe(1);
    expect(a.consumer.status().duplicates + b.consumer.status().duplicates).toBe(1);
    await other.close();
  });

  it('dead-letters what it cannot read, with the exact bytes, and goes on', async () => {
    const raws: [string | null, Buffer | null, string][] = [
      [KEY, Buffer.from([0xff, 0x00, 0xfe]), 'malformed'],
      [KEY, Buffer.from('{"a":"\\u0000"}'), 'malformed'],
      ['nul\0key', Buffer.from('x'), 'malformed'],
      [null, null, 'malformed'],
      [KEY, Buffer.alloc(0), 'malformed'],
      [KEY, Buffer.from(JSON.stringify(event('v', { version: 9 }))), 'unknown_event'],
      [KEY, Buffer.from(JSON.stringify(event('p', { payload: { playerId: KEY } }))), 'invalid_payload'],
      ['another-key', Buffer.from(JSON.stringify(event('k'))), 'malformed'],
    ];
    for (const [key, value] of raws) broker.publishRaw('player', key, value);
    await send(event('after'));
    const { letters: told, consumer } = await start(record);
    await caughtUp();
    expect(await effects()).toEqual(['after']);
    const stored = await letters();
    expect(stored).toHaveLength(raws.length);
    for (const [, value, reason] of raws) {
      expect(stored.some((l) => l.reason === reason && (value === null ? l.raw === null : l.raw !== null && Buffer.compare(l.raw, value) === 0)), String(value)).toBe(true);
    }
    expect(told).toHaveLength(raws.length);
    expect(consumer.status().deadLettered).toBe(raws.length);
    expect(stored.find((l) => l.reason === 'unknown_event')).toMatchObject({ event_id: expect.stringMatching(/^player:/), attempts: 0, resolved_at: null });
  });

  it('tries a failing handler a few times, then dead-letters the event without any effect or mark, and goes on', async () => {
    await send(event('bad'), event('good'));
    const { retries, letters: told } = await start(async (e, tx) => { await record(e, tx); if (e.payload.reason === 'bad') throw new Error('cannot apply'); }, { maxAttempts: 3 });
    await caughtUp();
    expect(await effects()).toEqual(['good']);
    expect(retries).toMatchObject([{ attempt: 1, transient: false, message: 'cannot apply' }, { attempt: 2 }]);
    expect(told).toMatchObject([{ reason: 'handler_failed', error: 'cannot apply', attempts: 3 }]);
    expect((await db.pool.query('select count(*)::int as n from processed_events')).rows[0].n).toBe(1);
  });

  it('a handler that recovers within its attempts leaves one effect', async () => {
    let failures = 2;
    await send(event('x'));
    const { consumer } = await start(async (e, tx) => { await record(e, tx); if (failures-- > 0) throw new Error('not yet'); });
    await caughtUp();
    expect(await effects()).toEqual(['x']);
    expect(consumer.status()).toMatchObject({ processed: 1, retries: 2, deadLettered: 0 });
  });

  it('dead-letters a NonRetryableError at once', async () => {
    await send(event('x'));
    const { retries, letters: told } = await start(async () => { throw new NonRetryableError('never'); });
    await caughtUp();
    expect(retries).toEqual([]);
    expect(told).toMatchObject([{ attempts: 1, error: 'never' }]);
  });

  it('never dead-letters because of an outage: it blocks the partition and goes on when the outage ends', async () => {
    let i = 0;
    const outages = [
      new TransientError('away'), Object.assign(new Error('deadlock'), { code: '40P01' }), Object.assign(new Error('lock timeout'), { code: '55P03' }),
      new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'ledger unreachable'), new TypeError('fetch failed', { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }) }),
      new Error('Connection terminated unexpectedly'),
    ];
    await send(event('1'), event('2'));
    const { retries } = await start(async (e, tx) => { const o = outages[i++]; if (o) throw o; await record(e, tx); }, { maxAttempts: 2 });
    await caughtUp();
    expect(await effects()).toEqual(['1', '2']);
    expect(await letters()).toEqual([]);
    expect(retries.map((r) => [r.transient, r.attempt])).toEqual(outages.map((_, n) => [true, n + 1]));
  });

  it('does not lose an event whose handler swallowed a failed statement', async () => {
    await send(event('x'));
    const { letters: told } = await start(async (e, tx) => { await record(e, tx); await tx.query('select * from no_such_table').catch(() => undefined); }, { maxAttempts: 2 });
    await caughtUp();
    expect(await effects()).toEqual([]);
    expect(told).toMatchObject([{ reason: 'handler_failed', error: expect.stringContaining('swallow') }]);
  });

  it.each(['ROLLBACK', 'rollback', ' /*x*/ ROLLBACK', 'select 1; ROLLBACK', 'COMMIT', 'BEGIN', "ROLLBACK; INSERT INTO effects (event_id, reason) VALUES ('stray', 'stray')", 'SAVEPOINT a', 'SET TRANSACTION READ ONLY', 'END', 'ABORT'])(
    'never loses an event silently when its handler runs %s, whether or not it hides the error', async (sql) => {
      for (const hide of [false, true]) {
        await send(event('x'));
        let error: unknown;
        const { letters: told, consumer } = await start(async (e, tx) => {
          await record(e, tx);
          await tx.query(sql).catch((err: unknown) => { error = err; if (!hide) throw err; });
        }, { maxAttempts: 2 });
        await caughtUp();
        expect(error).toBeInstanceOf(TransactionControlError);
        expect(consumer.status()).toMatchObject({ processed: 0, deadLettered: 1 });
        expect(told).toMatchObject([{ reason: 'handler_failed', error: expect.stringContaining('transaction') }]);
        await consumer.stop();
      }
      expect(await effects()).toEqual([]);
      expect((await db.pool.query('select 1 from processed_events')).rowCount).toBe(0);
    });

  it('notices a lost mark even when the statement that ended the transaction got past the check', async () => {
    // A stand-in for any way round the check: the same connection, without the guard.
    const clients: PoolClient[] = [];
    const remember = (c: PoolClient) => { clients.push(c); };
    db.pool.on('acquire', remember);
    try {
      for (const sql of ['ROLLBACK; BEGIN', 'COMMIT; BEGIN', 'ROLLBACK', 'COMMIT']) {
        await send(event(sql));
        const { retries, consumer } = await start(async (_e, tx) => {
          const { pid } = (await tx.query('select pg_backend_pid() as pid')).rows[0];
          await clients.find((c) => (c as unknown as { processID: number }).processID === pid)!.query(sql);
        }, { group: `g-${sql}` });
        await until(async () => (await consumer.lag()) === 0n, sql);
        expect(retries[0], sql).toMatchObject({ message: expect.stringContaining('ended') });
        await consumer.stop();
        await db.pool.query('truncate dead_letters');
      }
    } finally { db.pool.off('acquire', remember); }
  });

  it('allows ordinary statements, several in one string too', async () => {
    await send(event('x'));
    await start(async (e, tx) => {
      await tx.query("insert into effects (event_id, reason) values ('a', 'commit; rollback'); update effects set reason = reason || '!'");
      expect((await tx.query('select reason from effects where event_id = $1', ['a'])).rows).toEqual([{ reason: 'commit; rollback!' }]);
      await record(e, tx);
    });
    await caughtUp();
    expect(await effects()).toEqual(['commit; rollback!', 'x']);
  });

  it('a hidden or replaced transient error counts as an outage, not against the event', async () => {
    await db.pool.query('create table if not exists busy (id int primary key)');
    await db.pool.query('insert into busy values (1) on conflict do nothing');
    const attempts: Handler[] = [
      async (e, tx) => { await record(e, tx); await tx.query('select * from busy for update').catch(() => undefined); }, // hides it
      async (e, tx) => { await tx.query('select * from busy for update').catch(() => undefined); await record(e, tx); }, // and goes on: 25P02
      async (_e, tx) => { await tx.query('select * from busy for update').catch(() => { throw new Error('cannot do it'); }); }, // replaces it
    ];
    for (const attempt of attempts) {
      const holder = await db.pool.connect();
      try {
        await holder.query('begin; select * from busy for update');
        await send(event('x'));
        const { retries, letters: told, consumer } = await start(async (e, tx) => { await tx.query("set local lock_timeout = '5ms'"); await attempt(e, tx); }, { maxAttempts: 1 });
        await until(() => retries.length >= 3, 'attempts');
        expect(retries.every((r) => r.transient)).toBe(true);
        expect(told).toEqual([]);
        await holder.query('rollback');
        await caughtUp();
        expect(consumer.status()).toMatchObject({ processed: 1, deadLettered: 0 });
        await consumer.stop();
      } finally {
        await holder.query('rollback');
        holder.release();
      }
    }
    expect(await effects()).toEqual(['x', 'x']);
  });

  it('a NonRetryableError is final even after a transient failure', async () => {
    await send(event('x'));
    const { letters: told } = await start(async (_e, tx) => { await tx.query("set local statement_timeout = '1ms'; select pg_sleep(1)").catch(() => { throw new NonRetryableError('no'); }); });
    await caughtUp();
    expect(told).toMatchObject([{ error: 'no', attempts: 1 }]);
  });

  it('rolls back a handler that takes too long, keeps it off the connection, and tries again', async () => {
    const gate = deferred();
    let late: Promise<unknown> | undefined;
    await send(event('x'));
    let first = true;
    await start(async (e, tx) => {
      await record(e, tx);
      if (!first) return;
      first = false;
      await gate.promise;
      late = tx.query('select 1').then(() => 'ran', (err: Error) => err.message);
      await late;
    }, { handlerTimeoutMs: 50 });
    await caughtUp();
    gate.resolve();
    await until(() => late !== undefined, 'the late query');
    expect(await late).toMatch(/over/);
    expect(await effects()).toEqual(['x']);
  });

  it('refuses queries after the handler has returned', async () => {
    let kept: Tx | undefined;
    await send(event('x'));
    await start(async (_e, tx) => { kept = tx; });
    await caughtUp();
    await expect(kept!.query('select 1')).rejects.toThrow(/over/);
  });

  it('treats the same id with other content as a fault, not as a duplicate', async () => {
    const a = event('original');
    await send(a, { ...a, payload: { ...(a.payload as object), reason: 'different' } });
    const { letters: told } = await start(record);
    await caughtUp();
    expect(await effects()).toEqual(['original']);
    expect(told).toMatchObject([{ reason: 'id_conflict', eventId: a.id }]);
  });

  it('stores a dead letter once, however often the message is delivered', async () => {
    let crashes = 3;
    const crashing = { subscribe: (o: any) => broker.subscribe({ ...o, handler: async (m: any) => { await o.handler(m); if (crashes-- > 0) throw new Error('killed'); } }), lag: broker.lag.bind(broker) } as unknown as Broker;
    broker.publishRaw('player', 'k', Buffer.from('junk'));
    const { letters: told } = await start(record, { broker: crashing });
    await caughtUp();
    expect(await letters()).toHaveLength(1);
    expect(told).toHaveLength(1);
  });

  it('a dead letter that cannot be stored blocks the partition instead of being dropped', async () => {
    await db.pool.query('alter table dead_letters rename to dead_letters_away');
    broker.publishRaw('player', KEY, Buffer.from('junk'));
    const { retries } = await start(record);
    try {
      await until(() => retries.length >= 2, 'failed attempts');
      expect(await broker.lag('g', ['player'])).toBe(1n);
    } finally {
      await db.pool.query('alter table dead_letters_away rename to dead_letters');
    }
    await caughtUp();
    expect(await letters()).toHaveLength(1);
  });

  it('recovers from a database connection that freezes without closing', async () => {
    const proxy = await freezableProxy(db.url);
    const pool = createPool(proxy.url, { onError: () => undefined, queryTimeoutMs: 300 });
    let freeze = true;
    await send(event('1'), event('2'));
    const { consumer } = await start(async (e, tx) => { if (freeze) { freeze = false; proxy.freeze(); } await record(e, tx); }, { pool, handlerTimeoutMs: 500 });
    await caughtUp();
    expect(await effects()).toEqual(['1', '2']);
    await consumer.stop();
    await pool.end();
    await proxy.close();
  });

  it('stop() finishes the event in hand, and does not wait for the backoff of a failing one', async () => {
    const gate = deferred();
    let inside = false;
    await send(event('1'), event('2'));
    const { consumer } = await start(async (e, tx) => { inside = true; await gate.promise; await record(e, tx); });
    await until(() => inside, 'the handler');
    const stopping = Promise.all([consumer.stop(), consumer.stop()]);
    gate.resolve();
    await stopping;
    expect(await effects()).toEqual(['1']);
    const { consumer: failing, retries } = await start(async () => { throw new Error('no'); }, { backoff: { baseMs: 1e9, maxMs: 1e9 } });
    await until(() => retries.length === 1, 'a failure');
    await failing.stop(); // the test times out if it waits for the backoff
    expect(await letters()).toEqual([]);
    expect(await broker.lag('g', ['player'])).toBe(1n);
  });

  it('refuses to start with events that nobody decided about', async () => {
    const base = { pool: db.pool, broker, group: 'g', topics: ['player'] };
    const h = { 'player.status_changed@1': record };
    const cases: [Partial<ConsumeOptions>, RegExp][] = [
      [{ handlers: h }, /no handler for player.created@1, player.kyc_level_set@1/],
      [{ handlers: { ...h, 'ledger.entry.posted@1': async () => undefined }, ignore: ['player.created@1', 'player.kyc_level_set@1'] }, /ledger.entry.posted@1 is not an event of the subscribed topics/],
      [{ handlers: h, ignore: ['player.created@1', 'player.kyc_level_set@1', 'player.status_changed@1'] }, /both/],
      [{ handlers: h, ignore: ['player.kyc_level_set@1', 'player.created@2' as never] }, /player.created@2/],
      [{ handlers: h, topics: ['player.status_changed'] }, /no registered event/],
      [{ handlers: h, ignore: ['player.created@1', 'player.kyc_level_set@1'], maxAttempts: 0 }, /maxAttempts/],
      [{ handlers: h, ignore: ['player.created@1', 'player.kyc_level_set@1'], handlerTimeoutMs: 0 }, /handlerTimeoutMs/],
    ];
    for (const [over, message] of cases) await expect(consume({ ...base, handlers: {}, ...over })).rejects.toThrow(message);
  });

  it('refuses a pool without a client-side query timeout', async () => {
    const pool = createPool(db.url);
    await expect(start(record, { pool })).rejects.toBeInstanceOf(PoolConfigurationError);
    await pool.end();
  });

  it('skips ignored events without a trace', async () => {
    await send(event('x', { type: 'player.created', payload: { playerId: KEY, jurisdiction: 'MT' } }), event('y'));
    const { consumer } = await start(record);
    await caughtUp();
    expect(await effects()).toEqual(['y']);
    expect(consumer.status().processed).toBe(1);
  });
});

describe('replayDeadLetters', () => {
  const handlers = { 'player.status_changed@1': record };
  /** Three events of which the first and third are dead-lettered. */
  const withLetters = async () => {
    await send(event('a'), event('b'), event('c'));
    const { consumer } = await start(async (e, tx) => { if (e.payload.reason !== 'b') throw new NonRetryableError('bug'); await record(e, tx); });
    await caughtUp();
    await consumer.stop();
    return (await letters()).map((l) => l.id as string);
  };

  it('applies dead letters once the cause is gone, and marks them', async () => {
    const ids = await withLetters();
    expect(await replayDeadLetters({ pool: db.pool, group: 'g', handlers, ids: [ids[1]!] })).toEqual({ resolved: [ids[1]], failed: [], skipped: [] });
    expect(await replayDeadLetters({ pool: db.pool, group: 'g', handlers })).toEqual({ resolved: [ids[0]], failed: [], skipped: [] });
    expect(await replayDeadLetters({ pool: db.pool, group: 'g', handlers })).toEqual({ resolved: [], failed: [], skipped: [] });
    expect(await effects()).toEqual(['b', 'c', 'a']);
    expect((await letters()).every((l) => l.resolved_at !== null)).toBe(true);
    expect(await replayDeadLetters({ pool: db.pool, group: 'other', handlers })).toEqual({ resolved: [], failed: [], skipped: [] });
  });

  it('keeps what still fails, without any effect', async () => {
    const ids = await withLetters();
    broker.publishRaw('player', KEY, Buffer.from('junk'));
    const { consumer } = await start(record);
    await caughtUp();
    await consumer.stop();
    const r = await replayDeadLetters({ pool: db.pool, group: 'g', handlers: { 'player.status_changed@1': async (e, tx) => { await record(e, tx); if (e.payload.reason === 'a') throw new Error('still'); } } });
    expect(r.resolved).toEqual([ids[1]]);
    expect(r.failed).toEqual([{ id: ids[0], error: 'still' }, { id: expect.any(String), error: expect.stringContaining('malformed') }]);
    expect(await effects()).toEqual(['b', 'c']);
    expect((await replayDeadLetters({ pool: db.pool, group: 'g', handlers: {} })).failed[0]!.error).toMatch(/no handler/);
  });

  it('two replays at the same time apply each event once', async () => {
    await withLetters();
    const results = await Promise.all([1, 2, 3].map(() => replayDeadLetters({ pool: db.pool, group: 'g', handlers })));
    expect(results.flatMap((r) => r.failed)).toEqual([]);
    expect((await effects()).sort()).toEqual(['a', 'b', 'c']);
  });

  it('leaves resolved dead letters alone, even when asked for by id and the mark is gone', async () => {
    const ids = await withLetters();
    await db.pool.query('update dead_letters set resolved_at = now() where id = $1', [ids[0]]);
    await db.pool.query('truncate processed_events');
    expect(await replayDeadLetters({ pool: db.pool, group: 'g', handlers, ids: [ids[0]!] })).toEqual({ resolved: [], failed: [], skipped: [] });
    expect(await replayDeadLetters({ pool: db.pool, group: 'g', handlers, limit: 1 }), 'nor do they use up the limit').toEqual({ resolved: [ids[1]], failed: [], skipped: [] });
    expect(await effects()).toEqual(['b', 'c']);
  });

  it('leaves alone what is resolved while the replay runs', async () => {
    const ids = await withLetters();
    const resolving: Handler = async (e, tx) => { await record(e, tx); await db.pool.query('update dead_letters set resolved_at = now() where id = $1', [ids[1]]); };
    expect(await replayDeadLetters({ pool: db.pool, group: 'g', handlers: { 'player.status_changed@1': resolving } })).toEqual({ resolved: [ids[0]], failed: [], skipped: [] });
    expect(await effects()).toEqual(['b', 'a']);
  });

  it('rows that keep failing do not block newer ones for ever: they are skipped, reported, and still replayed when named', async () => {
    const KEEPS = 5;
    for (let i = 0; i < KEEPS; i++) await send(event(`bad${i}`));
    await send(event('good'));
    const { consumer } = await start(async () => { throw new NonRetryableError('bug'); });
    await caughtUp();
    await consumer.stop();
    let cured = false;
    const picky: Handler = async (e, tx) => { if (!cured && e.payload.reason.startsWith('bad')) throw new Error('still'); await record(e, tx); };
    const replay = (over = {}) => replayDeadLetters({ pool: db.pool, group: 'g', handlers: { 'player.status_changed@1': picky }, limit: KEEPS, maxReplayAttempts: 3, ...over });
    const bad = (await letters()).filter((l) => JSON.parse(l.raw).payload.reason !== 'good').map((l) => l.id as string).sort((a, b) => Number(a) - Number(b));
    for (let i = 0; i < 3; i++) expect(await replay()).toMatchObject({ resolved: [], failed: expect.objectContaining({ length: KEEPS }), skipped: i < 2 ? [] : bad });
    expect((await letters()).filter((l) => l.replay_attempts === 3)).toHaveLength(KEEPS);
    expect(await replay()).toMatchObject({ resolved: [expect.any(String)], failed: [], skipped: bad });
    expect(await effects()).toEqual(['good']);
    cured = true;
    expect(await replay({ ids: [bad[0]!] })).toMatchObject({ resolved: [bad[0]] });
    expect(await replay({ maxReplayAttempts: 10 })).toMatchObject({ resolved: bad.slice(1), skipped: [] });
  });

  it('replays the oldest first, by the time they were stored', async () => {
    const ids = await withLetters();
    await db.pool.query("update dead_letters set created_at = now() - interval '1 day' where id = $1", [ids[1]]);
    expect((await replayDeadLetters({ pool: db.pool, group: 'g', handlers, limit: 1 })).resolved).toEqual([ids[1]]);
  });

  it('does not apply an event again that was applied in the meantime', async () => {
    const e = event('late');
    await send(e);
    const { consumer } = await start(async () => { throw new NonRetryableError('bug'); });
    await caughtUp();
    await consumer.stop();
    await send(e); // the relay published it twice
    await start(record);
    await caughtUp();
    expect((await replayDeadLetters({ pool: db.pool, group: 'g', handlers })).resolved).toHaveLength(1);
    expect(await effects()).toEqual(['late']);
  });
});

describe('pruneProcessedEvents', () => {
  it('keeps the mark of an event with an open dead letter, or a replay would apply it twice', async () => {
    const [applied, plain, recent] = [event('applied'), event('plain'), event('recent')];
    await send(applied);
    const { consumer } = await start(async () => { throw new NonRetryableError('bug'); });
    await caughtUp();
    await consumer.stop();
    await send(applied, plain, recent); // `applied` again, as after a lost acknowledgement
    await start(record);
    await caughtUp();
    await db.pool.query("update processed_events set processed_at = now() - interval '61 days' where event_id <> $1", [recent.id]);
    await db.pool.query("insert into processed_events (consumer, event_id, fingerprint, processed_at) values ('other', 'player:1', 'x', now() - interval '61 days')");
    const prune = () => pruneProcessedEvents(db.pool, 'g', 60 * 86_400_000);
    expect(await prune()).toBe(1);
    expect((await db.pool.query('select event_id from processed_events order by processed_at')).rows.map((r) => r.event_id).sort()).toEqual(['player:1', applied.id, recent.id].sort());
    expect((await replayDeadLetters({ pool: db.pool, group: 'g', handlers: { 'player.status_changed@1': record } })).resolved).toHaveLength(1);
    expect(await effects()).toEqual(['applied', 'plain', 'recent']);
    expect(await prune(), 'once the dead letter is resolved, the mark goes too').toBe(1);
    for (const bad of [0, -1, 1.5]) await expect(pruneProcessedEvents(db.pool, 'g', bad)).rejects.toThrow(/olderThanMs/);
  });

  it('the statement in the runbook is the one that is tested here', () => {
    const squeeze = (s: string) => s.replace(/--.*$/gm, '').replace(/\s+/g, ' ');
    const runbook = squeeze(readFileSync(new URL('../../../docs/runbooks/transport-operations.md', import.meta.url), 'utf8'));
    expect(runbook).toContain(squeeze(PRUNE_PROCESSED_EVENTS_SQL).replace('$1', "'rules-counters'").replace("$2 * interval '1 millisecond'", "interval '60 days'").trim());
  });
});
