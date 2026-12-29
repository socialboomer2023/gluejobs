import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import type { Broker } from '@gp/broker';
import { TestBroker, until } from '@gp/broker/testing';
import type { EventEnvelope } from '@gp/contracts';
import { NonRetryableError, RebuildRefusedError, consume, consumerMigrations, rebuildConsumer, replayDeadLetters, type EventHandler, type RebuildOptions } from './index';
import { runRebuildCli } from './rebuild-cli';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase('rebuild', [consumerMigrations]);
  await db.pool.query('create table counters (player text primary key, n int not null)');
});
afterAll(async () => { await db.drop(); });

const KEY = 'aaaaaaaa-0000-4000-8000-000000000000';
let seq = 0;
const event = (reason = 'r'): EventEnvelope => ({
  id: `player:${++seq}`, type: 'player.status_changed', version: 1, key: KEY, occurredAt: '2026-01-01T00:00:00.000Z', producer: 'player',
  payload: { playerId: KEY, from: 'active', to: 'blocked', reason, actor: 'a', selfExcludedUntil: null },
});

let broker: TestBroker;
beforeEach(async () => { broker = new TestBroker(); await broker.createTopics([{ topic: 'player', partitions: 2 }]); });
afterEach(async () => {
  await broker.close();
  await db.pool.query('truncate counters, processed_events, dead_letters');
  await db.pool.query("do $$ declare t text; begin for t in select tablename from pg_tables where tablename like 'counters\\_before%' loop execute format('drop table %I', t); end loop; end $$");
});

type Handler = EventHandler<'player.status_changed@1'>;
const count: Handler = async (e, tx) => { await tx.query('insert into counters as c values ($1, 1) on conflict (player) do update set n = c.n + 1', [e.key]); };
const start = (handler: Handler = count) => consume({ pool: db.pool, broker, group: 'g', topics: ['player'], handlers: { 'player.status_changed@1': handler }, ignore: ['player.created@1', 'player.kyc_level_set@1'] });
const lag = () => broker.lag('g', ['player']);
/** Runs the consumer until it has caught up, and stops it. */
const run = async (handler?: Handler) => {
  const c = await start(handler);
  await until(async () => (await lag()) === 0n, 'the consumer');
  await c.stop();
  return c.status();
};
const counter = async () => (await db.pool.query('select n from counters')).rows[0]?.n ?? 0;
const marks = async (group = 'g') => (await db.pool.query('select count(*)::int as n from processed_events where consumer = $1', [group])).rows[0].n;
const rebuild = (over: Partial<RebuildOptions> = {}) => rebuildConsumer({
  pool: db.pool, broker, group: 'g', topics: ['player'], clearDerived: async (tx) => { await tx.query('delete from counters'); }, ...over,
});
/** Five events counted once; the consumer is stopped. */
const five = async () => { for (let i = 0; i < 5; i++) await broker.publish('player', KEY, event()); await run(); expect(await counter()).toBe(5); };
/** The broker, with a reset that only pretends: the mistake of leaving out `--execute`. */
const dryRunOnly = (): Broker => Object.assign(Object.create(broker) as Broker, {
  resetOffsets: (g: string, t: string[]) => broker.resetOffsets(g, t, { dryRun: true }), lag: (g: string, t: string[]) => broker.lag(g, t),
});

