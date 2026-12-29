import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, createTransportPool, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode, PlatformError, envelopeOf, type LedgerEntry } from '@gp/contracts';
import { ELIGIBILITY_GROUP } from './handlers';
import { rulesMigrations } from './migrations';
import { Freshness, Loop, RulesRuntime, type RuntimeOptions } from './runtime';
import { RulesService, type RulesLedger } from './service';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

describe('Loop', () => {
  it('goes on after a failure, never overlaps itself, and does nothing after stop', async () => {
    let running = 0;
    let runs = 0;
    const errors: unknown[] = [];
    const loop = new Loop(1, async () => {
      expect(++running).toBe(1);
      runs++;
      await new Promise((r) => setImmediate(r));
      running--;
      if (runs === 2) throw new Error('once');
    }, (e) => { errors.push(e); throw new Error('the reporter fails too'); });
    loop.start();
    await until(() => runs >= 5, 'five runs');
    await loop.stop();
    const after = runs;
    expect(running).toBe(0);
    expect(errors).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(runs).toBe(after);
    await loop.stop();
    expect(() => loop.start()).toThrow(/stopped/);
  });
  it('stop cuts the wait short and tells the run at work', async () => {
    let signal: AbortSignal | undefined;
    const loop = new Loop(3_600_000, async (s) => { signal = s; }, () => undefined);
    loop.start();
    await until(() => signal !== undefined, 'the first run');
    await loop.stop();
    expect(signal!.aborted).toBe(true);
  });
});

describe('Freshness', () => {
  let time = 0;
  let lag: bigint | Error = 0n;
  const make = () => new Freshness({ lag: async () => { if (lag instanceof Error) throw lag; return lag; }, maxAgeMs: 1000, clock: () => time, timeoutMs: 50 });
  beforeEach(() => { time = 0; lag = 0n; });
  it('is blocked until the consumer has caught up once, and again when it has not for too long', async () => {
    const f = make();
    expect(f.blocked()).toBe('stale_player_data');
    lag = 3n; await f.sample();
    expect(f.blocked()).toBe('stale_player_data');
    lag = 0n; await f.sample();
    expect(f.blocked()).toBeNull();
    lag = 1n; time = 1000; await f.sample();
    expect(f.blocked()).toBeNull();
    time = 1001;
    expect(f.blocked()).toBe('stale_player_data');
    lag = 0n; await f.sample();
    expect(f.blocked()).toBeNull();
  });
  it('an answer counts from when it was asked for, and an error or silence of the broker does not count at all', async () => {
    const f = make();
    await f.sample();
    lag = new Error('away'); time = 1001;
    await expect(f.sample()).rejects.toThrow('away');
    expect(f.blocked()).not.toBeNull();
    const slow = new Freshness({ lag: async () => { time += 5000; return 0n; }, maxAgeMs: 1000, clock: () => time, timeoutMs: 1000 });
    await slow.sample();
    expect(slow.blocked()).not.toBeNull();
    const silent = new Freshness({ lag: () => new Promise(() => undefined), maxAgeMs: 1000, clock: () => time, timeoutMs: 5 });
    await expect(silent.sample()).rejects.toThrow(/did not answer/);
  });
});

