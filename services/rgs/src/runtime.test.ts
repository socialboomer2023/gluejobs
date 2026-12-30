import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestBroker, deferred, until } from '@gp/broker/testing';
import { createPool } from '@gp/db';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Kit, RED, ROULETTE_CONFIG, down } from '../test/kit';
import { RgsRuntime, RgsService, developmentGames, productionGames, rgsProcess, type Metric, type RuntimeOptions } from './index';

let k: Kit;
let broker: TestBroker;
let runtimes: RgsRuntime[] = [];
beforeAll(async () => { k = await Kit.create('rgs_run'); });
afterAll(async () => { await k?.stop(); });
beforeEach(async () => { broker = new TestBroker(); await broker.createTopics([{ topic: 'rgs.bet' }, { topic: 'rgs.round' }]); });
afterEach(async () => { await Promise.all(runtimes.map((r) => r.stop())); runtimes = []; k.skewMs = 0; k.wallet.faults.on = undefined; k.rng.faults.down.clear(); k.failures.length = 0; await broker.close(); await k.query(`update tables set status = 'closed' where mode = 'live'`); });

const start = async (o: Partial<RuntimeOptions> = {}): Promise<RgsRuntime> => {
  const r = new RgsRuntime({ pool: k.db.pool, games: k.games, rng: k.rng, wallet: k.wallet, ledger: k.wallet.ledger, now: k.now, broker, pollMs: 5, onFailure: (f) => k.failures.push(f), ...o });
  runtimes.push(r);
  await r.start();
  return r;
};

