import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PoolConfigurationError, createPool, createTestDatabase, createTransportPool, withTx, type TestDatabase } from '@gp/db';
import { freezableProxy } from '@gp/db/src/testing';
import { enqueue, outboxLag, outboxMigrations } from '@gp/outbox';
import type { Broker } from '@gp/broker';
import { TestBroker, deferred, until } from '@gp/broker/testing';
import { EVENT_TOPICS, parseEvent, type EventEnvelope } from '@gp/contracts';
import { OutboxRelay, type RelayError, type RelayOptions } from './index';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('relay', [outboxMigrations]); });
afterAll(async () => { await db.drop(); });

const PLAYERS = ['a', 'b', 'c'].map((c) => `${c.repeat(8)}-0000-4000-8000-000000000000`);
const running: OutboxRelay[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((r) => r.stop()));
  await db.pool.query('truncate outbox');
});

const newBroker = async () => { const b = new TestBroker(); await b.createTopics(EVENT_TOPICS.map((topic) => ({ topic }))); return b; };
const relay = (broker: Broker, opts: Partial<RelayOptions> = {}): { relay: OutboxRelay; errors: RelayError[] } => {
  const errors: RelayError[] = [];
  const r = new OutboxRelay({ pool: db.pool, broker, producer: 'player', pollIntervalMs: 5, backoff: { baseMs: 2, maxMs: 20 }, ...opts, hooks: { onError: (e) => { errors.push(e); }, ...opts.hooks } });
  running.push(r);
  return { relay: r, errors };
};
let n = 0;
/** `count` status changes, spread over the players; `reason` numbers them. */
const add = async (count: number): Promise<void> => {
  await withTx(db.pool, async (c) => {
    for (let i = 0; i < count; i++) {
      const id = PLAYERS[n % PLAYERS.length]!;
      await enqueue(c, 'player.status_changed', id, { playerId: id, from: 'active', to: 'blocked', reason: String(n++), actor: 'test', selfExcludedUntil: null });
    }
  });
};
const drained = async () => (await outboxLag(db.pool)).unpublished === 0;
const stored = (b: TestBroker) => b.messages('player').map((m) => JSON.parse(m.value!.toString()) as EventEnvelope<{ reason: string }>);
/** Checks that the topic holds the last `count` events: none missing, and first occurrences in order for every key. */
const expectComplete = (b: TestBroker, count: number) => {
  for (const key of PLAYERS) {
    const numbers = stored(b).filter((e) => e.key === key).map((e) => Number(e.payload.reason));
    const want = Array.from({ length: count }, (_, i) => n - count + i).filter((i) => PLAYERS[i % PLAYERS.length] === key);
    expect([...new Set(numbers)]).toEqual(want);
  }
};
/** A broker whose publish goes through `before`. */
const wrap = (inner: TestBroker, before: (e: EventEnvelope) => Promise<void> | void): Broker => ({
  createTopics: (t) => inner.createTopics(t), subscribe: (o) => inner.subscribe(o), lag: (g, t) => inner.lag(g, t), resetOffsets: (g, t, o) => inner.resetOffsets(g, t, o), close: () => inner.close(),
  publish: async (topic, key, e) => { await before(e); await inner.publish(topic, key, e); },
});

