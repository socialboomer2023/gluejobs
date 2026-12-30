import { afterAll, beforeAll, expect } from 'vitest';
import type { RgsService } from '../src/index';
import { Crash } from './crash';
import { Kit } from './kit';

let k: Kit;
let live: string;
/** Before the tests of a file that tells stories. */
export function useStories(label: string): void {
  beforeAll(async () => {
    k = await Kit.create(label);
    live = await k.blackjack({ seats: 2, maxSeatsPerPlayer: 1, shuffle: 'cut-card', cutCard: 20 });
    const one = await k.blackjack({ decks: 1, seats: 1, maxSeatsPerPlayer: 1, blackjackPays: '6:5', maxHands: 2 });
    await k.service.tables.create({ tableId: 'solo-bj', configKey: one, mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, decisionMs: 15_000, actor: 't' });
  });
  afterAll(async () => { await k?.stop(); });
}

export interface Told { crashed: boolean; trace: string[]; seen: Set<string> }

/**
 * One story, told by an engine that dies at given boundaries: a round is opened, the seats bet, are dealt and decide, and the round is
 * played to its end; at a live table a second round goes on with the same shoe. After each death another engine goes on. `retry`: whether
 * a player who got no answer repeats the request; otherwise that seat is left alone, and its time runs out.
 */
