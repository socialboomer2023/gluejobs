import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { verifyFairDraw } from '@gp/fair';
import { cardOf, shoeCommitment } from '@gp/game-blackjack';
import { compareRtp, runVerifyCli } from '../src/index';
import { playSeat, playTable } from './hands.play';
import { Platform, call, type RgsInstance } from './world';

/** Real ledger, wallet, rules, player and RNG services over HTTP, and two engines. */
let w: Platform;
let broker: TestBroker;
let engines: RgsInstance[] = [];
beforeAll(async () => {
  broker = new TestBroker();
  w = await Platform.create('rgs_h2e', broker);
  engines = [await w.startEngine(), await w.startEngine()];
  await w.setUpHands(engines[0]!);
}, 60_000);
afterAll(async () => { await Promise.all(engines.map((e) => e.stop())); await w?.stop(); await broker?.close(); });
afterEach(() => { w.failures.length = 0; });

const funded = async (amount = '100000') => { const p = await w.base.player(); await w.fund(p, amount); return p; };
const finished = (roundId: string) => until(async () => (await call(engines[0]!, 'GET', `/v1/rounds/${roundId}`)).body.finishedAt !== null, 'the round to finish', 30_000);

it('many rounds with a shared shoe: ledger, engine and totals agree, and every round verifies', async () => {
  const players = await Promise.all(Array.from({ length: 5 }, () => funded()));
  const actions = new Map<string, number>();
  const rounds: string[] = [];
  for (let n = 0; n < 12; n++) rounds.push(await playTable(w, engines[n % 2]!, players, (action, a) => { expect(a.status, JSON.stringify(a.body)).toBe(200); actions.set(action, (actions.get(action) ?? 0) + 1); }));
  await finished(rounds.at(-1)!);
  for (const a of ['split', 'double', 'hit', 'stand']) expect(actions.get(a), a).toBeGreaterThan(0);
  const { rows: shoes } = await w.rgsDb.pool.query('select shoe_round_id, count(*)::int as n from rounds where round_id = any($1) group by 1', [rounds]);
  expect(shoes.some((s) => s.n > 1), 'a shoe has served several rounds').toBe(true);
  expect(shoes.length).toBeGreaterThan(1);
  const { rows: bets } = await w.rgsDb.pool.query('select * from bets');
  for (const p of players) expect(await w.balance(p)).toEqual({ cash: bets.filter((b) => b.player_id === p).reduce((a, b) => a + BigInt(b.payout) - BigInt(b.amount), 100_000n).toString(), reserved: '0' });
  await w.counted();
  expect(await compareRtp(w.rgsDb.pool)).toEqual([]);
  const books = await w.books();
  expect(books).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true, wagers: bets.reduce((a, b) => a + BigInt(b.amount), 0n), payouts: -bets.reduce((a, b) => a + BigInt(b.payout), 0n) });
  const lines: string[] = [];
  expect(await runVerifyCli(['--from', '2020-01-01T00:00:00Z'], { verifier: engines[0]!.runtime.service.verifier, print: (l) => lines.push(l) }), lines.join('\n')).toBe(0);
}, 90_000);

it('the rules, the wallet and the RNG service go away in the middle of a round: no hand is lost and no money stuck', async () => {
  const players = await Promise.all(Array.from({ length: 5 }, () => funded()));
  const answers: [string, number, string | undefined][] = [];
  const during = async (stop: () => Promise<unknown>, back: () => Promise<unknown>) => {
    const roundId = await playTable(w, engines[0]!, players, (action, a) => answers.push([action, a.status, a.body.error?.code]), stop);
    // The hand is over for everybody, whatever is away: what remains is to pay.
    await until(async () => ['RESOLVED', 'SETTLING', 'SETTLED'].includes((await call(engines[0]!, 'GET', `/v1/rounds/${roundId}`)).body.state), 'the result', 30_000);
    await back();
    w.skewMs += 61_000;
    await finished(roundId);
    expect((await call(engines[1]!, 'POST', `/v1/audit/rounds/${roundId}/verify`)).body).toMatchObject({ ok: true, problems: [], unchecked: [] });
    for (const p of players) expect((await w.balance(p)).reserved).toBe('0');
  };
  await during(() => w.rng.stop(), () => w.rng.start());
  expect(answers.every(([, status]) => status === 200), 'nothing needs the RNG service once the shoe is there').toBe(true);
  for (let n = 0; n < 6 && !answers.some(([, status]) => status === 503); n++) await during(() => w.wallet.stop(), () => w.wallet.start());
  for (const [action, status, code] of answers) {
    if (['hit', 'stand', 'no_insurance'].includes(action)) expect(status, action).toBe(200);
    else if (status !== 200) expect([status, code]).toEqual([503, 'WALLET_UNAVAILABLE']);
  }
  expect(answers.some(([, status]) => status === 503), 'a stake was asked for in vain').toBe(true);
  expect(await w.books()).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true });
}, 120_000);

it('a player can work out the own hand with nothing but what the page has shown', async () => {
  for (let n = 0; n < 3; n++) {
    const p = await funded();
    const opened = (await call(engines[0]!, 'POST', '/v1/instant-rounds', { playerId: p, roundKey: 'one', tableId: 'hands-solo' })).body;
    expect(opened.draws).toEqual([]);
    await call(engines[0]!, 'POST', `/v1/rounds/${opened.roundId}/bets`, { playerId: p, betKey: 'b', currency: 'USD', amount: '100', selection: { seat: 0 } });
    const seen: any[] = [(await call(engines[0]!, 'POST', `/v1/rounds/${opened.roundId}/play`, { playerId: p, clientSeed: 'chosen-by-me' })).body.play.hand];
    await playSeat(engines[0]!, opened.roundId, p, 0, (_a, r) => { if (r.status === 200) seen.push(r.body.round.play.hand); });
    let told: any;
    await until(async () => { told = (await call(engines[0]!, 'GET', `/v1/rounds/${opened.roundId}`)).body; return told.serverSeed !== null; }, 'the seed');
    const [shoe, salt] = told.draws;
    for (const [i, d] of [shoe, salt].entries()) expect(verifyFairDraw({ serverSeedHex: told.serverSeed, commitment: opened.commitment, clientSeed: 'chosen-by-me', roundId: opened.roundId, drawSeq: 0, spec: opened.drawPlan[i].spec, claimed: d.value })).toBe(true);
    for (const h of seen) expect(h.commitment).toBe(shoeCommitment(shoe.value, salt.value));
    // Two columns: the player has the first, the dealer the second.
    const column = (c: number) => (shoe.value as number[]).filter((_, i) => i % 2 === c).map(cardOf);
    const { results } = told;
    expect(results.dealer.cards).toEqual(column(1).slice(0, results.dealer.cards.length));
    const cards = results.seats[0].hands.flatMap((x: any) => x.cards);
    expect([...cards].sort()).toEqual(column(0).slice(0, cards.length).sort());
  }
}, 60_000);
