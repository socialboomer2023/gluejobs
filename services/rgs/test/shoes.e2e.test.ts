import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { verifyFairDraw } from '@gp/fair';
import { shoeCommitment } from '@gp/game-baccarat';
import { dealByHand, twentyUnitsReturn } from '../../../packages/game-baccarat/test/oracle';
import { cardOf } from '@gp/game-baccarat';
import { compareRtp, runVerifyCli } from '../src/index';
import { Platform, call, type RgsInstance } from './world';

/** Real ledger, wallet, rules, player and RNG services over HTTP, and two engines. */
let w: Platform;
let broker: TestBroker;
let engines: RgsInstance[] = [];
beforeAll(async () => {
  broker = new TestBroker();
  w = await Platform.create('rgs_s2e', broker);
  engines = [await w.startEngine(), await w.startEngine()];
  await w.setUpShoes(engines[0]!);
}, 60_000);
afterAll(async () => { await Promise.all(engines.map((e) => e.stop())); await w?.stop(); await broker?.close(); });
afterEach(() => { w.failures.length = 0; });

const TYPES = ['player', 'banker', 'tie', 'player_pair', 'banker_pair', 'either_pair'];
const TABLE = { commissionPercent: 5, tie: 8, pair: 11, eitherPair: 5, dragon: { natural: 1, margins: {} } };
const funded = async (amount = '100000') => { const p = await w.base.player(); await w.fund(p, amount); return p; };
const see = async (roundId: string) => (await call(engines[0]!, 'GET', `/v1/rounds/${roundId}`)).body;
/** One round of the live table with a bet of each player, paid to the last. */
async function playRound(players: string[], afterBets: () => Promise<unknown> = async () => undefined, paid = true): Promise<any> {
  let round: any;
  await until(async () => { ({ round } = (await call(engines[1]!, 'GET', '/v1/tables/shoes/round')).body); return round?.state === 'OPEN' && !round.shoe.preparing && round.bettingMsLeft > 30_000; }, 'an open round', 60_000);
  expect(round.shoe.commitment).toMatch(/^[0-9a-f]{64}$/);
  const placed = await Promise.all(players.flatMap((playerId, i) => [0, 1].map((n) => call(engines[(i + n) % 2]!, 'POST', `/v1/rounds/${round.roundId}/bets`, { playerId, betKey: `b${n}`, currency: 'USD', amount: String(20 * (i + 1)), selection: { type: TYPES[(i + 3 * n) % 6] } }))));
  expect(placed.map((p) => p.status), JSON.stringify(placed.map((p) => p.body))).toEqual(placed.map(() => 201));
  await afterBets();
  w.skewMs += 61_000;
  await until(async () => { const r = await see(round.roundId); return paid ? r.finishedAt !== null : r.results !== null; }, 'the round', 30_000);
  return { ...(await see(round.roundId)), before: round };
}

it('shoes from shuffle to cut card: ledger, engine and totals agree, every payout is that of the rules, and the shoe is what it was bound to', async () => {
  const players = await Promise.all(Array.from({ length: 6 }, () => funded()));
  const rounds: any[] = [];
  for (let n = 0; n < 12; n++) rounds.push(await playRound(players));
  const shoes = new Map<string, any[]>();
  for (const r of rounds) shoes.set(r.shoe.roundId, [...(shoes.get(r.shoe.roundId) ?? []), r]);
  expect(shoes.size).toBeGreaterThan(2);
  let checked = 0;
  for (const [shoeId, dealt] of shoes) {
    const shoe = await see(shoeId);
    if (!shoe.shoe.finished) continue;
    const [{ value: order }, { value: salt }] = shoe.draws;
    for (const r of dealt) {
      expect(r.before.shoe.commitment, 'what was shown before the bets').toBe(shoeCommitment(order, salt));
      // Dealt again by hand, by somebody who knows only the order and where the round began.
      const again = dealByHand((order as number[]).slice(r.shoe.start).map(cardOf));
      expect([r.results.player.cards, r.results.banker.cards]).toEqual([again.player, again.banker]);
      const { rows } = await w.rgsDb.pool.query('select bet_type, amount, payout from bets where round_id = $1', [r.roundId]);
      for (const b of rows) { expect(Number(b.payout), b.bet_type).toBe((Number(b.amount) / 20) * twentyUnitsReturn(b.bet_type, again, TABLE)); checked++; }
    }
  }
  expect(checked).toBeGreaterThan(40);
  const { rows: bets } = await w.rgsDb.pool.query('select * from bets');
  for (const p of players) expect(await w.balance(p)).toEqual({ cash: bets.filter((b) => b.player_id === p).reduce((a, b) => a + BigInt(b.payout) - BigInt(b.amount), 100_000n).toString(), reserved: '0' });
  await w.counted();
  expect(await compareRtp(w.rgsDb.pool)).toEqual([]);
  expect(await w.books()).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true, wagers: bets.reduce((a, b) => a + BigInt(b.amount), 0n), payouts: -bets.reduce((a, b) => a + BigInt(b.payout), 0n) });
  const lines: string[] = [];
  expect(await runVerifyCli(['--from', '2020-01-01T00:00:00Z'], { verifier: engines[0]!.runtime.service.verifier, print: (l) => lines.push(l) }), lines.join('\n')).toBe(0);
}, 120_000);