export async function story(mode: 'live' | 'instant', deaths: number[], retry: boolean): Promise<Told> {
  let skewMs = 0;
  const now = (t: Date) => new Date(t.getTime() + skewMs);
  k.rng.now = () => now(new Date());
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
  /** Repeats until an engine lives to the end of it, or once if the caller gives up. True: it was answered. */
  const attempt = async (step: () => Promise<unknown>, again = true): Promise<boolean> => {
    for (;;) {
      let error: any;
      try { await step(); } catch (e) { error = e; }
      if (!crash.dead) {
        if (error !== undefined && !['INSUFFICIENT_FUNDS', 'INVALID_STATE'].includes(error.code)) throw error;
        return true;
      }
      crashed = true;
      trace.push(...crash.trace);
      boot();
      if (!again) return false;
    }
  };
  // The second one cannot pay for everything: one of the stakes is refused.
  const players = mode === 'live' ? [k.player(2_000n), k.player(150n)] : [k.player(2_000n)];
  const cash = players.map((p) => k.wallet.balance(`player:${p}:cash`));
  const before = k.rng.log.length;
  const tableId = mode === 'live' ? k.id('t') : 'solo-bj';
  if (mode === 'live') await k.service.tables.create({ tableId, configKey: live, mode, bettingWindowMs: 20_000, cadenceMs: 20_000, drawDeadlineMs: 60_000, decisionMs: 15_000, actor: 't' });
  // Eights to split and then 11 to double, 11 to double without money; the dealer has 6, T and T.
  const cards = mode === 'live' ? ['8 8 3 T 9 T 9', '5 6 7 T T 9', '6 T T T 8'] : ['8 8 3 T 9', '6 T T'];
  k.shoe(cards, mode === 'live' ? 2 : 1);
  const told: { roundId: string; seat: number; turn: number; action: string }[] = [];
  const rounds: string[] = [];

  for (let n = 0; n < (mode === 'live' ? 2 : 1); n++) {
    let roundId = '';
    if (mode === 'live') {
      await attempt(async () => { await engine.rounds.openDue(); if (crash.dead) throw new Error('dead'); });
      roundId = (await k.service.rounds.current(tableId))!.roundId;
    } else await attempt(async () => { roundId = (await engine.rounds.openInstant({ playerId: players[0]!, roundKey: 'one', tableId })).roundId; });
    rounds.push(roundId);
    const here: boolean[] = [];
    for (const [seat, playerId] of players.entries()) here.push(await attempt(() => engine.bets.place({ roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: { seat } }), retry));
    if (mode === 'live') skewMs += 20_000; else await attempt(() => engine.rounds.play({ roundId, playerId: players[0]!, clientSeed: 'seed' }));
    const refused = new Set<string>();
    for (let i = 0; ; i++) {
      if (i > 80) throw new Error(`the round does not end: ${JSON.stringify(await k.round(roundId))}`);
      await attempt(() => engine.advancer.advance(roundId));
      const r = await k.round(roundId);
      if (r.finished_at !== null && r.due_at === null) break;
      if (r.state === 'OPEN' && mode === 'instant') skewMs += 600_000;
      let acted = false;
      if (r.state === 'PLAYING') {
        for (const [seat, playerId] of players.entries()) {
          if (!here[seat]) continue;
          const own = await k.service.hands.own(roundId, playerId).catch(() => null);
          const legal = own?.seats[0]?.legal.map((a) => a.action) ?? [];
          const s = own?.round.play!.hand!.seats.find((x) => x.seat === seat);
          if (!s || legal.length === 0) continue;
          const total = s.active === null ? 0 : s.hands[s.active]!.total;
          const action = ['no_insurance', 'split'].find((a) => legal.includes(a)) ?? (total === 11 && legal.includes('double') && !refused.has(`${seat} ${s.turn}`) ? 'double' : total < 17 ? 'hit' : 'stand');
          here[seat] = await attempt(async () => {
            try { await engine.hands.act({ roundId, playerId, seat, turn: s.turn, action, actionId: `${s.turn}-${action}` }); told.push({ roundId, seat, turn: s.turn, action }); } catch (e: any) {
              if (e.code === 'INSUFFICIENT_FUNDS') refused.add(`${seat} ${s.turn}`);
              throw e;
            }
          }, retry);
          acted = true;
        }
      }
      if (!acted) skewMs += 5_100;
    }
  }
  trace.push(...crash.trace);

  // ---- what must hold whatever has happened ----
  let start = 0;
  for (const [n, roundId] of rounds.entries()) {
    const round = await k.round(roundId);
    const bets = await k.query('select * from bets where round_id = $1 order by seq', [roundId]);
    const actions = await k.query('select * from round_actions where round_id = $1 order by seq', [roundId]);
    const events = await k.outbox(roundId);
    for (const b of bets) {
      expect(b.closed_at, 'every stake is closed').not.toBeNull();
      const moves = k.wallet.movements.filter((m) => m === `reserve:${b.bet_id}` || m === `close:${b.bet_id}`);
      expect(moves, 'one reservation and one closing').toEqual(moves.length === 0 ? [] : [`reserve:${b.bet_id}`, `close:${b.bet_id}`]);
      if (b.accepted_at) { expect(moves).toHaveLength(2); if (b.state === 'SETTLED') { const i = players.indexOf(b.player_id); cash[i] = cash[i]! + BigInt(b.payout) - BigInt(b.amount); } }
      if (b.parent_bet_id && b.accepted_at) expect(actions.filter((a) => a.bet_id === b.bet_id), 'an accepted stake has its action').toHaveLength(1);
    }
    expect(actions.map((a) => a.seq)).toEqual(actions.map((_, i) => i + 1));
    for (const t of told.filter((x) => x.roundId === roundId)) expect(actions.find((a) => a.seat === t.seat && a.turn === t.turn), 'what a player was told has happened').toMatchObject({ action: t.action, automatic: false });
    expect(events.filter((e) => e.topic === 'rgs.hand.dealt')).toHaveLength(round.dealt_at ? 1 : 0);
    expect(events.filter((e) => e.topic === 'rgs.hand.action').map((e) => e.payload.view.version)).toEqual(actions.map((a) => a.seq));
    expect(events.filter((e) => ['rgs.round.settled', 'rgs.round.voided'].includes(e.topic))).toHaveLength(1);
    if (round.state === 'SETTLED') { expect(round.shoe_start, 'the shoe goes on where it was').toBe(n === 0 || round.shoe_round_id === roundId ? 0 : start); start = round.shoe_end; }
    expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [], unchecked: [] });
  }
  const drawn = k.rng.log.slice(before);
  const shoes = new Set((await k.query(`select distinct shoe_round_id as s from rounds where round_id = any($1) and dealt_at is not null`, [rounds])).map((r) => r.s));
  expect(drawn.length, 'one shoe and one salt for each shoe that was used').toBe(shoes.size * 2);
  for (const [i, p] of players.entries()) {
    expect(k.wallet.balance(`player:${p}:reserved`), 'no stake is left behind').toBe(0n);
    expect(k.wallet.balance(`player:${p}:cash`), 'the player has what the results say').toBe(cash[i]);
  }
  expect(k.wallet.total(), 'money is neither made nor lost').toBe(0n);
  return { crashed, trace, seen: new Set(told.map((t) => t.action)) };
}

/** Dies at every boundary, or at every `step`-th, one per story, until a story has none left. Returns how many there are. */
export async function everyBoundary(mode: 'live' | 'instant', retry: boolean, step = 1): Promise<number> {
  const seen = new Set<string>();
  for (let boundary = 0; ; boundary += step) {
    let result: Told;
    try { result = await story(mode, [boundary], retry); } catch (e) { throw new Error(`death at boundary ${boundary}: ${e instanceof Error ? e.message : e}`, { cause: e }); }
    result.trace.forEach((t) => seen.add(t));
    if (result.crashed) continue;
    if (mode === 'live') expect([...result.seen].sort()).toEqual(['double', 'hit', 'split', 'stand']);
    for (const w of ['before commit', 'after commit', 'before wallet.reserve', 'after wallet.reserve', 'before wallet.settle', 'after wallet.settle', 'before rng.draw', 'after rng.draw']) expect(seen).toContain(w);
    return boundary;
  }
}
