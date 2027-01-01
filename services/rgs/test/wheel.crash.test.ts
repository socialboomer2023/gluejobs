import { afterAll, beforeAll, expect, it } from 'vitest';
import fc from 'fast-check';
import type { Kind } from '@gp/game-money-wheel';
import type { RgsService } from '../src/index';
import { Crash } from './crash';
import { Kit, wheelDraws } from './kit';

let k: Kit;
let key: string;
beforeAll(async () => { k = await Kit.create('rgs_wcrash'); key = await k.wheel({}, {}, { maxWin: '30000', limits: { default: { min: '10', max: '100' } } }); });
afterAll(async () => { await k?.stop(); });

interface Told { crashed: boolean; trace: string[] }
/**
 * One story, told by an engine that dies at given boundaries: a round that ends with a number, and one that ends with pachinko after two doubles,
 * in which the payouts of a player are cut. After each death another engine goes on. `retry`: whether a player who got no answer asks again.
 */
async function story(deaths: number[], retry: boolean): Promise<Told> {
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
  const settle = async (roundId: string): Promise<void> => {
    for (let i = 0; ; i++) {
      if (i > 60) throw new Error(`the round does not end: ${JSON.stringify(await k.round(roundId))}`);
      await attempt(() => engine.advancer.advance(roundId));
      const r = await k.round(roundId);
      if (r.finished_at !== null && r.due_at === null) return;
      skewMs += 5_000;
    }
  };
  const players = [k.player(1_000n), k.player(150n)]; // the second one cannot pay for everything
  const cash = players.map((p) => k.wallet.balance(`player:${p}:cash`));
  const tableId = k.id('t');
  await k.service.tables.create({ tableId, configKey: key, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 20_000, drawDeadlineMs: 60_000, actor: 't' });
  const told: string[] = [];
  const rounds: string[] = [];
  const outcomes: [Kind, Parameters<typeof wheelDraws>[1]][] = [['number_5', { topSlot: 'number_5', times: 7 }], ['pachinko', { bonus: [[...Array(16).keys()], 14, 15, 13, 0, 0, 0], topSlot: 'pachinko', times: 2 }]];
  for (const [segment, o] of outcomes) {
    k.rng.next = wheelDraws(segment, o);
    await attempt(async () => { await engine.rounds.openDue(); if (crash.dead) throw new Error('dead'); });
    const { roundId } = (await k.service.rounds.current(tableId))!;
    expect(rounds).not.toContain(roundId);
    rounds.push(roundId);
    for (const playerId of players) for (const [type, amount] of [[segment, 90n], ['number_1', 20n], [segment, 10n]] as const) {
      await attempt(async () => { told.push((await engine.bets.place({ roundId, playerId, betKey: `${type}-${amount}`, currency: 'USD', amount, selection: { type } })).betId); }, retry);
    }
    skewMs += 20_000;
    await settle(roundId);
    expect((await k.service.rounds.get(roundId)).results).toMatchObject({ multiplier: segment === 'number_5' ? 35 : 520 });
    skewMs += 60_000;
  }
  await k.service.tables.update({ tableId, actor: 't', status: 'closed' });
  trace.push(...crash.trace);

  // ---- what must hold whatever has happened ----
  for (const [n, roundId] of rounds.entries()) {
    for (const b of await k.query('select * from bets where round_id = $1 order by seq', [roundId])) {
      expect(b.closed_at, 'every bet is closed').not.toBeNull();
      const moves = k.wallet.movements.filter((m) => m.endsWith(b.bet_id));
      expect(moves, 'one reservation and one closing').toEqual(moves.length === 0 ? [] : [`reserve:${b.bet_id}`, `close:${b.bet_id}`]);
      if (b.accepted_at) { const i = players.indexOf(b.player_id); cash[i] = cash[i]! + BigInt(b.payout) - BigInt(b.amount); }
      if (told.includes(b.bet_id)) expect(b.accepted_at, 'what the player was told is true').not.toBeNull();
    }
    const events = (await k.outbox(roundId)).map((e) => e.topic);
    for (const [topic, times] of [['opened', 1], ['bonus', n], ['resolved', 1], ['settled', 1], ['voided', 0]] as const) expect(events.filter((e) => e === `rgs.round.${topic}`), topic).toHaveLength(times);
    expect(k.rng.log.filter((d) => d.roundId === roundId), 'each draw once').toHaveLength(n === 0 ? 3 : 10);
    expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [], unchecked: [] });
  }
  for (const [i, p] of players.entries()) expect([k.wallet.balance(`player:${p}:reserved`), k.wallet.balance(`player:${p}:cash`)], 'the player has what the results say').toEqual([0n, cash[i]]);
  expect(k.wallet.total(), 'money is neither made nor lost').toBe(0n);
  return { crashed, trace };
}

it('an engine that dies at any boundary leaves nothing that its successor cannot finish: no draw, no bonus, no bet, no payment', async () => {
  const seen = new Set<string>();
  let boundary = 0;
  for (; ; boundary++) {
    let result: Told;
    try { result = await story([boundary], boundary % 2 === 0); } catch (e) { throw new Error(`death at boundary ${boundary}: ${e instanceof Error ? e.message : e}`, { cause: e }); }
    result.trace.forEach((t) => seen.add(t));
    if (!result.crashed) break;
  }
  expect(boundary).toBeGreaterThan(100);
  for (const w of ['before commit', 'after commit', 'after wallet.reserve', 'before wallet.settle', 'after wallet.settle', 'before rng.draw', 'after rng.draw', 'after rng.release']) expect(seen).toContain(w);
}, 180_000);

it('engines that die again and again', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.nat(90), { maxLength: 6 }), fc.boolean(), async (deaths, retry) => { await story(deaths, retry); }), { numRuns: 20, seed: 20270102 });
}, 120_000);
