import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { ErrorCode } from '@gp/contracts';
import { Kit, RED } from '../test/kit';
import { RgsRuntime, type Metric, type RgsService } from './index';

let k: Kit;
const metrics: Metric[] = [];
let s: RgsService;
beforeAll(async () => { k = await Kit.create('rgs_breaker'); s = k.engine({ drawBreakerThreshold: 3, probeIntervalMs: 30_000, onMetric: (m) => metrics.push(m) }); });
afterAll(async () => { await k?.stop(); });
afterEach(async () => { k.skewMs = 0; k.failures.length = 0; metrics.length = 0; k.rng.faults.down.clear(); k.rng.faults.on = undefined; await k.query(`update tables set status = 'closed' where mode = 'live'`); });

const row = async (tableId: string) => (await k.query('select draw_failures, paused_at, next_probe_at from tables where table_id = $1', [tableId]))[0];
const table = async (over: object = {}) => {
  const tableId = k.id('t');
  await s.tables.create({ tableId, configKey: 'roulette', mode: 'live', bettingWindowMs: 1000, cadenceMs: 1000, drawDeadlineMs: 1000, actor: 't', ...over });
  return tableId;
};
/** Opens the next round of the table and plays it to its end, which is a result or, when draws fail, the deadline. */
const round = async (tableId: string, drawn: boolean): Promise<string> => {
  const before = (await s.rounds.current(tableId))?.roundId;
  await s.rounds.openDue();
  const { roundId } = (await s.rounds.current(tableId))!;
  expect(roundId, 'a new round').not.toBe(before);
  if (!drawn) k.rng.faults.down.add('draw');
  k.skewMs += 1000;
  await s.advancer.advance(roundId);
  k.skewMs += 1000;
  expect(await s.advancer.advance(roundId)).toBe(drawn ? 'SETTLED' : 'VOIDED');
  k.rng.faults.down.clear();
  return roundId;
};
const opens = async (tableId: string) => { const before = (await s.rounds.current(tableId))?.roundId; await s.rounds.openDue(); return (await s.rounds.current(tableId))?.roundId !== before; };

describe('a table whose rounds are not drawn', () => {
  it('stops after so many in a row, with an alarm, and other tables go on', async () => {
    const bad = await table();
    for (let i = 1; i <= 3; i++) {
      expect((await row(bad)).paused_at, `before failure ${i}`).toBeNull();
      await round(bad, false);
      expect((await row(bad)).draw_failures).toBe(i);
    }
    expect(await row(bad)).toMatchObject({ paused_at: expect.any(Date), next_probe_at: expect.any(Date) });
    expect(k.failures.filter((f) => f.operation === 'tablePaused')).toEqual([expect.objectContaining({ code: ErrorCode.RGS_UNAVAILABLE, retryable: false, tableId: bad, causeMessage: expect.stringContaining('3 rounds') })]);
    expect(metrics).toContainEqual({ name: 'table_paused', value: 1, labels: { tableId: bad, gameId: 'european-roulette' } });
    expect(await k.query('select actor, action, detail from operator_actions where target = $1 order by id desc limit 1', [bad])).toEqual([{ actor: 'rgs', action: 'table_paused', detail: { failures: 3 } }]);
    k.skewMs += 5000;
    const good = await table();
    expect(await opens(good)).toBe(true);
    expect(await opens(bad)).toBe(false);
    expect(await s.workload()).toMatchObject({ pausedTables: 1 });
    expect((await s.tables.list()).find((t) => t.tableId === bad)).toMatchObject({ status: 'open', pausedAt: expect.any(String) });
  });

  it('is counted by failures in a row: one result begins the count anew, and voids for other reasons do not count', async () => {
    const t = await table();
    await round(t, false); await round(t, false);
    await s.rounds.openDue();
    await s.rounds.void({ roundId: (await s.rounds.current(t))!.roundId, actor: 'a', reason: 'b' });
    expect((await row(t)).draw_failures).toBe(2);
    k.skewMs += 1000;
    await round(t, true);
    expect((await row(t)).draw_failures).toBe(0);
    await round(t, false); await round(t, false);
    expect((await row(t)).paused_at).toBeNull();
  });

  it('is probed without players: it goes on when a draw of its game succeeds again, and not before', async () => {
    const t = await table();
    for (let i = 0; i < 3; i++) await round(t, false);
    await s.breaker.probeDue();
    expect(k.rng.log.filter((d) => d.roundId.startsWith('probe-')), 'not yet').toEqual([]);
    const tripped = (await row(t)).next_probe_at.getTime();
    k.skewMs += 31_000;
    k.rng.faults.down.add('draw');
    await s.breaker.probeDue();
    expect((await row(t)).next_probe_at.getTime()).toBeGreaterThan(tripped + 29_000);
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'probe', tableId: t, code: ErrorCode.RNG_UNAVAILABLE }));
    expect(await opens(t)).toBe(false);
    k.rng.faults.down.clear();
    k.skewMs += 31_000;
    expect(await s.breaker.probeDue()).toBeGreaterThan(0);
    expect(await row(t)).toEqual({ draw_failures: 0, paused_at: null, next_probe_at: null });
    expect(metrics.filter((m) => m.name === 'table_paused' && m.labels.tableId === t).map((m) => m.value)).toEqual([1, 0]);
    expect((await k.query('select action from operator_actions where target = $1 order by id desc limit 1', [t]))[0]).toEqual({ action: 'table_resumed' });
    expect(await k.query(`select 1 from rounds where round_id like 'probe-%'`), 'a probe is not a round that anybody could bet on').toEqual([]);
    expect(await opens(t)).toBe(true);
  });

  it('probes a table once, however many instances there are', async () => {
    const t = await table();
    for (let i = 0; i < 3; i++) await round(t, false);
    k.skewMs += 31_000;
    const before = k.rng.log.length;
    const all = await Promise.all(Array.from({ length: 5 }, () => k.engine().breaker.probeDue()));
    expect(all.reduce((a, b) => a + b, 0)).toBe(1);
    expect(k.rng.log.length).toBe(before + 1);
    expect((await row(t)).paused_at).toBeNull();
  });

  it('is opened again by an operator, who knows better', async () => {
    const t = await table();
    for (let i = 0; i < 3; i++) await round(t, false);
    await s.tables.update({ tableId: t, actor: 'anna', bettingWindowMs: 900 });
    expect((await row(t)).paused_at, 'another change is not that').not.toBeNull();
    await s.tables.update({ tableId: t, actor: 'anna', status: 'open' });
    expect(await row(t)).toEqual({ draw_failures: 0, paused_at: null, next_probe_at: null });
    expect(await opens(t)).toBe(true);
  });
});

