import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { RgsService } from '../src/index';
import { Crash } from './crash';
import { Kit, RED, straight } from './kit';

let k: Kit;
beforeAll(async () => { k = await Kit.create('rgs_crash'); });
afterAll(async () => { await k?.stop(); });

const CASH = 1_000n;
interface Outcome { crashed: boolean; trace: string[] }

/**
 * One story, told by an engine that dies at a given boundary: a round is opened, three bets are placed (one of which cannot be paid
 * for), and the round is played to its end. After the death another engine goes on. `retry`: whether the player, who got no answer,
 * repeats the request that was cut short.
 */
async function story(mode: 'live' | 'instant', deaths: number[], retry: boolean, bets: { selection: unknown; amount: bigint }[]): Promise<Outcome> {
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
  /** Repeats until an engine lives to the end of it, or once if the caller gives up. */
  const attempt = async (step: () => Promise<unknown>, again = true): Promise<void> => {
    for (;;) {
      let error: unknown;
      try { await step(); } catch (e) { error = e; }
      if (!crash.dead) {
        const code = (error as { code?: string } | undefined)?.code;
        if (error !== undefined && !['INSUFFICIENT_FUNDS', 'INVALID_STATE', 'RULE_VIOLATION'].includes(code!)) throw error;
        return trace.push(...crash.trace) as never;
      }
      crashed = true;
      boot();
      if (!again) return;
    }
  };

  const player = k.player(CASH);
  const tableId = k.id('t');
  let roundId = '';
  if (mode === 'live') {
    await k.service.tables.create({ tableId, configKey: 'roulette', mode, bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, actor: 't' });
    await attempt(async () => { await engine.rounds.openDue(); if (crash.dead) throw new Error('dead'); });
    await k.service.tables.update({ tableId, actor: 't', status: 'closed' });
    roundId = (await k.service.rounds.current(tableId))!.roundId;
  } else {
    await attempt(async () => { roundId = (await engine.rounds.openInstant({ playerId: player, roundKey: tableId, tableId: 'solo' })).roundId; });
  }
  const told: string[] = [];
  for (const [i, b] of bets.entries()) await attempt(async () => { const r = await engine.bets.place({ roundId, playerId: player, betKey: `b${i}`, currency: 'USD', ...b }); told.push(r.betId); }, retry);

  if (mode === 'instant') await attempt(() => engine.rounds.play({ roundId, playerId: player, clientSeed: 'seed' }));
  else skewMs = 20_000;
  // Workers of whatever engine is alive, until nothing is left to do. Time passes between their attempts.
  for (let i = 0; ; i++) {
    if (i > 60) throw new Error(`the round does not end: ${JSON.stringify(await k.round(roundId))}`);
    try { await engine.advancer.advance(roundId); } catch (e) { if (!crash.dead) throw e; }
    if (crash.dead) { crashed = true; trace.push(...crash.trace); boot(); continue; }
    const r = await k.round(roundId);
    if (r.finished_at !== null && r.due_at === null) break;
    if (mode === 'instant' && r.state === 'OPEN') skewMs = 600_000; // no bet was accepted, so it could not be played
    skewMs += 5_000;
  }
  trace.push(...crash.trace);

  // ---- what must hold whatever has happened ----
  const rows = await k.query('select * from bets where round_id = $1 order by seq', [roundId]);
  const events = (await k.outbox(roundId)).map((e) => ({ topic: e.topic as string, betId: e.payload.betId as string }));
  const drawn = k.rng.log.filter((d) => d.roundId === roundId);
  const round = await k.round(roundId);
  expect(round.state === 'SETTLED' ? drawn.length : drawn.length <= 1 ? 1 : 2, 'one draw per round').toBe(1);
  let cash = CASH;
  for (const b of rows) {
    expect(b.closed_at, 'every bet is closed').not.toBeNull();
    const accepted = b.accepted_at !== null;
    if (accepted && b.state === 'SETTLED') cash += BigInt(b.payout) - BigInt(b.amount);
    const moves = k.wallet.movements.filter((m) => m.endsWith(b.bet_id));
    expect(moves, 'one reservation and one closing').toEqual(moves.length === 0 ? [] : [`reserve:${b.bet_id}`, `close:${b.bet_id}`]);
    if (accepted) expect(moves).toHaveLength(2);
    const announced = events.filter((e) => e.betId === b.bet_id).map((e) => e.topic);
    expect(announced).toEqual(accepted ? ['rgs.bet.placed', b.state === 'SETTLED' ? 'rgs.bet.settled' : 'rgs.bet.voided'] : []);
  }
  for (const betId of told) expect(rows.find((b) => b.bet_id === betId)?.accepted_at, 'what the player was told is true').toBeTruthy();
  if (retry) expect(new Set(told).size, 'a player who repeats the request gets every bet that can be paid for').toBe(rows.filter((b) => b.accepted_at !== null).length);
  expect(k.wallet.balance(`player:${player}:reserved`), 'no stake is left behind').toBe(0n);
  expect(k.wallet.balance(`player:${player}:cash`), 'the player has what the results say').toBe(cash);
  expect(k.wallet.total(), 'money is neither made nor lost').toBe(0n);
  expect(events.filter((e) => ['rgs.round.settled', 'rgs.round.voided'].includes(e.topic))).toHaveLength(1);
  expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [], unchecked: [] });
  return { crashed, trace };
}

const BETS = [{ selection: straight(7), amount: 100n }, { selection: RED, amount: 200n }, { selection: { type: 'black' }, amount: 900n }];

describe.each(['live', 'instant'] as const)('an engine that dies during a round (%s)', (mode) => {
  it.each([true, false])('at any boundary leaves nothing behind that its successor cannot finish; the player repeats: %s', async (retry) => {
    let boundaries = 0;
    const seen = new Set<string>();
    for (;; boundaries++) {
      let result: Outcome;
      try { result = await story(mode, [boundaries], retry, BETS); } catch (e) { throw new Error(`death at boundary ${boundaries}: ${e instanceof Error ? e.message : e}`, { cause: e }); }
      result.trace.forEach((t) => seen.add(t));
      if (!result.crashed) break;
    }
    // Every kind of boundary has been one of them.
    expect(boundaries).toBeGreaterThan(40);
    expect(seen).toContain('after wallet.reserve');
    for (const w of ['before commit', 'after commit', 'before wallet.settle', 'after wallet.settle', 'before rng.draw', 'after rng.draw', ...(mode === 'instant' ? ['after rng.commit', 'after rng.setClientSeed', 'after rng.reveal'] : [])]) expect(seen).toContain(w);
  });
});

it('engines that die again and again, with random bets', async () => {
  const bet = fc.record({ selection: fc.constantFrom<unknown>(RED, { type: 'dozen', index: 2 }, { type: 'split', numbers: [0, 2] }, straight(3), { type: 'high' }), amount: fc.bigInt(1n, 700n) });
  await fc.assert(fc.asyncProperty(fc.constantFrom('live' as const, 'instant' as const), fc.array(fc.nat(45), { maxLength: 6 }), fc.boolean(), fc.array(bet, { maxLength: 4 }), async (mode, deaths, retry, bets) => { await story(mode, deaths, retry, bets); }), { numRuns: 40, seed: 20261229 });
});