describe('OutboxRelay', () => {
  it('publishes committed rows as valid envelopes, on the topic of the aggregate and keyed for order', async () => {
    const b = await newBroker();
    await enqueue(db.pool, 'player.created', PLAYERS[0]!, { playerId: PLAYERS[0], jurisdiction: 'MT' }, { partitionKey: PLAYERS[0] });
    const published: object[] = [];
    const { relay: r } = relay(b, { hooks: { onPublished: (p) => { published.push(p); } } });
    r.start();
    r.start();
    await until(() => published.length > 0, 'the event');
    const row = (await db.pool.query('select id, created_at from outbox')).rows[0];
    const [m] = b.messages('player');
    expect(parseEvent(m!.value, m)).toMatchObject({
      ok: true, name: 'player.created@1',
      event: { id: `player:${row.id}`, key: PLAYERS[0], producer: 'player', occurredAt: row.created_at.toISOString(), payload: { jurisdiction: 'MT' } },
    });
    expect(published).toEqual([{ count: 1, lastId: Number(row.id), byType: { 'player.created': 1 } }]);
    expect(r.status()).toMatchObject({ state: 'running', leader: true, consecutiveFailures: 0, lastError: null });
    expect(await r.lag()).toEqual({ unpublished: 0, oldestAgeMs: null });
    await r.stop();
    expect(r.status().state).toBe('stopped');
    expect(() => r.start()).toThrow(/stopped/);
  });

  it('rides out a broker outage: backs off, loses nothing, keeps the order, then reports health again', async () => {
    const b = await newBroker();
    const { relay: r, errors } = relay(b, { batch: 7 });
    r.start();
    await add(20);
    await until(drained, 'the first events');
    b.setAvailable(false);
    await add(20);
    await until(() => errors.length >= 4, 'repeated failures');
    expect(errors.map((e) => e.consecutiveFailures).slice(0, 4)).toEqual([1, 2, 3, 4]);
    expect(errors[0]).toMatchObject({ stage: 'publish', topic: 'player', eventId: expect.stringMatching(/^player:\d+$/) });
    expect(await r.lag()).toMatchObject({ unpublished: 20, oldestAgeMs: expect.any(Number) });
    b.setAvailable(true);
    await until(drained, 'recovery');
    await until(() => r.status().consecutiveFailures === 0, 'health');
    expectComplete(b, 40);
  });

  it('publishes again when an acknowledgement is lost', async () => {
    const b = await newBroker();
    b.loseNextAck();
    await add(5);
    relay(b).relay.start();
    await until(drained, 'all events');
    expect(stored(b)).toHaveLength(6);
    expectComplete(b, 5);
  });

  it('several instances never publish at the same time, and one takes over when another stops', async () => {
    const b = await newBroker();
    let active = 0;
    let most = 0;
    const counted = wrap(b, async () => { most = Math.max(most, ++active); await new Promise((r) => setTimeout(r, 1)); active--; });
    const rs = [relay(counted, { batch: 5 }), relay(counted, { batch: 5 }), relay(counted, { batch: 5 })];
    rs.forEach((x) => x.relay.start());
    await add(60);
    await until(async () => (await outboxLag(db.pool)).unpublished < 40, 'some progress');
    await rs[0]!.relay.stop();
    await until(drained, 'the others');
    expect(most).toBe(1);
    expect(stored(b), 'no duplicate without a failure').toHaveLength(60);
    expectComplete(b, 60);
  });

  it('the holder loses its database connection mid-batch: nothing is lost, order holds', async () => {
    const b = await newBroker();
    let kills = 0;
    const deadly = wrap(b, async () => {
      if (stored(b).length === 10 && kills++ === 0) {
        await db.pool.query("select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())");
      }
    });
    await add(30);
    const { relay: r, errors } = relay(deadly);
    const { relay: other } = relay(deadly);
    r.start();
    other.start();
    await until(drained, 'all events');
    expect(kills).toBeGreaterThan(0);
    expectComplete(b, 30);
    expect(stored(b).length).toBeGreaterThan(30);
    expect(errors.every((e) => e.stage === 'database')).toBe(true);
  });

  it('recovers from a database connection that freezes without closing', async () => {
    const proxy = await freezableProxy(db.url);
    const pool = createPool(proxy.url, { onError: () => undefined, queryTimeoutMs: 300 });
    const b = await newBroker();
    const { relay: r, errors } = relay(b, { pool });
    try {
      r.start();
      await add(3);
      await until(drained, 'the first events');
      proxy.freeze();
      await until(() => errors.length > 0, 'the frozen connection to be noticed');
      await add(3);
      await until(drained, 'the rest');
      expectComplete(b, 6);
    } finally {
      await r.stop();
      await pool.end();
      await proxy.close();
    }
  });

  it('has the database end its transaction after twice the publish timeout', async () => {
    const b = await newBroker();
    const limits: unknown[] = [];
    const spied = createTransportPool(db.url);
    spied.on('connect', (c) => {
      const query = c.query.bind(c) as (...args: unknown[]) => unknown;
      c.query = ((...args: unknown[]) => { if (String(args[0]).includes('idle_in_transaction_session_timeout')) limits.push((args[1] as unknown[])[0]); return query(...args); }) as typeof c.query;
    });
    const { relay: r } = relay(b, { pool: spied, publishTimeoutMs: 1234 });
    r.start();
    await until(() => r.status().lastPassAt !== null, 'a pass');
    await r.stop();
    await spied.end();
    expect(new Set(limits)).toEqual(new Set(['2468']));
  });

  it('refuses a pool without a client-side query timeout', async () => {
    const b = await newBroker();
    for (const pool of [createPool(db.url), createPool(db.url, { queryTimeoutMs: 0 })]) {
      expect(() => new OutboxRelay({ pool, broker: b, producer: 'player' })).toThrow(PoolConfigurationError);
      await pool.end();
    }
  });

  it('stop() returns in bounded time while its database connection is frozen', async () => {
    const proxy = await freezableProxy(db.url);
    const pool = createTransportPool(proxy.url, { onError: () => undefined, queryTimeoutMs: 300 });
    const b = await newBroker();
    // Frozen in the middle of a batch: the event is published and cannot be marked.
    const { relay: r } = relay(wrap(b, () => { proxy.freeze(); }), { pool });
    try {
      await add(1);
      r.start();
      await until(() => stored(b).length === 1, 'the publish');
      const started = Date.now();
      await r.stop();
      expect(Date.now() - started, 'the update and the rollback each give up after 300 ms').toBeLessThan(2_000);
      expect(r.status()).toMatchObject({ state: 'stopped', lastError: 'Query read timeout' });
    } finally {
      await pool.end();
      await proxy.close();
    }
  });

  it('gives up on a publish that hangs, and is not disturbed by its late failure', async () => {
    const b = await newBroker();
    let fail!: (e: Error) => void;
    let first = true;
    const hanging = wrap(b, () => { if (!first) return; first = false; return new Promise<void>((_, reject) => { fail = reject; }); });
    await add(3);
    const { relay: r, errors } = relay(hanging, { publishTimeoutMs: 30 });
    r.start();
    await until(drained, 'all events');
    expect(errors[0]).toMatchObject({ stage: 'publish', message: expect.stringContaining('timed out') });
    fail(new Error('late'));
    expectComplete(b, 3);
  });

  it('stop() finishes only the event in hand, and keeps what was published marked', async () => {
    const b = await newBroker();
    let gate = deferred();
    let calls = 0;
    const { relay: r } = relay(wrap(b, async () => { calls++; await gate.promise; }), { batch: 100 });
    await add(100);
    r.start();
    await until(() => calls === 1, 'the first publish');
    const first = gate;
    gate = deferred();
    first.resolve();
    await until(() => calls === 2, 'the second publish');
    const stopping = Promise.all([r.stop(), r.stop()]);
    gate.resolve();
    await stopping;
    expect(calls, 'no publish was started after stop()').toBe(2);
    expect(stored(b)).toHaveLength(2);
    expect((await outboxLag(db.pool)).unpublished).toBe(98);
  });

  it('stop() returns within the time of one publish, however large the batch', async () => {
    const b = await newBroker();
    let calls = 0;
    const { relay: r } = relay(wrap(b, async () => { calls++; await new Promise((ok) => setTimeout(ok, 200)); }), { batch: 100, maxBatchMs: 60_000 });
    await add(100); // 20 s for the whole batch
    r.start();
    await until(() => calls === 1, 'the first publish');
    const started = Date.now();
    await r.stop();
    expect(Date.now() - started).toBeLessThan(1_500);
    expect((await outboxLag(db.pool)).unpublished).toBe(99);
  });

  it('stop() ends a backoff and an idle wait at once', async () => {
    const b = await newBroker();
    const idle = relay(b, { pollIntervalMs: 3_600_000 }).relay;
    idle.start();
    await until(() => idle.status().lastPassAt !== null, 'an idle pass');
    await idle.stop();
    b.setAvailable(false);
    await add(1);
    const { relay: failing, errors } = relay(b, { backoff: { baseMs: 1e9, maxMs: 1e9 } });
    failing.start();
    await until(() => errors.length === 1, 'a failure');
    await failing.stop(); // the test times out if it waits for the backoff
    await relay(b).relay.stop(); // never started
  });

  it('stops at an event it does not know: later events wait, and the right version cures it', async () => {
    const b = await newBroker();
    await add(1);
    await enqueue(db.pool, 'player.status_changed', PLAYERS[0]!, {}, { version: 99 });
    await add(1);
    const { relay: r, errors } = relay(b);
    r.start();
    await until(() => errors.length >= 2, 'the alarm');
    expect(errors[0]).toMatchObject({ stage: 'publish', message: expect.stringContaining('player.status_changed@99') });
    expect(stored(b)).toHaveLength(1);
    await db.pool.query("update outbox set version = 1, payload = $1 where version = 99", [{ playerId: PLAYERS[0], from: 'active', to: 'active', reason: 'x', actor: 'x', selfExcludedUntil: null }]);
    await until(drained, 'the cure');
    expect(stored(b)).toHaveLength(3);
  });

  it('refuses the events of another service and an unknown producer', async () => {
    const b = await newBroker();
    await enqueue(db.pool, 'wallet.reservation.reserved', 'bet', {});
    const { relay: r, errors } = relay(b);
    r.start();
    await until(() => errors.length > 0, 'the alarm');
    expect(b.messages('wallet.reservation')).toEqual([]);
    expect(() => new OutboxRelay({ pool: db.pool, broker: b, producer: 'nobody' })).toThrow(/producer/);
  });

  it('survives hooks that throw or reject, and never shows them a payload', async () => {
    const b = await newBroker();
    const heard: unknown[] = [];
    await add(2);
    b.loseNextAck();
    const { relay: r } = relay(b, {
      hooks: { onPublished: async (p) => { heard.push(p); throw new Error('hook'); }, onError: (e) => { heard.push(e); throw new Error('hook'); } },
    });
    r.start();
    await until(drained, 'all events');
    await until(() => heard.length >= 2, 'both hooks');
    expect(JSON.stringify(heard)).not.toContain('blocked');
  });
});
