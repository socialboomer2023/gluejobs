import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { createTransportPool } from '@gp/db';
import { TestBroker, until } from '@gp/broker/testing';
import { verifyFairDraw } from '@gp/rng/src/fair';
import { HttpRngClient } from '@gp/rng-client';
import { HttpWalletClient } from '@gp/wallet-client';
import { RgsService, compareRtp, productionGames, runVerifyCli } from '../src/index';
import { Crash } from './crash';
import { RED, straight } from './kit';
import { Platform, Server, call, type RgsInstance } from './world';

let w: Platform;
let broker: TestBroker;
let rgs: RgsInstance;
beforeAll(async () => {
  broker = new TestBroker();
  w = await Platform.create('rgs_e2e', broker);
  rgs = await w.startEngine();
  await w.setUp(rgs);
}, 60_000);
afterAll(async () => { await rgs?.stop(); await w?.stop(); await broker?.close(); });
afterEach(() => { w.failures.length = 0; });

const funded = async (amount = '10000') => { const p = await w.base.player(); await w.fund(p, amount); return p; };
/** A round of the live table with time for bets. */
const liveRound = async (): Promise<string> => {
  let id = '';
  await until(async () => { const { round } = (await call(rgs, 'GET', '/v1/tables/live/round')).body; id = round?.roundId; return round?.state === 'OPEN' && round.bettingMsLeft > 30_000; }, 'an open round');
  return id;
};
const place = (roundId: string, playerId: string, selection: object, amount = '100', betKey = 'b') => call(rgs, 'POST', `/v1/rounds/${roundId}/bets`, { playerId, betKey, currency: 'USD', amount, selection });
const endBetting = () => { w.skewMs += 61_000; };
const state = async (roundId: string) => (await call(rgs, 'GET', `/v1/rounds/${roundId}`)).body;
const finished = (roundId: string) => until(async () => (await state(roundId)).finishedAt !== null, 'the round to finish', 30_000);
const verified = async (roundId: string) => expect((await call(rgs, 'POST', `/v1/audit/rounds/${roundId}/verify`)).body).toMatchObject({ ok: true, finished: true, problems: [], unchecked: [] });

it('deposit, bet, draw, payout: the money is where the wheel says', async () => {
  const [a, b] = [await funded(), await funded()];
  const roundId = await liveRound();
  const bets = [await place(roundId, a, RED), await place(roundId, a, straight(0), '10', 'c'), await place(roundId, b, { type: 'black' }, '300')];
  expect(bets.map((x) => [x.status, x.body.state])).toEqual([[201, 'ACCEPTED'], [201, 'ACCEPTED'], [201, 'ACCEPTED']]);
  expect(await w.balance(a)).toEqual({ cash: '9890', reserved: '110' });
  endBetting();
  await finished(roundId);
  const { results: { number }, display: { color }, draws } = await state(roundId);
  const wins = { a: (color === 'red' ? 200 : 0) + (number === 0 ? 360 : 0), b: color === 'black' ? 600 : 0 };
  expect(await w.balance(a)).toEqual({ cash: String(9890 + wins.a), reserved: '0' });
  expect(await w.balance(b)).toEqual({ cash: String(9700 + wins.b), reserved: '0' });
  // The draw is in the log of the RNG service, and nothing else is for this round.
  expect(await w.draws.listDraws(roundId)).toMatchObject([{ drawId: draws[0].drawId, value: number, mode: 'standard', purpose: 'spin' }]);
  await verified(roundId);
  const books = await w.books();
  expect(books).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true, payouts: BigInt(-(wins.a + wins.b)) });
  await w.counted();
  const totals = (await call(rgs, 'GET', '/v1/rtp?tableId=live')).body.totals;
  expect(totals).toMatchObject([{ bets: 3, wagered: '410', paid: String(wins.a + wins.b) }]);
  expect(await compareRtp(w.rgsDb.pool)).toEqual([]);
});