describe('rebuildConsumer', () => {
  it('leads to the same counters after the consumer has run again, and leaves other consumers alone', async () => {
    await five();
    await db.pool.query("insert into processed_events (consumer, event_id, fingerprint) values ('other', 'player:1', 'x')");
    await db.pool.query('update counters set n = 999'); // the bug that makes a rebuild necessary
    expect(await rebuild()).toEqual({ group: 'g', topics: ['player'], messagesToReplay: 5n, processedEventsCleared: 5, offsets: expect.any(Array) });
    expect([await counter(), await marks(), await lag()]).toEqual([0, 0, 5n]);
    expect(await marks('other')).toBe(1);
    expect(await run()).toMatchObject({ processed: 5, duplicates: 0 });
    expect(await counter()).toBe(5);
  });

  it('REFUSES when the reset was only a dry run: lag stays 0, and counters and marks stay as they are', async () => {
    await five();
    let cleared = false;
    const attempt = rebuild({ broker: dryRunOnly(), clearDerived: async () => { cleared = true; } });
    await expect(attempt).rejects.toBeInstanceOf(RebuildRefusedError);
    await expect(attempt).rejects.toThrow(/lag is 0.*nothing was cleared/i);
    expect(cleared).toBe(false);
    expect([await counter(), await marks(), await lag()]).toEqual([5, 5, 0n]);
  });

  it('why it refuses: clearing without a real reset leaves zero counters that look healthy', async () => {
    await five();
    await broker.resetOffsets('g', ['player'], { dryRun: true });
    await db.pool.query('truncate counters, processed_events');
    await run();
    expect([await counter(), await lag()]).toEqual([0, 0n]);
  });

  it('refuses when only a part of the partitions was reset', async () => {
    await broker.createTopics([{ topic: 'wallet.reservation', partitions: 1 }]);
    broker.publishRaw('wallet.reservation', 'k', Buffer.from('junk'));
    await five();
    const w = await broker.subscribe({ group: 'g', topics: ['wallet.reservation'], handler: async () => undefined });
    await until(async () => (await broker.lag('g', ['wallet.reservation'])) === 0n, 'the other topic');
    await w.stop();
    const partial = Object.assign(Object.create(broker) as Broker, {
      lag: broker.lag.bind(broker),
      resetOffsets: async (g: string, t: string[]) => { const plan = await broker.resetOffsets(g, t, { dryRun: true }); await broker.resetOffsets(g, [t[0]!], { dryRun: false }); return plan; },
    });
    await expect(rebuild({ broker: partial, topics: ['player', 'wallet.reservation'] })).rejects.toBeInstanceOf(RebuildRefusedError);
    expect(await marks()).toBe(5);
  });

  it('refuses while the consumer is running, and when there is nothing to replay', async () => {
    await expect(rebuild()).rejects.toThrow(/nothing/);
    await five();
    const c = await start();
    await expect(rebuild()).rejects.toMatchObject({ code: 'GROUP_ACTIVE' });
    await c.stop();
    expect([await counter(), await marks(), await lag()]).toEqual([5, 5, 0n]);
  });

  it('refuses, and clears nothing, when a member comes back meanwhile and skips the events as duplicates', async () => {
    await five();
    await expect(rebuild({ clearDerived: async (tx) => {
      await tx.query('delete from counters');
      const s = await broker.subscribe({ group: 'g', topics: ['player'], handler: async () => undefined });
      await until(async () => (await lag()) === 0n, 'the unwanted member');
      await s.stop();
    } })).rejects.toBeInstanceOf(RebuildRefusedError);
    expect([await counter(), await marks()]).toEqual([5, 5]);
  });

  it('when clearing fails, keeps counters and marks together, so that starting the consumer again does no harm', async () => {
    await five();
    await expect(rebuild({ clearDerived: async (tx) => { await tx.query('delete from counters'); throw new Error('no'); } })).rejects.toThrow('no');
    expect([await counter(), await marks(), await lag()]).toEqual([5, 5, 5n]);
    expect(await run()).toMatchObject({ processed: 0, duplicates: 5 });
    expect(await counter()).toBe(5);
  });

  it('an event that fails again after the rebuild has an open dead letter again', async () => {
    await broker.publish('player', KEY, event('bad'));
    const failing: Handler = async () => { throw new NonRetryableError('bug'); };
    await run(failing);
    expect((await replayDeadLetters({ pool: db.pool, group: 'g', handlers: { 'player.status_changed@1': count } })).resolved).toHaveLength(1);
    await rebuild();
    expect(await run(failing)).toMatchObject({ deadLettered: 1 });
    expect((await db.pool.query('select id from dead_letters where resolved_at is null')).rowCount).toBe(1);
  });
});

describe('the rebuild command', () => {
  const cli = async (...args: string[]) => {
    const out: string[] = [];
    const code = await runRebuildCli(args, { pool: db.pool, broker, print: (l) => { out.push(l); } });
    return { code, text: out.join('\n') };
  };
  const base = ['--group', 'g', '--topic', 'player', '--clear-table', 'counters'];

  it('changes nothing without --execute, and says so', async () => {
    await five();
    const { code, text } = await cli(...base);
    expect(code).toBe(0);
    expect(text).toMatch(/DRY RUN.*nothing was changed/i);
    expect([await counter(), await marks(), await lag()]).toEqual([5, 5, 0n]);
  });

  it('with --execute keeps a copy of the tables, clears, and demands the reconciliation', async () => {
    await five();
    const { code, text } = await cli(...base, '--execute');
    expect(code).toBe(0);
    expect(text).toMatch(/reconcil/i);
    expect([await counter(), await marks(), await lag()]).toEqual([0, 0, 5n]);
    const copy = /counters_before_rebuild_\d+/.exec(text)![0];
    expect((await db.pool.query(`select n from ${copy}`)).rows).toEqual([{ n: 5 }]);
  });

  it('fails with a message instead of half a rebuild', async () => {
    await five();
    const c = await start();
    expect(await cli(...base, '--execute')).toMatchObject({ code: 1, text: expect.stringMatching(/members/) });
    await c.stop();
    for (const args of [[], ['--group', 'g'], ['--group', 'g', '--topic', 'player'], [...base, '--bogus'], ['--group', 'g', '--topic', 'player', '--clear-table', 'a; drop table b']]) {
      expect((await cli(...args)).code, args.join(' ')).toBe(2);
    }
    expect([await counter(), await marks()]).toEqual([5, 5]);
  });
});
