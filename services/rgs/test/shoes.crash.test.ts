import { afterAll, beforeAll, expect, it } from 'vitest';
import fc from 'fast-check';
import type { RgsService } from '../src/index';
import { Crash } from './crash';
import { Kit } from './kit';

let k: Kit;
let short: string;
beforeAll(async () => {
  k = await Kit.create('rgs_scrash');
  short = await k.baccarat({ cutCard: 12 });
  await k.service.tables.create({ tableId: 'solo-bac', configKey: await k.baccarat({ cutCard: null }), mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, actor: 't' });
});
afterAll(async () => { await k?.stop(); });

interface Told { crashed: boolean; trace: string[] }
/**
 * One story, told by an engine that dies at given boundaries: a shoe is shuffled, two rounds are dealt from it with bets of two players, the
 * second of which reaches the cut card, and the next shoe is shuffled. Or a round for one player. After each death another engine goes on.
 * `retry`: whether a player who got no answer repeats the request.
 */
async function story(mode: 'live' | 'instant', deaths: number[], retry: boolean): Promise<Told> {
  let skewMs = 0;
  const now = (t: Date) => new Date(t.getTime() + skewMs);
  k.rng.now = () => now(new Date());
  k.rng.next = [];
  const left = [...deaths];
  const trace: string[] = [];
  let crashed = false;
  let crash!: Crash;
  let engine!: RgsService;
  const boot = () => {
    crash = new Crash(left.shift() ?? Infinity);
    engine = k.engine({ pool: crash.pool(k.db.pool), rng: crash.remote('rng', k.rng), wallet: crash.remote('wallet', k.wallet), now, cancelGraceMs: 1000, closeConcurrency: 1 });
  };
  boot();
  const attempt = async (step: () => Promise<unknown>, again = true): Promise<void> => {
    for (;;) {
      let error: any;
      try { await step(); } catch (e) { error = e; }
      if (!crash.dead) { if (error !== undefined && !['INSUFFICIENT_FUNDS', 'INVALID_STATE'].includes(error.code)) throw error; return; }
      crashed = true;
      trace.push(...crash.trace);
      boot();
      if (!again) return;
    }
  };
  /** Workers of whatever engine is alive, until nothing is left to do for the round. */
  const settle = async (roundId: string): Promise<any> => {
    for (let i = 0; ; i++) {
      if (i > 60) throw new Error(`the round does not end: ${JSON.stringify(await k.round(roundId))}`);
      await attempt(() => engine.advancer.advance(roundId));
      const r = await k.round(roundId);
      if (r.finished_at !== null && r.due_at === null) return r;
      skewMs += r.state === 'OPEN' && mode === 'instant' ? 600_000 : 5_000;
    }
  };

  // The second one can pay for one of the two bets only.
  const players = mode === 'live' ? [k.player(1_000n), k.player(250n)] : [k.player(1_000n)];
  const cash = players.map((p) => k.wallet.balance(`player:${p}:cash`));
  const tableId = mode === 'live' ? k.id('t') : 'solo-bac';
  const rounds: string[] = [];
  const told: string[] = [];
  const before = k.rng.log.length;
  const bets = async (roundId: string) => {
    for (const playerId of players) for (const [type, amount] of [['player', 200n], ['banker', 100n]] as const) {
      await attempt(async () => { told.push((await engine.bets.place({ roundId, playerId, betKey: type, currency: 'USD', amount, selection: { type } })).betId); }, retry);
    }
  };
  if (mode === 'live') {
    await k.service.tables.create({ tableId, configKey: short, mode, bettingWindowMs: 20_000, cadenceMs: 25_000, drawDeadlineMs: 60_000, actor: 't' });
    // Player 9 to 0, then 9 to 0 again: cards 2 to 5, and 6 to 9; the third one ends behind the cut card.
    k.cards('A 3 9 T T T 9 T T T 9 T T T');
    for (let n = 0; n < 5; n++) {
      await attempt(async () => { await engine.rounds.openDue(); if (crash.dead) throw new Error('dead'); });
      const { roundId, shoe } = (await k.service.rounds.current(tableId))!;
      expect(roundId, 'a round follows the one before').not.toBe(rounds.at(-1));
      rounds.push(roundId);
      if (!shoe!.preparing) { await bets(roundId); skewMs += 20_000; }
      await settle(roundId);
      skewMs += 25_000;
    }
    await k.service.tables.update({ tableId, actor: 't', status: 'closed' });
  } else {
    let roundId = '';
    await attempt(async () => { ({ roundId } = await engine.rounds.openInstant({ playerId: players[0]!, roundKey: 'one', tableId })); });
    rounds.push(roundId);
    await bets(roundId);
    await attempt(() => engine.rounds.play({ roundId, playerId: players[0]!, clientSeed: 'seed' }));
    await settle(roundId);
  }
  trace.push(...crash.trace);

  // ---- what must hold whatever has happened ----
  let start = 0;
  for (const [n, roundId] of rounds.entries()) {
    const round = await k.round(roundId);
    const rows = await k.query('select * from bets where round_id = $1 order by seq', [roundId]);
    for (const b of rows) {
      expect(b.closed_at, 'every bet is closed').not.toBeNull();
      const moves = k.wallet.movements.filter((m) => m.endsWith(b.bet_id));
      expect(moves, 'one reservation and one closing').toEqual(moves.length === 0 ? [] : [`reserve:${b.bet_id}`, `close:${b.bet_id}`]);
      if (b.accepted_at) { expect(moves).toHaveLength(2); if (b.state === 'SETTLED') { const i = players.indexOf(b.player_id); cash[i] = cash[i]! + BigInt(b.payout) - BigInt(b.amount); } }
      if (told.includes(b.bet_id)) expect(b.accepted_at, 'what the player was told is true').not.toBeNull();
    }
    if (mode === 'live') {
      expect(round.state).toBe('SETTLED');
      const first = n === 0 || n === 4;
      expect([round.shoe_round_id === roundId, round.shoe_start], 'card follows card').toEqual([first, first ? 0 : start]);
      start = round.shoe_end;
      if (n < 4) expect((await k.round(rounds[0]!)).shoe_finished_at).not.toBeNull();
    }
    const events = (await k.outbox(roundId)).map((e) => e.topic);
    expect(events.filter((e) => e === 'rgs.round.opened')).toHaveLength(1);
    expect(events.filter((e) => e === 'rgs.round.settled' || e === 'rgs.round.voided')).toHaveLength(1);
    expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [], unchecked: [] });
  }
  if (mode === 'live') expect(k.rng.log.length - before, 'two shoes, each with its salt, and nothing else').toBe(4);
  for (const [i, p] of players.entries()) expect([k.wallet.balance(`player:${p}:reserved`), k.wallet.balance(`player:${p}:cash`)], 'the player has what the results say').toEqual([0n, cash[i]]);
  expect(k.wallet.total(), 'money is neither made nor lost').toBe(0n);
  return { crashed, trace };
}

it.each(['live', 'instant'] as const)('an engine that dies at any boundary leaves nothing that its successor cannot finish: no card, no bet, no payment (%s)', async (mode) => {
  const seen = new Set<string>();
  let boundary = 0;
  for (; ; boundary++) {
    let result: Told;
    try { result = await story(mode, [boundary], boundary % 2 === 0); } catch (e) { throw new Error(`death at boundary ${boundary}: ${e instanceof Error ? e.message : e}`, { cause: e }); }
    result.trace.forEach((t) => seen.add(t));
    if (!result.crashed) break;
  }
  expect(boundary).toBeGreaterThan(mode === 'live' ? 100 : 40);
  for (const w of ['before commit', 'after commit', 'after wallet.reserve', 'before wallet.settle', 'after wallet.settle', 'before rng.draw', 'after rng.draw']) expect(seen).toContain(w);
}, 180_000);

it('engines that die again and again', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('live' as const, 'instant' as const), fc.array(fc.nat(90), { maxLength: 6 }), fc.boolean(), async (mode, deaths, retry) => { await story(mode, deaths, retry); }), { numRuns: 20, seed: 20270101 });
}, 120_000);