it('a provably-fair round can be checked with nothing but what the player has seen', async () => {
  const p = await funded();
  const opened = (await call(rgs, 'POST', '/v1/instant-rounds', { playerId: p, roundKey: 'one', tableId: 'solo' })).body;
  await place(opened.roundId, p, RED);
  const played = (await call(rgs, 'POST', `/v1/rounds/${opened.roundId}/play`, { playerId: p, clientSeed: 'chosen-by-me' })).body;
  expect(played).toMatchObject({ state: 'SETTLED', clientSeed: 'chosen-by-me' });
  const { spec, drawSeq } = opened.drawPlan[0];
  expect(verifyFairDraw({ serverSeedHex: played.serverSeed, commitment: opened.commitment, clientSeed: 'chosen-by-me', roundId: opened.roundId, drawSeq, spec, claimed: played.results.number })).toBe(true);
  expect(await w.balance(p)).toEqual({ cash: played.display.color === 'red' ? '10100' : '9900', reserved: '0' });
  await verified(opened.roundId);
});

it('self-exclusion and limits stand between the player and the table', async () => {
  const [excluded, limited] = [await funded(), await funded()];
  await w.base.players.setStatus(excluded, 'self_excluded', 'asked', 'player', { until: new Date(Date.now() + 86_400_000 * 2) });
  await until(async () => (await w.base.dbs.rules.pool.query('select status from player_eligibility where player_id = $1', [excluded])).rows[0].status === 'self_excluded', 'the exclusion to arrive');
  await w.rules.runtime.service.limits.set({ playerId: limited, currency: 'USD', kind: 'wager', period: 'day', amount: 150n, actor: 'player', reason: 'r' });
  const roundId = await liveRound();
  expect(await place(roundId, excluded, RED)).toMatchObject({ status: 403, body: { error: { code: 'RULE_VIOLATION', detail: { rule: expect.stringMatching(/player_status|self_exclusion/) } } } });
  expect((await place(roundId, limited, RED)).status).toBe(201);
  expect(await place(roundId, limited, RED, '51', 'c')).toMatchObject({ status: 403, body: { error: { detail: { rule: 'wager_limit' } } } });
  expect((await place(roundId, limited, RED, '50', 'd')).status).toBe(201);
  expect(await place(roundId, await funded('5'), RED)).toMatchObject({ status: 409, body: { error: { code: 'INSUFFICIENT_FUNDS' } } });
  expect(await w.balance(excluded)).toEqual({ cash: '10000', reserved: '0' });
  endBetting();
  await finished(roundId);
  await verified(roundId);
});

it('the RNG service is away: nobody wins, everybody has their stake back, and the next round waits for it', async () => {
  const p = await funded();
  const roundId = await liveRound();
  await place(roundId, p, RED);
  await w.rng.stop();
  endBetting();
  await until(async () => (await state(roundId)).state === 'DRAWING', 'the draw to be tried');
  expect((await call(rgs, 'POST', '/v1/instant-rounds', { playerId: p, roundKey: 'x', tableId: 'solo' }))).toMatchObject({ status: 503, body: { error: { code: 'RNG_UNAVAILABLE' } } });
  expect((await call(rgs, 'GET', '/v1/tables/live/round')).body.round.roundId, 'no further bets are collected').toBe(roundId);
  w.skewMs += 61_000;
  await finished(roundId);
  expect(await state(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'draw_timeout', results: null });
  expect(await w.balance(p)).toEqual({ cash: '10000', reserved: '0' });
  expect(w.failures).toContainEqual(expect.objectContaining({ operation: 'draw', code: 'RNG_UNAVAILABLE', roundId }));
  await w.rng.start();
  await verified(roundId);
  await liveRound();
});

it('the rules and the wallet are away: no bet; and what was won meanwhile is paid when the wallet is back', async () => {
  const p = await funded();
  const roundId = await liveRound();
  expect((await place(roundId, p, RED)).status).toBe(201);
  const without = new Server(() => w.base.walletApp({ url: 'http://127.0.0.1:1' })); // a wallet that cannot reach the rules
  await without.start();
  const engine = await w.startEngine({ wallet: new HttpWalletClient(without.url) });
  expect(await call(engine, 'POST', `/v1/rounds/${roundId}/bets`, { playerId: p, betKey: 'unruled', currency: 'USD', amount: '100', selection: RED })).toMatchObject({ status: 503, body: { error: { code: 'RULES_UNAVAILABLE' } } });
  expect(await w.balance(p)).toEqual({ cash: '9900', reserved: '100' });
  await engine.stop();
  await without.stop();
  await w.wallet.stop();
  expect(await place(roundId, p, RED, '100', 'late')).toMatchObject({ status: 503, body: { error: { code: 'WALLET_UNAVAILABLE' } } });
  endBetting();
  await until(async () => (await state(roundId)).state === 'SETTLING', 'the round to be resolved');
  await until(() => w.failures.some((f) => f.operation === 'closeBet'), 'a payment to fail');
  expect((await state(roundId)).finishedAt).toBeNull();
  await w.wallet.start();
  // The unanswered bets are only given up when their requests can no longer be on their way.
  w.skewMs += 61_000;
  await finished(roundId);
  await verified(roundId);
  expect((await w.balance(p)).reserved).toBe('0');
  expect((await call(rgs, 'GET', `/v1/players/${p}/history`)).body.items.map((i: { state: string }) => i.state)).toEqual(['CANCELLED', 'CANCELLED', 'SETTLED']);
});