describe('RgsRuntime', () => {
  it('opens, locks, draws and settles by itself, with several instances, and measures it', async () => {
    const metrics: Metric[] = [];
    const [a] = await Promise.all([start({ onMetric: (m) => metrics.push(m) }), start({ onMetric: (m) => metrics.push(m) })]);
    await k.service.tables.create({ tableId: 'auto', configKey: 'roulette', mode: 'live', bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, actor: 't' });
    await until(async () => (await k.service.rounds.current('auto')) !== null, 'the first round');
    const { roundId } = (await k.service.rounds.current('auto'))!;
    const p = k.player();
    const b = await a!.service.placeBet({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 10n, selection: RED });
    k.skewMs = 20_000;
    await until(async () => (await k.service.bets.get(b.betId, p)).state === 'SETTLED', 'the bet to be settled');
    k.skewMs = 31_000;
    await until(async () => (await k.service.rounds.current('auto'))!.sequence === 2, 'the next round');
    const of = (name: Metric['name']) => metrics.filter((m) => m.name === name && m.labels.tableId === 'auto');
    // The next round may open while the last bets are being closed.
    await until(() => of('settlement_lag_ms').length === 1 && of('round_state').some((m) => m.labels.state === 'SETTLED'), 'the round to be settled and measured');
    expect(of('bets_per_round')).toContainEqual({ name: 'bets_per_round', value: 1, labels: { tableId: 'auto', gameId: 'european-roulette' } });
    expect(of('draw_latency_ms')).toHaveLength(1);
    expect(new Set(of('round_state').map((m) => m.labels.state))).toEqual(new Set(['LOCKED', 'DRAWING', 'RESOLVED', 'SETTLING', 'SETTLED']));
    const status = await a!.status();
    expect(status).toMatchObject({ ready: true, reasons: [], unfinishedRounds: { OPEN: 1 }, contradictions: 0 });
    expect(k.failures).toEqual([]);
  });

  describe('while the wallet hangs', () => {
    /** Rounds whose bets are being paid by a wallet that does not answer: more than the engine pays at once. */
    const hanging = async () => {
      const gate = deferred();
      const paid = await Promise.all(Array.from({ length: 6 }, () => k.liveRound()));
      for (const { roundId } of paid) await k.service.placeBet({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 10n, selection: RED });
      k.wallet.faults.on = (op, at) => (at === 'before' && (op === 'settle' || op === 'refund') ? gate.promise : undefined);
      return { gate, paid };
    };

    it('other tables are locked, drawn and opened in time', async () => {
      const { gate, paid } = await hanging();
      k.skewMs = 20_000;
      const r = await start();
      await until(async () => (await k.query(`select 1 from rounds where round_id = any($1) and state in ('RESOLVED', 'SETTLING')`, [paid.map((p) => p.roundId)])).length === 6, 'the payments to hang');
      const others = await Promise.all(Array.from({ length: 4 }, () => k.liveRound()));
      k.skewMs = 40_000;
      for (const o of others) await until(async () => !['OPEN', 'LOCKED', 'DRAWING'].includes((await k.round(o.roundId)).state), 'another round to have its result');
      k.skewMs = 51_000;
      for (const o of others) await until(async () => (await k.service.rounds.current(o.tableId))!.sequence === 2, 'its table to open the next round');
      expect((await k.query('select state from rounds where round_id = any($1)', [paid.map((p) => p.roundId)])).every((x) => ['RESOLVED', 'SETTLING'].includes(x.state))).toBe(true);
      gate.resolve();
      await until(async () => Object.keys((await r.status()).unfinishedRounds).every((x) => x === 'OPEN'), 'everything to be paid');
    });

    it('a round is locked in time although a stake of it is just being returned', async () => {
      const { roundId } = await k.liveRound();
      const p = k.player();
      for (const e of ['after', 'before'] as const) {
        k.wallet.faults.failNext('reserve', e, e === 'after' ? down(ErrorCode.WALLET_UNAVAILABLE) : new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: 'x' }));
        await expect(k.service.placeBet({ roundId, playerId: p, betKey: 'x', currency: 'USD', amount: 10n, selection: RED })).rejects.toThrow();
      }
      const gate = deferred();
      let returning = false;
      k.wallet.faults.on = (op, at) => { if (op === 'refund' && at === 'before') { returning = true; return gate.promise; } return undefined; };
      await start();
      await until(() => returning, 'the stake to be on its way back');
      k.skewMs = 20_000;
      await until(async () => (await k.round(roundId)).state !== 'OPEN', 'the lock');
      gate.resolve();
      await until(async () => (await k.round(roundId)).state === 'SETTLED', 'the end of the round');
    });
  });

  it('is not ready before it has started, when the database does not answer, and when a table has no usable configuration', async () => {
    const r = new RgsRuntime({ pool: k.db.pool, games: k.games, rng: k.rng, wallet: k.wallet, ledger: k.wallet.ledger, broker });
    runtimes.push(r);
    expect(await r.ready()).toEqual({ ready: false, reasons: ['not_running'] });
    const nobody = createPool('postgres://nobody@127.0.0.1:1/x', { queryTimeoutMs: 1000 });
    const lost = new RgsRuntime({ pool: nobody, games: k.games, rng: k.rng, wallet: k.wallet, ledger: k.wallet.ledger, broker });
    expect((await lost.ready()).reasons).toContain('database_unavailable');
    await nobody.end();
    const { GameRegistry } = await import('@gp/game-sdk');
    const empty = await start({ games: new GameRegistry([]) });
    expect((await empty.ready()).reasons).toEqual(['configuration']);
    // A table that waits for tomorrow's configuration does not take the whole instance out of service.
    await k.service.configs.create({ configKey: 'tomorrow', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config: ROULETTE_CONFIG, createdBy: 't', effectiveFrom: new Date(Date.now() + 86_400_000) });
    await k.service.tables.create({ tableId: 'waits', configKey: 'tomorrow', mode: 'instant', bettingWindowMs: 1000, drawDeadlineMs: 1000, actor: 't' });
    expect(await (await start()).ready()).toEqual({ ready: true, reasons: [] });
  });

  it('says when its workers have stood still for too long', async () => {
    const gate = deferred();
    const { roundId } = await k.liveRound();
    await k.service.placeBet({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 10n, selection: RED });
    k.skewMs = 20_000;
    k.wallet.faults.on = (op, at) => (op === 'settle' && at === 'before' ? gate.promise : undefined);
    const r = await start({ maxStallMs: 30 });
    await until(async () => (await r.ready()).reasons.includes('worker_stalled'), 'the stall to be noticed');
    gate.resolve();
    await until(async () => (await r.ready()).ready, 'the worker to recover');
  });

  it('stops while a call to the wallet hangs, within its grace, and leaves the round to others', async () => {
    const gate = deferred();
    const { roundId } = await k.liveRound();
    await k.service.placeBet({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 10n, selection: RED });
    k.skewMs = 20_000;
    let waiting = false;
    k.wallet.faults.on = async (op, at) => { if (op === 'settle' && at === 'before' && !waiting) { waiting = true; await gate.promise; } };
    let closed = 0;
    const r = await start({ stopGraceMs: 30, closeAfterStop: [async () => { closed++; throw new Error('x'); }, () => new Promise(() => undefined), async () => { closed++; }], closeTimeoutMs: 20 });
    await until(() => waiting, 'the call to hang');
    await Promise.all([r.stop(), r.stop()]);
    expect(closed).toBe(2);
    expect(k.failures.filter((f) => f.operation === 'stop')).toHaveLength(3);
    expect((await r.ready()).reasons).toEqual(['not_running']);
    k.skewMs = 60_000;
    expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
    gate.resolve();
  });

  it('starts once, and leaves nothing running when it cannot start', async () => {
    const r = await start();
    await expect(r.start()).rejects.toThrow('only once');
    const failing = new RgsRuntime({ pool: k.db.pool, games: k.games, rng: k.rng, wallet: k.wallet, ledger: k.wallet.ledger, broker: { ...broker, subscribe: async () => { throw new Error('no broker'); } } as never });
    await expect(failing.start()).rejects.toThrow('no broker');
    expect((await failing.ready()).reasons).toEqual(['not_running']);
    await failing.stop();
    await expect(failing.start()).rejects.toThrow('only once');
  });

  it('is not disturbed by hooks that throw', async () => {
    const boom = () => { throw new Error('hook'); };
    await start({ onMetric: boom, onFailure: boom });
    const { roundId } = await k.liveRound();
    k.rng.faults.down.add('draw');
    k.skewMs = 20_000;
    await until(async () => (await k.round(roundId)).attempts > 0, 'a failed draw');
    k.rng.faults.down.clear();
    k.skewMs = 40_000;
    await until(async () => (await k.round(roundId)).state === 'SETTLED', 'the round to be settled');
  });

  it('refuses a pool without a query timeout, and options that make no sense', () => {
    const pool = createPool('postgres://x@127.0.0.1:1/x');
    const base = { games: k.games, rng: k.rng, wallet: k.wallet, ledger: k.wallet.ledger };
    expect(() => new RgsService({ ...base, pool })).toThrow('query timeout');
    for (const bad of [{ reservationTtlMs: 1000 }, { reservationTtlMs: 31 * 86_400_000 }, { leaseMs: 0 }, { cancelGraceMs: 1.5 }, { closeConcurrency: 0 }, { maxOpenInstantRounds: 0 }, { retry: { baseMs: 0, maxMs: 1 } }]) expect(() => new RgsService({ ...base, pool: k.db.pool, ...bad }), JSON.stringify(bad)).toThrow();
  });
});

describe('games for tests', () => {
  const env = (o: object) => () => rgsProcess.check!({ NODE_ENV: 'production', ALLOW_TEST_GAMES: true, ...o } as never);
  it('are refused outside development, by the service and by the registry', async () => {
    for (const NODE_ENV of ['production', 'staging', 'Development', '']) expect(env({ NODE_ENV }), NODE_ENV).toThrow('ALLOW_TEST_GAMES');
    for (const NODE_ENV of ['test', 'development']) expect(env({ NODE_ENV })).not.toThrow();
    expect(env({ ALLOW_TEST_GAMES: false })).not.toThrow();
    expect(productionGames().has('blackjack-scripted', '1.0.0')).toBe(false);
    expect((await developmentGames()).has('blackjack-scripted', '1.0.0')).toBe(true);
    const before = process.env.NODE_ENV;
    try { process.env.NODE_ENV = 'production'; await expect(developmentGames()).rejects.toThrow('test game'); } finally { process.env.NODE_ENV = before; }
  });
});