it('the RNG service and the wallet go away after the bets: the cards come from the stored shoe, and payments are made when the wallet is back', async () => {
  const players = await Promise.all(Array.from({ length: 6 }, () => funded()));
  const first = await playRound(players, () => w.rng.stop());
  await w.rng.start();
  expect(first.state).toBe('SETTLED');
  const second = await playRound(players, () => w.wallet.stop(), false);
  expect(second).toMatchObject({ state: expect.stringMatching(/^(RESOLVED|SETTLING)$/), results: { winner: expect.any(String) } });
  await w.wallet.start();
  w.skewMs += 61_000;
  await until(async () => (await see(second.roundId)).finishedAt !== null, 'the payments', 30_000);
  for (const r of [first, second]) expect((await call(engines[1]!, 'POST', `/v1/audit/rounds/${r.roundId}/verify`)).body).toMatchObject({ ok: true, problems: [], unchecked: [] });
  for (const p of players) expect((await w.balance(p)).reserved).toBe('0');
  expect(await w.books()).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true });
}, 120_000);

it('a player can work out the own round with nothing but what the page has shown', async () => {
  for (let n = 0; n < 5; n++) {
    const p = await funded();
    const opened = (await call(engines[0]!, 'POST', '/v1/instant-rounds', { playerId: p, roundKey: 'one', tableId: 'shoes-solo' })).body;
    for (const [i, type] of ['player', 'banker', 'tie', 'player_pair'].entries()) expect((await call(engines[0]!, 'POST', `/v1/rounds/${opened.roundId}/bets`, { playerId: p, betKey: `b${i}`, currency: 'USD', amount: '100', selection: { type } })).status).toBe(201);
    await call(engines[0]!, 'POST', `/v1/rounds/${opened.roundId}/play`, { playerId: p, clientSeed: 'chosen-by-me' });
    let told: any;
    await until(async () => { told = await see(opened.roundId); return told.serverSeed !== null && told.finishedAt !== null; }, 'the seed');
    const [{ value: order }] = told.draws;
    expect(verifyFairDraw({ serverSeedHex: told.serverSeed, commitment: opened.commitment, clientSeed: 'chosen-by-me', roundId: opened.roundId, drawSeq: 0, spec: opened.drawPlan[0].spec, claimed: order })).toBe(true);
    const cards = (order as number[]).map(cardOf);
    const burned = { A: 1, T: 10, J: 10, Q: 10, K: 10 }[cards[0]![0]!] ?? Number(cards[0]![0]);
    const again = dealByHand(cards.slice(1 + burned));
    expect([told.results.player.cards, told.results.banker.cards, told.results.burn]).toEqual([again.player, again.banker, { card: cards[0], count: burned }]);
    const back = ['player', 'banker', 'tie', 'player_pair'].reduce((a, t) => a + 5 * twentyUnitsReturn(t, again, TABLE), 0);
    expect(await w.balance(p)).toEqual({ cash: String(100_000 - 400 + back), reserved: '0' });
  }
}, 60_000);
