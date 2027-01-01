import { afterAll, beforeAll, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { EXAMPLE_WHEEL, KINDS } from '@gp/game-money-wheel';
import { compareRtp, developmentGames, runVerifyCli } from '../src/index';
import { Platform, call, type RgsInstance } from './world';

/** Real ledger, wallet, rules, player and RNG services over HTTP, and two engines. */
let w: Platform;
let broker: TestBroker;
let engines: RgsInstance[] = [];
beforeAll(async () => {
  broker = new TestBroker();
  w = await Platform.create('rgs_w2e', broker);
  const games = await developmentGames();
  engines = [await w.startEngine({ games }), await w.startEngine({ games })];
  await w.setUpWheel(engines[0]!, 'wheel');
}, 60_000);
afterAll(async () => { await Promise.all(engines.map((e) => e.stop())); await w?.stop(); await broker?.close(); });

const funded = async () => { const p = await w.base.player(); await w.fund(p, '1000000'); return p; };
const see = async (roundId: string) => (await call(engines[0]!, 'GET', `/v1/rounds/${roundId}`)).body;
const place = (roundId: string, playerId: string, type: string, betKey: string, amount = '100') => call(engines[1]!, 'POST', `/v1/rounds/${roundId}/bets`, { playerId, betKey, currency: 'USD', amount, selection: { type } });
async function openRound(tableId: string): Promise<string> {
  let round: any;
  await until(async () => { ({ round } = (await call(engines[1]!, 'GET', `/v1/tables/${tableId}/round`)).body); if (round?.state === 'OPEN' && round.bettingMsLeft > 30_000) return true; w.skewMs += 2_000; return false; }, 'an open round', 60_000);
  return round.roundId;
}
/** What the draws of the round mean, read by somebody who knows only the rules in words. */
function byHand(draws: { purpose: string; value: any }[]): { kind: string; pays: number } {
  const all = (p: string) => draws.filter((d) => d.purpose === p).map((d) => d.value);
  const [name] = all('top_slot_segment'); const [times] = all('top_slot_multiplier'); const [at] = all('wheel');
  const kind = EXAMPLE_WHEEL.wheel[at]!;
  const factor = KINDS[name] === kind ? EXAMPLE_WHEEL.topSlot!.multipliers[times]!.value : 1;
  const chain = (places: (number | string)[], drops: number[]): number => {
    let f = 1;
    for (const [i, n] of drops.entries()) { const p = i === drops.length - 1 ? places.filter((x) => typeof x === 'number')[n]! : places[n]!; if (typeof p === 'number') return f * p; f *= p === 'double' ? 2 : 3; }
    throw new Error('no end');
  };
  const value = ({
    coin_flip: () => EXAMPLE_WHEEL.coinFlip.multipliers[all('coin_side')[0] === 0 ? all('coin_red')[0] : all('coin_blue')[0]]!.value,
    target_hunt: () => EXAMPLE_WHEEL.targetHunt.multipliers.flatMap((m) => Array(m.count).fill(m.value) as number[])[all('hunt_grid')[0][all('hunt_target')[0]]]!,
    pachinko: () => { const order = all('pachinko_slots')[0] as number[]; return chain(order.map((i) => EXAMPLE_WHEEL.pachinko.slots[i]!), all('pachinko_drop')); },
    grand_wheel: () => chain(EXAMPLE_WHEEL.grandWheel.segments, all('grand_spin')),
  } as Record<string, () => number>)[kind]?.() ?? Number(kind.slice(7));
  return { kind, pays: Math.min(value * factor, 20_000) };
}

it('rounds with the real generator: engine, ledger and totals agree, and every payout is what the draws mean', async () => {
  const players = await Promise.all(Array.from({ length: 4 }, funded));
  const rounds: string[] = [];
  for (let n = 0; n < 12; n++) {
    const roundId = await openRound('wheel');
    rounds.push(roundId);
    const placed = await Promise.all(players.flatMap((p, i) => KINDS.map((t, j) => (j % 4 === i ? place(roundId, p, t, t) : null))));
    expect(placed.filter(Boolean).map((r) => r!.status)).toEqual(Array(8).fill(201));
    w.skewMs += 61_000;
    await until(async () => { const r = await see(roundId); if (r.state === 'BONUS') w.skewMs += 9_000; return r.finishedAt !== null; }, 'the round', 30_000);
    const { kind, pays } = byHand((await see(roundId)).draws);
    const { rows } = await w.rgsDb.pool.query('select bet_type, payout from bets where round_id = $1', [roundId]);
    for (const b of rows) expect([b.bet_type, b.payout]).toEqual([b.bet_type, b.bet_type === kind ? String(100 * (pays + 1)) : '0']);
  }
  const { rows: bets } = await w.rgsDb.pool.query('select * from bets');
  for (const p of players) expect(await w.balance(p)).toEqual({ cash: bets.filter((b) => b.player_id === p).reduce((a, b) => a + BigInt(b.payout) - BigInt(b.amount), 1_000_000n).toString(), reserved: '0' });
  await w.counted();
  expect(await compareRtp(w.rgsDb.pool)).toEqual([]);
  expect(await w.books()).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true });
  const lines: string[] = [];
  expect(await runVerifyCli(['--from', '2020-01-01T00:00:00Z'], { verifier: engines[0]!.runtime.service.verifier, print: (l) => lines.push(l) }), lines.join('\n')).toBe(0);
}, 120_000);