it('a table for single players stops as well, says so, and is probed with a fair draw', async () => {
  const tableId = await table({ mode: 'instant', cadenceMs: undefined });
  const play = async (drawn: boolean) => {
    const playerId = k.player();
    const { roundId } = await s.rounds.openInstant({ playerId, roundKey: 'r', tableId });
    await s.bets.place({ roundId, playerId, betKey: 'b', currency: 'USD', amount: 1n, selection: RED });
    await s.rounds.play({ roundId, playerId, clientSeed: 's' });
    if (!drawn) k.rng.faults.down.add('draw');
    await s.advancer.advance(roundId);
    if (!drawn) { k.skewMs += 1000; await s.advancer.advance(roundId); }
    k.rng.faults.down.clear();
  };
  for (let i = 0; i < 3; i++) await play(false);
  await expect(play(true)).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'table_paused', retryable: true } });
  k.skewMs += 31_000;
  expect(await s.breaker.probeDue()).toBe(1);
  expect(k.rng.log.at(-1)).toMatchObject({ mode: 'fair', roundId: expect.stringMatching(/^probe-/) });
  await play(true);
});

it('the runtime probes by itself', async () => {
  const broker = new TestBroker();
  await broker.createTopics([{ topic: 'rgs.bet' }, { topic: 'rgs.round' }]);
  const t = await table();
  for (let i = 0; i < 3; i++) await round(t, false);
  k.skewMs += 31_000;
  const r = new RgsRuntime({ pool: k.db.pool, games: k.games, rng: k.rng, wallet: k.wallet, ledger: k.wallet.ledger, now: k.now, broker, pollMs: 5 });
  await r.start();
  try { await until(async () => (await row(t)).paused_at === null, 'the table to go on'); } finally { await r.stop(); await broker.close(); }
});

it('five failures are the default', async () => {
  const [t] = [await table()];
  s = k.engine();
  try {
    for (let i = 0; i < 4; i++) await round(t, false);
    expect((await row(t)).paused_at).toBeNull();
    await round(t, false);
    expect((await row(t)).paused_at).not.toBeNull();
  } finally { s = k.engine({ drawBreakerThreshold: 3, probeIntervalMs: 30_000, onMetric: (m) => metrics.push(m) }); }
});
