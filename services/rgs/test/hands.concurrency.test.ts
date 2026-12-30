import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTransportPool, type Pool } from '@gp/db';
import { PlatformError } from '@gp/contracts';
import type { RgsService } from '../src/index';
import { Kit } from './kit';

let k: Kit;
let key: string;
const pools: Pool[] = [];
/** Two instances, each with its own connections. */
let instances: RgsService[] = [];
beforeAll(async () => {
  k = await Kit.create('rgs_hconc');
  instances = [0, 1].map(() => { const pool = createTransportPool(k.db.url, { onError: () => undefined, connectionTimeoutMs: 15_000 }); pools.push(pool); return k.engine({ pool }); });
  key = await k.blackjack({ decks: 4, seats: 7, maxSeatsPerPlayer: 1, maxHands: 2 });
});
afterAll(async () => { await Promise.all(pools.map((p) => p.end())); await k?.stop(); });

const reasonOf = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'done' : r.reason instanceof PlatformError ? String(r.reason.detail.reason ?? r.reason.detail.rule ?? r.reason.code) : String(r.reason));
const LOW = ['2S 3S 2D 3D 4S', '2H 3H 4D 2D 3C', '2C 3C 4H 4C 2S', '4S 2S 3D 2H 3H', '3S 4S 2C 4D 2D', '4C 2D 3H 3S 4H', '3D 2C 2H 3C 4C', '9S TS'];
/** Seven players with little cards, so that all have much to decide. */
async function full() {
  const { roundId } = await k.handRound(key);
  const players = Array.from({ length: 7 }, () => k.player(1_000n));
  await Promise.all(players.map((playerId, seat) => instances[seat % 2]!.bets.place({ roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: { seat } })));
  k.skewMs += 20_000;
  k.shoe(LOW, 4);
  await k.service.advancer.advance(roundId);
  return { roundId, players };
}
const books = async (roundId: string, players: string[]) => {
  const bets = await k.query('select * from bets where round_id = $1', [roundId]);
  for (const p of players) {
    const due = bets.filter((b) => b.player_id === p && b.state === 'SETTLED').reduce((a, b) => a + BigInt(b.payout) - BigInt(b.amount), 1_000n);
    expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`)]).toEqual([due, 0n]);
  }
  expect(bets.every((b) => b.closed_at !== null)).toBe(true);
  expect(k.wallet.total()).toBe(0n);
  expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [] });
};

it('210 decisions at once over two instances: each seat makes one per turn, and gets its own cards', async () => {
  const { roundId, players } = await full();
  const send = (seat: number, turn: number, n: number) => Array.from({ length: n }, (_, i) => instances[i % 2]!.hands.act({ roundId, playerId: players[seat]!, seat, turn, action: 'hit', actionId: `${turn}-${i}` }));
  for (const turn of [0, 1]) {
    const results = await Promise.allSettled(players.flatMap((_, seat) => send(seat, turn, 15)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(7);
    expect(new Set(results.map(reasonOf))).toEqual(new Set(['done', 'stale_turn']));
  }
  const { play } = await k.service.rounds.get(roundId);
  // The columns of the shoe, whatever the order in which the requests came.
  expect(play!.hand!.seats.map((s) => s.hands[0]!.cards.map((c) => c[0]).join(' '))).toEqual(LOW.slice(0, 7).map((c) => c.split(' ').slice(0, 4).map((x) => x[0]).join(' ')));
  k.skewMs += 15_100;
  await Promise.all(instances.map((s) => s.advancer.advance(roundId)));
  await books(roundId, players);
});

it('200 decisions around the moment at which the time is over: what a player was told is what counts', async () => {
  const { roundId, players } = await full();
  let answered = 0;
  const told: { seat: number; turn: number }[] = [];
  /** Hits again and again until refused. */
  const eager = async (seat: number, n: number): Promise<string> => {
    for (let turn = 0; ; turn++) {
      try { await instances[n % 2]!.hands.act({ roundId, playerId: players[seat]!, seat, turn, action: 'hit', actionId: `${turn}` }); } catch (e) { return reasonOf({ status: 'rejected', reason: e }); }
      told.push({ seat, turn });
      if (++answered === 40) k.skewMs += 15_100; // in the middle of it, the time of all who have not decided since is over
    }
  };
  let going = true;
  const workers = instances.map(async (s) => { while (going) await s.hands.tick(roundId); });
  const ends = await Promise.all(players.flatMap((_, seat) => Array.from({ length: 28 }, (_x, n) => eager(seat, n))));
  going = false;
  await Promise.all(workers);
  expect([...new Set(ends)].every((e) => ['decision_time_over', 'stale_turn', 'hand_over', 'nothing_to_decide'].includes(e)), [...new Set(ends)].join()).toBe(true);
  const actions = await k.query('select seat, turn, action, automatic from round_actions where round_id = $1', [roundId]);
  for (const t of told) expect(actions.find((a) => a.seat === t.seat && a.turn === t.turn)).toMatchObject({ action: 'hit', automatic: false });
  k.skewMs += 30_000;
  await instances[0]!.advancer.advance(roundId);
  await books(roundId, players);
});

it('one player who doubles 15 times at once has one double, and pays for one', async () => {
  const { roundId } = await k.handRound(key);
  const p = k.player(1_000n);
  await k.service.bets.place({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 100n, selection: { seat: 0 } });
  k.skewMs += 20_000;
  k.shoe(['5 6 9', '', '', '', '', '', '', '7 T'], 4);
  await k.service.advancer.advance(roundId);
  const results = await Promise.allSettled(Array.from({ length: 15 }, (_, i) => instances[i % 2]!.act({ roundId, playerId: p, seat: 0, turn: 0, action: 'double', actionId: `d${i}` })));
  expect(results.filter((r) => r.status === 'fulfilled').length).toBeLessThanOrEqual(1);
  // If each one gave up the one before it, the hand is open still; then the last word is that of the player.
  if ((await k.round(roundId)).state === 'PLAYING') await k.service.act({ roundId, playerId: p, seat: 0, turn: 0, action: 'double', actionId: 'last' });
  k.skewMs += 120_000;
  await k.service.advancer.advance(roundId);
  const extras = await k.query('select state from bets where round_id = $1 and parent_bet_id is not null', [roundId]);
  expect(extras.filter((b) => b.state === 'SETTLED')).toHaveLength(1);
  expect(k.wallet.balance(`player:${p}:cash`)).toBe(1_200n);
  await books(roundId, [p]);
});

it('at the exposure cap, seats and later doubles together never cost more than was counted', async () => {
  const tight = await k.blackjack({ decks: 4, seats: 7, maxSeatsPerPlayer: 1, maxHands: 2 }, { currencies: { USD: { exposureCap: '3200', limits: { default: { min: '10', max: '1000' } } } } });
  const { roundId } = await k.handRound(tight);
  const players = Array.from({ length: 7 }, () => k.player(1_000n));
  // Two hands, both doubled and won: 8 times the stake. Four seats fit.
  const sat = await Promise.allSettled(players.map((playerId, seat) => instances[seat % 2]!.bets.place({ roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: { seat } })));
  expect(sat.map(reasonOf).sort()).toEqual([...Array(4).fill('done'), ...Array(3).fill('exposure_limit')]);
  k.skewMs += 20_000;
  k.shoe(['8 8 3 3 T T', '8 8 3 3 T T', '8 8 3 3 T T', '8 8 3 3 T T', '8 8 3 3 T T', '8 8 3 3 T T', '8 8 3 3 T T', '6 T T'].map((c, i) => (i < 7 && sat[i]!.status === 'rejected' ? '' : c)), 4);
  await k.service.advancer.advance(roundId);
  const playing = players.map((playerId, seat) => ({ playerId, seat })).filter(({ seat }) => sat[seat]!.status === 'fulfilled');
  await Promise.all(playing.map(async ({ playerId, seat }) => { for (const [turn, action] of ['split', 'double', 'double'].entries()) await instances[seat % 2]!.act({ roundId, playerId, seat, turn, action, actionId: `${turn}` }); }));
  expect((await k.round(roundId)).state).toBe('SETTLED');
  const [{ paid }] = await k.query('select sum(payout)::text as paid from bets where round_id = $1', [roundId]);
  expect([paid, await k.liability(roundId)]).toEqual(['3200', 3_200n]);
  await books(roundId, playing.map((x) => x.playerId));
});