it('the RNG service goes away between the wheel and the bonus, and the wallet before the payments: both are made up for, once', async () => {
  await w.setUpWheel(engines[0]!, 'wheel-away', { wheel: [EXAMPLE_WHEEL.wheel.indexOf('pachinko')] });
  const roundId = await openRound('wheel-away');
  const p = await funded();
  expect((await place(roundId, p, 'pachinko', 'a')).status).toBe(201);
  w.skewMs += 61_000;
  await until(async () => (await see(roundId)).state === 'BONUS', 'the wheel to stop');
  await w.rng.stop();
  w.failures.length = 0;
  w.skewMs += 9_000;
  await until(async () => w.failures.some((f) => f.operation === 'drawBonus'), 'the bonus to fail');
  w.skewMs += 61_000;
  await until(async () => w.failures.some((f) => f.operation === 'bonusOverdue'), 'the alarm');
  expect((await engines[0]!.runtime.status()).overdueBonuses).toBe(1);
  expect(await see(roundId)).toMatchObject({ state: 'BONUS', results: null });
  await w.wallet.stop();
  await w.rng.start();
  await until(async () => (await see(roundId)).results !== null, 'the bonus', 30_000);
  await w.wallet.start();
  await until(async () => { w.skewMs += 1_000; return (await see(roundId)).finishedAt !== null; }, 'the payment', 30_000);
  const r = await see(roundId);
  expect(await w.balance(p)).toEqual({ cash: String(1_000_000 - 100 + 100 * (r.results.multiplier + 1)), reserved: '0' });
  expect((await call(engines[1]!, 'POST', `/v1/audit/rounds/${roundId}/verify`)).body).toMatchObject({ ok: true, problems: [], unchecked: [] });
}, 120_000);

it('two operators call a round off over HTTP, and only if it is stuck indeed', async () => {
  await w.setUpWheel(engines[0]!, 'wheel-off', { wheel: [EXAMPLE_WHEEL.wheel.indexOf('coin_flip')] });
  const roundId = await openRound('wheel-off');
  const p = await funded();
  expect((await place(roundId, p, 'coin_flip', 'a')).status).toBe(201);
  const post = (path: string, actor: string) => call(engines[1]!, 'POST', `/v1/rounds/${roundId}/${path}`, { actor, reason: 'incident 12' });
  expect(await post('stuck', 'anna')).toMatchObject({ status: 409, body: { error: { detail: { reason: 'not_stuck' } } } });
  w.skewMs += 61_000;
  await until(async () => (await see(roundId)).state === 'BONUS', 'the wheel to stop');
  await w.rng.stop();
  try {
    expect(await post('stuck', 'anna')).toMatchObject({ status: 409, body: { error: { detail: { reason: 'too_early' } } } });
    w.skewMs += 69_000;
    expect(await post('stuck', 'anna')).toMatchObject({ status: 200, body: { reportedBy: 'anna' } });
    expect((await post('stuck/confirm', 'anna')).status).toBe(403);
    expect(await post('stuck/confirm', 'ben')).toMatchObject({ status: 200, body: { state: 'VOIDED', voidReason: 'cannot_finish' } });
  } finally { await w.rng.start(); }
  await until(async () => (await w.balance(p)).reserved === '0', 'the stake');
  expect((await w.balance(p)).cash).toBe('1000000');
}, 60_000);