it('engines that die while they settle with the real wallet and ledger pay everybody once', async () => {
  const players = [await funded(), await funded(), await funded()];
  await rgs.stop();
  const pool = createTransportPool(w.rgsDb.url, { onError: () => undefined });
  (pool.options as { max: number }).max = 4;
  const now = (t: Date) => new Date(t.getTime() + w.skewMs);
  const engine = (at: number) => {
    const crash = new Crash(at);
    return { crash, service: new RgsService({ pool: crash.pool(pool), games: productionGames(), rng: crash.remote('rng', new HttpRngClient(w.rng.url)), wallet: crash.remote('wallet', new HttpWalletClient(w.wallet.url)), ledger: w.base.ledger, now, leaseMs: 1 }) };
  };
  const sound = engine(Infinity).service;
  await sound.rounds.openDue();
  let round = (await sound.rounds.current('live'))!;
  if (round.state !== 'OPEN' || round.bettingMsLeft < 5000) { w.skewMs += 200_000; await sound.advancer.advance(round.roundId); await sound.rounds.openDue(); round = (await sound.rounds.current('live'))!; }
  for (const playerId of players) for (const [i, selection] of [RED, { type: 'black' }].entries()) await sound.bets.place({ roundId: round.roundId, playerId, betKey: `b${i}`, currency: 'USD', amount: 100n, selection });
  w.skewMs += 61_000;
  let deaths = 0;
  for (let at = 0; (await sound.rounds.get(round.roundId)).finishedAt === null; at = (at + 1) % 14) {
    const { crash, service } = engine(at);
    await service.advancer.advance(round.roundId).catch(() => undefined);
    if (crash.dead) deaths++;
    if (deaths > 200) throw new Error(`no progress: ${JSON.stringify([await sound.rounds.get(round.roundId), (await w.rgsDb.pool.query('select state, last_error, due_at from bets where round_id = $1', [round.roundId])).rows, crash.trace])}`);
  }
  expect(deaths).toBeGreaterThan(5);
  const zero = (await sound.rounds.get(round.roundId)).results!.number === 0;
  for (const p of players) expect(await w.balance(p)).toEqual({ cash: zero ? '9800' : '10000', reserved: '0' });
  expect(await sound.verifier.verifyRound(round.roundId)).toMatchObject({ ok: true, problems: [], unchecked: [] });
  await pool.end();
  rgs = await w.startEngine();
});

it('in the end every round verifies, the books balance and the totals agree', async () => {
  await rgs.runtime.service.tables.update({ tableId: 'live', actor: 'ops', status: 'closed' });
  w.skewMs += 200_000;
  await until(async () => Object.keys((await rgs.runtime.status()).unfinishedRounds).length === 0, 'every round to finish', 60_000);
  const lines: string[] = [];
  expect(await runVerifyCli(['--from', '2020-01-01T00:00:00Z'], { verifier: rgs.runtime.service.verifier, print: (l) => lines.push(l) }), lines.join('\n')).toBe(0);
  expect(await w.books()).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true });
  await w.counted();
  expect(await compareRtp(w.rgsDb.pool)).toEqual([]);
  const { rows: [t] } = await w.rgsDb.pool.query('select coalesce(sum(wagered), 0)::text as wagered, coalesce(sum(paid), 0)::text as paid from rtp_totals');
  const books = await w.books();
  expect([BigInt(t.wagered), BigInt(t.paid)], 'the totals of the engine are those of the ledger').toEqual([books.wagers, -books.payouts]);
  expect((await w.draws.audit()).ok).toBe(true);
});