describe('RulesRuntime', () => {
  let db: TestDatabase;
  let broker: TestBroker;
  let service: RulesService;
  let runtime: RulesRuntime | undefined;
  let now = new Date('2026-06-10T12:00:00Z');
  let n = 0;
  const PLAYER = '6f1c2f0e-3f43-4a0c-9d0a-0d8f3c1b2a11';
  const ledger: RulesLedger = { find: async (): Promise<LedgerEntry | null> => null, activity: async () => { throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'none'); } };
  beforeAll(async () => { db = await createTestDatabase('rules_runtime', [outboxMigrations, consumerMigrations, rulesMigrations]); });
  afterAll(async () => { await db?.drop(); });
  beforeEach(async () => {
    broker = new TestBroker();
    await broker.createTopics([{ topic: 'ledger.entry' }, { topic: 'player' }]);
    await db.pool.query('delete from processed_events');
    await forceServing(db.pool);
  });
  afterEach(async () => { await runtime?.stop(); runtime = undefined; await broker.close(); });
  const start = async (o: Partial<RuntimeOptions> = {}) => {
    runtime = new RulesRuntime({ pool: db.pool, broker, ledger, now: () => now, sweepIntervalMs: 5, applyIntervalMs: 5, freshnessIntervalMs: 5, ...o });
    service = runtime.service;
    await runtime.start();
    await until(() => service.blocked() === null, 'fresh player data');
    return runtime;
  };
  const publish = (type: string, payload: object) => { const id = ++n; return broker.publish('player', PLAYER, envelopeOf('player', { id, topic: type, version: 1, partitionKey: PLAYER, createdAt: new Date(), payload: { playerId: PLAYER, ...payload } })); };
  const deposit = (id: string, playerId = PLAYER) => service.checkDeposit({ depositId: id, playerId, currency: 'USD', currencyKind: 'real', amount: 1n });

  it('carries player events into decisions, expires authorizations and applies raises on its own', async () => {
    await start();
    await service.createConfig({ scope: 'global', scopeKey: '*', version: 1, rules: { ...GLOBAL_RULES, limits: { deposit: { day: '10' } } }, createdBy: 'ops' });
    await publish('player.created', { jurisdiction: 'MT' });
    await until(async () => (await db.pool.query('select 1 from player_eligibility where player_id = $1', [PLAYER])).rowCount === 1, 'the player');
    expect((await deposit('rt1')).verdict).toBe('allow');
    await service.limits.set({ playerId: PLAYER, currency: 'USD', kind: 'deposit', period: 'day', amount: 1n, actor: 'p', reason: 'r' });
    await service.limits.set({ playerId: PLAYER, currency: 'USD', kind: 'deposit', period: 'day', amount: 5n, actor: 'p', reason: 'r' });
    expect((await deposit('rt2')).rule).toBe('deposit_limit');
    now = new Date(now.getTime() + 24 * 3_600_000);
    await until(async () => (await service.limits.get(PLAYER)).limits[0]!.amount === '5', 'the raise');
    await until(async () => (await db.pool.query('select 1 from deposit_authorizations where release_reason is null and verdict = $1', ['allow'])).rowCount === 0, 'the expiry');
    await publish('player.status_changed', { from: 'active', to: 'self_excluded', reason: 'r', actor: 'a', selfExcludedUntil: '2030-01-01T00:00:00.000Z' });
    await until(async () => (await deposit(`rt3-${++n}`)).rule === 'self_exclusion', 'the exclusion');
    expect((await runtime!.status()).consumers.eligibility.processed).toBe(2);
  });

  it('refuses one player whose event lies in the dead letters, and nobody else', async () => {
    await start();
    await seedPlayer(db.pool, 'other');
    await seedPlayer(db.pool, PLAYER);
    broker.publishRaw('player', PLAYER, Buffer.from('{"not":"an event"}'));
    await until(async () => (await runtime!.status()).consumers.eligibility.deadLettered === 1, 'the dead letter');
    await expect(deposit('dl1')).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail: { cause: 'player_data_incomplete' } });
    expect((await deposit('dl2', 'other')).verdict).toBe('allow');
    await db.pool.query('update dead_letters set resolved_at = now()');
    expect((await deposit('dl1')).verdict).toBe('allow');
  });

  it('refuses everybody while player events cannot arrive, and recovers by itself', async () => {
    const lags: string[] = [];
    await start({ maxEventLagMs: 20, onLag: (l) => { lags.push(l.group); } });
    await seedPlayer(db.pool, PLAYER);
    expect(await service.ready()).toEqual({ ready: true, reasons: [] });
    broker.setAvailable(false);
    await until(() => service.blocked() !== null, 'the outage to be noticed');
    await expect(deposit('st1')).rejects.toMatchObject({ detail: { cause: 'stale_player_data', retryable: true } });
    expect(await service.ready()).toEqual({ ready: false, reasons: ['stale_player_data'] });
    broker.setAvailable(true);
    await until(() => service.blocked() === null, 'recovery');
    expect((await deposit('st1')).verdict).toBe('allow');
    expect(new Set(lags)).toContain(ELIGIBILITY_GROUP);
  });

  it('is not ready without configuration, while rebuilding, or without its database', async () => {
    await start();
    await forceServing(db.pool, false);
    expect(await service.ready()).toEqual({ ready: false, reasons: ['not_serving'] });
    await forceServing(db.pool);
    now = new Date(0);
    try { expect(await service.ready()).toEqual({ ready: false, reasons: ['no_configuration'] }); } finally { now = new Date('2026-06-12T12:00:00Z'); }
    const pool = createTransportPool('postgres://postgres@127.0.0.1:1/none');
    const away = new RulesService({ pool, ledger, lag: async () => 0n, now: () => now });
    expect(await away.ready()).toEqual({ ready: false, reasons: ['database_unavailable'] });
    await pool.end();
  });

  it('stop ends consumers, loops and what it was given to end, and can be called again', async () => {
    const pool = createTransportPool(db.url);
    const ended: string[] = [];
    const r = await start({ pool, closeAfterStop: [async () => { ended.push('broker'); throw new Error('ignored'); }, async () => { await pool.end(); ended.push('pool'); }] });
    await Promise.all([r.stop(), r.stop()]);
    await r.stop();
    expect(ended).toEqual(['broker', 'pool']);
    expect(service.blocked()).not.toBeNull();
    await expect(r.start()).rejects.toThrow(/once/);
  });

  it('something that does not close cannot hold up the rest', async () => {
    const ended: string[] = [];
    const failures: string[] = [];
    const r = await start({ closeTimeoutMs: 5, onFailure: (f) => { failures.push(`${f.operation}: ${f.causeMessage}`); }, closeAfterStop: [() => new Promise(() => undefined), async () => { ended.push('next'); }] });
    await r.stop();
    expect(ended).toEqual(['next']);
    expect(failures).toContain('stop: closing took too long');
  });

  it('a start that fails leaves nothing running', async () => {
    const bad = new TestBroker();
    await bad.createTopics([{ topic: 'ledger.entry' }]); // the topic of the second consumer is missing
    runtime = new RulesRuntime({ pool: db.pool, broker: bad, ledger, now: () => now });
    await expect(runtime.start()).rejects.toThrow(/unknown topic/);
    await bad.resetOffsets('rules-counters', ['ledger.entry'], { dryRun: false }); // refused while the group has members
    await bad.close();
  });

  it('counts decisions, and hooks that throw change nothing', async () => {
    const seen: unknown[] = [];
    await start({ onDecision: (d) => { seen.push(d); throw new Error('x'); }, onFailure: async () => { throw new Error('y'); } });
    await seedPlayer(db.pool, PLAYER);
    await deposit('h1'); await deposit('h1');
    await expect(deposit('h2', 'nobody')).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    expect(seen).toEqual([{ kind: 'deposit', verdict: 'allow', rule: null, replayed: false }, { kind: 'deposit', verdict: 'allow', rule: null, replayed: true }]);
    expect(service.decisionCounts()).toEqual({ 'deposit allow': 1 });
  });
});
