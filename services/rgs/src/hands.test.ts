import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { until } from '@gp/broker/testing';
import { withTx } from '@gp/db';
import { ErrorCode, HandViewSchema, PlatformError, type HandView } from '@gp/contracts';
import { shoeCommitment } from '@gp/game-blackjack';
import { sha256Hex } from '@gp/fair';
import { Kit, blackjackConfig, down } from '../test/kit';
import type { ActInput, OwnHand, PlaceBet, RgsService } from './index';

let k: Kit;
let key: string;
let cut: string;
beforeAll(async () => {
  k = await Kit.create('rgs_hands');
  key = await k.blackjack();
  cut = await k.blackjack({ seats: 1, maxSeatsPerPlayer: 1, shuffle: 'cut-card', cutCard: 9 });
  await k.blackjack({ decks: 1, seats: 1, maxSeatsPerPlayer: 1, blackjackPays: '6:5' });
  await k.service.tables.create({ tableId: 'solo-bj', configKey: (await k.query(`select config_key from game_configs where config->'game'->>'decks' = '1'`))[0].config_key, mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, decisionMs: 15_000, actor: 't' });
});
afterAll(async () => { await k?.stop(); });
afterEach(async () => {
  k.skewMs = 0; k.failures.length = 0; k.rng.next = [];
  for (const f of [k.wallet.faults, k.rng.faults]) { f.on = undefined; f.down.clear(); }
  k.wallet.rules = () => null;
  expect(k.wallet.total(), 'money is neither made nor lost').toBe(0n);
});

const place = (roundId: string, seat: number, playerId: string, over: Partial<PlaceBet> = {}) => k.service.bets.place({ roundId, playerId, betKey: k.id('key'), currency: 'USD', amount: 100n, selection: { seat }, ...over });
const advance = (roundId: string, s: RgsService = k.service) => s.advancer.advance(roundId);
/** A round in which the given seats play with the given cards, dealt. Without a player for a seat it stays empty. */
async function dealt(columns: string[], players: (string | null)[], configKey = key) {
  const { roundId, tableId } = await k.handRound(configKey);
  for (const [seat, p] of players.entries()) if (p) await place(roundId, seat, p);
  k.skewMs += 20_000;
  k.shoe(columns);
  await advance(roundId);
  return { roundId, tableId };
}
/** The next action of a seat, with the turn that the server knows. */
const act = async (roundId: string, playerId: string, action: string, over: Partial<ActInput> = {}, s: RgsService = k.service): Promise<OwnHand> => {
  const seat = over.seat ?? 0;
  const turn = Number((await k.query('select count(*) as n from round_actions where round_id = $1 and seat = $2', [roundId, seat]))[0].n);
  return s.act({ roundId, playerId, seat, turn, action, actionId: k.id('a'), ...over });
};
const reserved = (p: string) => k.wallet.balance(`player:${p}:reserved`);
const cash = (p: string) => k.wallet.balance(`player:${p}:cash`);
const actionsOf = async (roundId: string) => (await k.query('select seat, action, automatic from round_actions where round_id = $1 order by seq', [roundId])).map((a) => `${a.seat} ${a.action}${a.automatic ? ' auto' : ''}`);
const reasonOf = (p: Promise<unknown>) => p.then(() => 'done', (e) => (e instanceof PlatformError ? e.detail.reason ?? e.detail.rule ?? e.code : String(e)));

describe('a hand at a live table', () => {
  it('goes from the bet to the payment, and tells everybody only what may be seen', async () => {
    const [a, b] = [k.player(1_000n), k.player(1_000n)];
    const { roundId } = await dealt(['T 9', '', '5 6 9', '9 T 2'], [a, null, b]);
    const v = await k.service.rounds.get(roundId);
    expect(v).toMatchObject({ state: 'PLAYING', results: null, draws: [], play: { taken: [0, 2], shoe: { finished: false } } });
    expect(v.play!.hand).toMatchObject({ version: 0, phase: 'playing', dealer: { hidden: 1, total: 9 }, seats: [{ seat: 0, turn: 0, decideBy: expect.any(String) }, { seat: 2, hands: [{ total: 11 }] }] });
    expect(v.play!.hand!.dealer.cards).toHaveLength(1);
    expect(Date.parse(v.play!.hand!.seats[0]!.decideBy!) - Date.parse(v.serverTime)).toBeGreaterThan(14_000);
    const mine = await k.service.ownHand(roundId, b);
    expect(mine.seats).toMatchObject([{ seat: 2, currency: 'USD', stakes: [{ betType: 'main', amount: 100n, state: 'ACCEPTED' }], legal: [{ action: 'stand' }, { action: 'hit' }, { action: 'double', stake: 100n }] }]);

    const doubled = await act(roundId, b, 'double', { seat: 2 });
    expect(doubled.seats[0]).toMatchObject({ legal: [], stakes: [{ betType: 'main' }, { betType: 'double', amount: 100n, state: 'ACCEPTED' }] });
    expect(cash(b)).toBe(800n);
    expect((await k.service.rounds.get(roundId)).state).toBe('PLAYING');
    const end = await act(roundId, a, 'stand');
    // 19 and a doubled 20 against 19: a push, and twice the double stake.
    expect(end.round).toMatchObject({ state: 'SETTLED', results: { dealer: { total: 19 }, seats: [{ hands: [{ result: 'push' }] }, { hands: [{ result: 'win', doubled: true }] }], shoe: { start: 0, end: 12 } } });
    expect([cash(a), cash(b)]).toEqual([1_000n, 1_200n]);
    expect([reserved(a), reserved(b)]).toEqual([0n, 0n]);
    expect(await k.events(roundId)).toEqual(['opened', 'bet_accepted', 'bet_accepted', 'locked', 'dealing', 'draw_requested', 'drawn', 'dealt', 'bet_accepted', 'played', 'resolved', 'shoe_finished', 'settling', 'bet_settled', 'bet_settled', 'bet_settled', 'settled']);

    const out = await k.outbox(roundId);
    expect(out.map((e) => e.topic).filter((t) => t !== 'rgs.bet.placed')).toEqual(['rgs.round.opened', 'rgs.round.locked', 'rgs.hand.dealt', 'rgs.hand.action', 'rgs.hand.action', 'rgs.round.resolved', 'rgs.bet.settled', 'rgs.bet.settled', 'rgs.bet.settled', 'rgs.round.settled']);
    expect(out.at(-1)!.payload.totals).toEqual([{ currency: 'USD', bets: 3, wagered: '300', paid: '500' }]);
    expect(out.filter((e) => e.topic === 'rgs.hand.action').map((e) => [e.payload.seat, e.payload.action, e.payload.automatic, e.payload.playerId, e.payload.view.version])).toEqual([[2, 'double', false, null, 1], [0, 'stand', false, null, 2]]);
    // The shoe has served its round: now everybody can check it.
    const after = await k.service.rounds.get(roundId);
    expect(after.play!.shoe).toMatchObject({ finished: true, commitment: v.play!.shoe.commitment });
    expect(shoeCommitment(after.draws[0]!.value as number[], after.draws[1]!.value as string)).toBe(v.play!.hand!.commitment);
  });

  it('that nobody has to play ends at once', async () => {
    const [a, b] = [k.player(1_000n), k.player(1_000n)];
    const { roundId } = await dealt(['A K', 'T 5', '', 'T A'], [a, b]);
    expect(await k.service.rounds.get(roundId)).toMatchObject({ state: 'SETTLED', results: { dealer: { blackjack: true } }, play: { hand: { version: 0, phase: 'done' } } });
    expect([cash(a), cash(b)]).toEqual([1_000n, 900n]);
    expect(await k.events(roundId)).toContain('played');
    const blackjack = k.player(1_000n);
    await dealt(['A K', '', '', '7 T'], [blackjack]);
    expect(cash(blackjack)).toBe(1_150n);
  });
  it('without bets is not dealt, and costs the RNG service nothing', async () => {
    const { roundId, tableId } = await k.handRound(key);
    await expect(place(roundId, 0, k.player(1n))).rejects.toThrow();
    k.skewMs += 20_000;
    expect(await advance(roundId)).toBe('VOIDED');
    expect(await k.service.rounds.get(roundId)).toMatchObject({ voidReason: 'no_bets', finishedAt: expect.any(String) });
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toEqual([]);
    expect(await k.nextRound(tableId)).not.toBe(roundId);
  });
  it('splits, and pays each hand on its own', async () => {
    const p = k.player(1_000n);
    const { roundId } = await dealt(['8 8 T 3 T', '', '', '9 8'], [p]);
    const s = await act(roundId, p, 'split');
    expect(s.round.play!.hand!.seats[0]).toMatchObject({ turn: 1, active: 0, hands: [{ total: 18 }, { total: 11 }] });
    await act(roundId, p, 'stand');
    const end = await act(roundId, p, 'double');
    expect(end.round.results).toMatchObject({ seats: [{ hands: [{ result: 'win' }, { result: 'win', doubled: true }] }] });
    expect(end.seats[0]!.stakes.map((x) => [x.betType, x.amount, x.payout])).toEqual([['main', 100n, 200n], ['split', 100n, 200n], ['double', 100n, 200n]]);
    expect(cash(p)).toBe(1_300n);
    expect(k.wallet.movements.filter((m) => m.includes(`${end.seats[0]!.stakes[0]!.betId}:`)).sort()).toEqual([1, 2].flatMap((n) => [`close:${end.seats[0]!.stakes[0]!.betId}:${n}`, `reserve:${end.seats[0]!.stakes[0]!.betId}:${n}`]).sort());
  });
  it('asks all for insurance, then plays', async () => {
    const [a, b] = [k.player(1_000n), k.player(1_000n)];
    const { roundId } = await dealt(['T 9', 'T 8', '', 'A K'], [a, b]);
    expect((await k.service.ownHand(roundId, a)).seats[0]!.legal).toEqual([{ action: 'no_insurance', hand: 0, stake: null }, { action: 'insurance', hand: 0, stake: 50n }]);
    expect((await act(roundId, a, 'insurance')).round.play!.hand).toMatchObject({ phase: 'insurance', dealer: { hidden: 1, blackjack: false }, seats: [{ insured: true, decideBy: null }, { insured: null }] });
    expect((await act(roundId, b, 'no_insurance', { seat: 1 })).round).toMatchObject({ state: 'SETTLED', results: { dealer: { blackjack: true } } });
    expect([cash(a), cash(b)]).toEqual([1_000n, 900n]);
  });
});

describe('the shoe of a table with a cut card', () => {
  it('goes on until the cut card, is committed to before the bets, and is told when it is finished', async () => {
    const p = k.player(10_000n);
    const { roundId: first, tableId } = await dealt(['T 9 T 8 T 7', 'T 7 9 T'], [p], cut);
    const order = (await k.query('select value from round_draws where round_id = $1 order by idx', [first])).map((r) => r.value);
    await act(first, p, 'stand');
    const v1 = await k.service.rounds.get(first);
    expect(v1).toMatchObject({ state: 'SETTLED', draws: [], play: { shoe: { roundId: first, finished: false, commitment: shoeCommitment(order[0], order[1]) } } });
    expect(JSON.stringify(v1)).not.toContain(order[1]);

    k.skewMs += 20_000;
    const second = await k.nextRound(tableId);
    const open = await k.service.rounds.get(second);
    expect(open).toMatchObject({ drawPlan: [], play: { shoe: { roundId: first, start: 4, commitment: v1.play!.shoe.commitment, finished: false } } });
    await place(second, 0, p);
    // Its cards exist: nobody can call it off.
    await expect(k.service.rounds.void({ roundId: second, actor: 'ops', reason: 'x' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    k.skewMs += 20_000;
    k.rng.faults.down.add('draw'); // nothing is drawn
    expect(await advance(second)).toBe('PLAYING');
    expect((await k.service.rounds.get(second)).play!.hand).toMatchObject({ dealer: { total: 9 }, seats: [{ hands: [{ total: 18 }] }] });
    await act(second, p, 'stand');
    expect(await k.service.rounds.get(second)).toMatchObject({ results: { dealer: { total: 19 }, shoe: { start: 4, end: 8 } }, draws: [] });
    expect(await k.events(second)).not.toContain('drawn');

    // A round without bets uses no cards.
    k.skewMs += 20_000;
    const nobody = await k.nextRound(tableId);
    k.skewMs += 20_000;
    expect(await advance(nobody)).toBe('VOIDED');
    const third = await k.nextRound(tableId);
    expect((await k.service.rounds.get(third)).play!.shoe).toMatchObject({ roundId: first, start: 8 });
    await place(third, 0, p);
    k.skewMs += 20_000;
    await advance(third);
    await act(third, p, 'stand');
    // It has ended behind the cut card: the order is public, for every round that used it.
    for (const r of [first, second, third]) expect((await k.service.rounds.get(r)).draws.map((d) => d.value), r).toEqual(order);
    expect((await k.events(first)).filter((e) => e === 'shoe_finished')).toHaveLength(1);
    k.rng.faults.down.clear();
    k.skewMs += 20_000;
    const fresh = await k.nextRound(tableId);
    expect((await k.service.rounds.get(fresh)).play!.shoe).toMatchObject({ roundId: fresh, start: 0, commitment: null });
  });
  it('is not dealt from when its order is no longer the one that was committed to', async () => {
    const p = k.player();
    const { roundId: first, tableId } = await dealt(['T 9', 'T 7'], [p], cut);
    await act(first, p, 'stand');
    k.skewMs += 20_000;
    const second = await k.nextRound(tableId);
    await place(second, 0, p);
    // Two cards that nobody has seen change places. It is a shoe like any other, but not this one.
    const swap = async () => {
      await k.query('alter table round_draws disable trigger user');
      try { await k.query(`update round_draws set value = jsonb_set(jsonb_set(value, '{8}', value->50), '{50}', value->8) where round_id = $1 and idx = 0`, [first]); } finally { await k.query('alter table round_draws enable trigger user'); }
    };
    await swap();
    k.skewMs += 20_000;
    expect(await advance(second)).toBe('DEALING');
    expect(k.failures).toMatchObject([{ operation: 'deal', roundId: second, retryable: false, causeMessage: 'the shoe is not the one that was committed to' }]);
    expect(await k.events(second)).not.toContain('dealt');
    expect((await k.service.rounds.get(second)).play!.hand).toBeNull();
    await swap();
    k.skewMs += 60_000;
    expect(await advance(second), 'put right, it goes on').toBe('PLAYING');
  });
  it('is dropped when the rules change, and then told', async () => {
    const p = k.player();
    const { roundId, tableId } = await dealt(['T 9', 'T 7'], [p], cut);
    await act(roundId, p, 'stand');
    await k.service.configs.create({ configKey: cut, version: 2, gameId: 'blackjack', gameVersion: '1.0.0', createdBy: 't', config: blackjackConfig({ seats: 1, maxSeatsPerPlayer: 1, shuffle: 'cut-card', cutCard: 40 }) });
    k.skewMs += 20_000;
    const next = await k.nextRound(tableId);
    expect((await k.service.rounds.get(next)).play!.shoe).toMatchObject({ roundId: next, commitment: null });
    expect((await k.service.rounds.get(roundId)).draws).toHaveLength(2);
  });
  it('of a table that closes for good is told by the steps of the runbook, and only by them', async () => {
    const p = k.player();
    const { roundId, tableId } = await dealt(['T 9', 'T 7'], [p], cut);
    await act(roundId, p, 'stand');
    const { tables, rounds, verifier } = k.service;
    const untold = () => k.query(`select s.round_id as shoe from tables t join rounds s using (table_id) where t.status = 'closed' and s.shoe_round_id = s.round_id and s.shoe_commitment is not null and s.shoe_finished_at is null and t.table_id = $1`, [tableId]);
    await tables.update({ tableId, actor: 't', status: 'closed' });
    k.skewMs += 20_000;
    await rounds.openDue();
    expect((await rounds.get(roundId)).draws, 'the table could go on with it').toEqual([]);
    expect(await untold()).toEqual([{ shoe: roundId }]);
    await tables.update({ tableId, actor: 't', status: 'open', configKey: await k.blackjack({ seats: 1, maxSeatsPerPlayer: 1 }) });
    const last = await k.nextRound(tableId);
    await tables.update({ tableId, actor: 't', status: 'closed' });
    expect((await rounds.get(roundId)).draws).toHaveLength(2);
    expect(await verifier.bundle(roundId)).toMatchObject({ shoeWithheld: false, verification: { ok: true } });
    k.skewMs += 20_000;
    expect(await advance(last)).toBe('VOIDED');
    expect(await untold()).toEqual([]);
  });
  it('the next round can open while the round that drew the shoe is being worked on: neither waits for the other in a circle', async () => {
    const p = k.player();
    const { roundId, tableId } = await dealt(['T 9', 'T 7'], [p], await k.blackjack({ seats: 1, maxSeatsPerPlayer: 1, shuffle: 'cut-card', cutCard: 9 }));
    await act(roundId, p, 'stand');
    k.skewMs += 20_000;
    const touch = 'update rounds set attempts = attempts where round_id = $1';
    let opening!: Promise<string>;
    // A worker changes a row of the shoe's round twice in one transaction. For the second change the database looks at the table again.
    await withTx(k.db.pool, async (c) => {
      await c.query('select 1 from rounds where round_id = $1 for update', [roundId]);
      await c.query(touch, [roundId]);
      opening = k.nextRound(tableId);
      await until(async () => (await k.query(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).length > 0, 'the next round to wait for the shoe');
      await c.query(touch, [roundId]);
    });
    expect((await k.service.rounds.get(await opening)).play!.shoe).toMatchObject({ roundId, start: 4 });
    expect(k.failures).toEqual([]);
  });
  it('waits after a result before the next round opens', async () => {
    const p = k.player();
    const { roundId, tableId } = await k.handRound(key, { resultPauseMs: 7_000 });
    await place(roundId, 0, p);
    k.skewMs += 20_000; k.shoe(['T 9', '', '', 'T 7']);
    await advance(roundId);
    k.skewMs += 10_000;
    await act(roundId, p, 'stand');
    k.skewMs += 6_000;
    await expect(k.nextRound(tableId)).rejects.toThrow('SETTLED');
    k.skewMs += 1_500;
    await k.nextRound(tableId);
  });
});

describe('an action', () => {
  it('is done once, however often it is sent', async () => {
    const p = k.player(1_000n);
    const { roundId } = await dealt(['5 4 2 T', '', '', '7 T'], [p]);
    const hit = { roundId, playerId: p, seat: 0, turn: 0, action: 'hit', actionId: 'one' };
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? k.engine() : k.service).act(hit)));
    for (const r of results) expect(r.round.play!.hand!.seats[0]).toMatchObject({ turn: 1, hands: [{ cards: { length: 3 } }] });
    await expect(k.service.act({ ...hit, action: 'stand' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(k.service.act({ ...hit, turn: 1 })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await k.service.act({ ...hit, turn: 1, actionId: 'two' });
    expect((await k.service.act(hit)).round.state, 'also after the end').toBe('SETTLED');
    expect(await actionsOf(roundId)).toEqual(['0 hit', '0 hit']);
  });
  it('with a stake too', async () => {
    const p = k.player(1_000n);
    const { roundId } = await dealt(['5 6 9', '', '', '7 T'], [p]);
    const double = { roundId, playerId: p, seat: 0, turn: 0, action: 'double', actionId: 'd' };
    await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? k.engine() : k.service).act(double)));
    expect(k.wallet.movements.filter((m) => m.startsWith('reserve:') && m.endsWith(':1')).length).toBeGreaterThan(0);
    expect(cash(p)).toBe(1_200n);
    expect(await actionsOf(roundId)).toEqual(['0 double']);
    await expect(k.service.act({ ...double, action: 'hit' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });
  it('is refused for a hand that has changed, that is over, or is not one\'s own', async () => {
    const [p, other] = [k.player(), k.player()];
    const { roundId } = await dealt(['5 4 2 T', 'T T', '', '7 T'], [p, other]);
    expect(await reasonOf(act(roundId, p, 'hit', { turn: 1 }))).toBe('stale_turn');
    expect(await reasonOf(act(roundId, p, 'split'))).toBe('illegal_action');
    for (const wrong of [{ playerId: other }, { seat: 1 }, { seat: 2 }, { roundId: 'nope' }]) expect(await reasonOf(act(roundId, p, 'hit', wrong)), JSON.stringify(wrong)).toBe(ErrorCode.NOT_FOUND);
    await act(roundId, other, 'stand', { seat: 1 });
    expect(await reasonOf(act(roundId, other, 'hit', { seat: 1 }))).toBe('nothing_to_decide');
    await expect(k.service.ownHand(roundId, k.player())).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    for (const bad of [{ action: 'Hit' }, { turn: -1 }, { actionId: '' }, { actionId: '#1' }, { seat: 0.5 }, { surprise: 1 } as object]) await expect(k.service.act({ roundId, playerId: p, seat: 0, turn: 0, action: 'hit', actionId: 'x', ...bad }), JSON.stringify(bad)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await act(roundId, p, 'stand');
    expect(await reasonOf(act(roundId, p, 'hit'))).toBe('hand_over');
    const early = await k.handRound(key);
    await place(early.roundId, 0, p);
    expect(await reasonOf(act(early.roundId, p, 'hit'))).toBe('hand_over');
  });
  it('and its order between seats changes nothing', async () => {
    const outcomes: string[] = [];
    for (const first of [0, 1]) {
      const [a, b] = [k.player(), k.player()];
      const { roundId } = await dealt(['5 6 4 T', '3 4 9', '', '6 9 3'], [a, b]);
      const moves = [() => act(roundId, a, 'hit'), () => act(roundId, b, 'hit', { seat: 1 })];
      await moves[first]!(); await moves[1 - first]!();
      await act(roundId, first ? a : b, 'stand', { seat: first ? 0 : 1 }); await act(roundId, first ? b : a, 'stand', { seat: first ? 1 : 0 });
      outcomes.push(JSON.stringify((await k.service.rounds.get(roundId)).results));
    }
    expect(outcomes[0]).toBe(outcomes[1]);
  });
});

describe('a further stake', () => {
  const round = async (p: string) => (await dealt(['5 6 9 T', '', '', '7 T'], [p])).roundId;
  it('that is refused leaves the hand as it was, and something else can be done', async () => {
    const p = k.player(150n);
    const roundId = await round(p);
    const refused = { actionId: 'poor' };
    await expect(act(roundId, p, 'double', refused)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    k.wallet.fund(p, 1_000n);
    await expect(act(roundId, p, 'double', refused), 'the answer to this action is final').rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect((await k.service.ownHand(roundId, p))).toMatchObject({ round: { play: { hand: { version: 0 } } }, seats: [{ stakes: [{ betType: 'main' }], legal: { length: 3 } }] });
    expect(await k.liability(roundId)).toBe(1_200n);
    await act(roundId, p, 'double');
    expect(cash(p)).toBe(1_350n);
  });
  it('is asked of the rules like a bet: an exclusion between deal and double stops it', async () => {
    const p = k.player(1_000n);
    const roundId = await round(p);
    k.wallet.rules = (b) => (b.playerId === p ? new PlatformError(ErrorCode.RULE_VIOLATION, 'excluded', { rule: 'self_exclusion' }) : null);
    await expect(act(roundId, p, 'double')).rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'self_exclusion' } });
    expect(k.wallet.requests.at(-1)).toMatchObject({ game: 'blackjack', amount: 100n, roundId });
    await act(roundId, p, 'stand');
    expect(await actionsOf(roundId)).toEqual(['0 stand']);
    expect(cash(p)).toBe(900n);
  });
  it('whose answer was lost can be repeated', async () => {
    const p = k.player(1_000n);
    const roundId = await round(p);
    k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(act(roundId, p, 'double', { actionId: 'x' })).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE });
    expect(cash(p)).toBe(800n);
    expect((await act(roundId, p, 'double', { actionId: 'x' })).round.state).toBe('SETTLED');
    expect(cash(p)).toBe(1_200n);
  });
  it('whose answer was lost asks the rules again when it is repeated', async () => {
    const p = k.player(1_000n);
    const roundId = await round(p);
    k.wallet.faults.failNext('reserve', 'before', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(act(roundId, p, 'double', { actionId: 'x' })).rejects.toThrow();
    k.wallet.rules = () => new PlatformError(ErrorCode.RULE_VIOLATION, 'excluded', { rule: 'self_exclusion' });
    await expect(act(roundId, p, 'double', { actionId: 'x' })).rejects.toMatchObject({ detail: { rule: 'self_exclusion' } });
    await act(roundId, p, 'hit');
    expect((await k.query(`select state from bets where round_id = $1 and parent_bet_id is not null`, [roundId]))[0].state).toBe('CANCELLING');
  });
  it('is not taken while the rules service gives no verdict, and can be asked for again', async () => {
    const p = k.player(1_000n);
    const roundId = await round(p);
    k.wallet.rules = () => down(ErrorCode.RULES_UNAVAILABLE);
    await expect(act(roundId, p, 'double', { actionId: 'x' })).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    expect([cash(p), reserved(p)]).toEqual([900n, 100n]);
    expect(await actionsOf(roundId)).toEqual([]);
    k.wallet.rules = () => null;
    expect((await act(roundId, p, 'double', { actionId: 'x' })).round.state).toBe('SETTLED');
    expect(cash(p)).toBe(1_200n);
  });
  it('without an answer is given up for another action, and returned', async () => {
    const p = k.player(1_000n);
    const roundId = await round(p);
    k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(act(roundId, p, 'double', { actionId: 'x' })).rejects.toThrow();
    expect(cash(p)).toBe(800n);
    const end = await act(roundId, p, 'hit'); // 20
    expect(end.round.play!.hand!.seats[0]!.hands[0]).toMatchObject({ total: 20, doubled: false });
    expect(await reasonOf(act(roundId, p, 'double', { actionId: 'x', turn: 0 }))).toBe('superseded');
    await act(roundId, p, 'stand');
    expect(await advance(roundId)).toBe('SETTLED');
    expect(cash(p)).toBe(1_100n);
    expect(reserved(p)).toBe(0n);
  });
  it('that comes back when something else was chosen is there again for the next decision', async () => {
    const p = k.player(250n);
    const { roundId } = await dealt(['8 8 3 T 9', '', '', '7 T'], [p]);
    let go!: () => void;
    const hang = new Promise<void>((ok) => { go = ok; });
    let asked!: () => void;
    const asking = new Promise<void>((ok) => { asked = ok; });
    k.wallet.faults.on = (op, at) => { if (op === 'reserve' && at === 'after') { asked(); return hang; } return undefined; };
    const first = reasonOf(act(roundId, p, 'double'));
    await asking;
    k.wallet.faults.on = undefined;
    const second = reasonOf(act(roundId, p, 'split')); // the 150 are reserved for the double
    expect(await second).toBe(ErrorCode.INSUFFICIENT_FUNDS);
    go();
    expect(await first).toBe('superseded');
    expect([cash(p), reserved(p)]).toEqual([150n, 100n]);
    expect((await k.service.verifier.verifyRound(roundId))).toMatchObject({ ok: true, state: 'PLAYING' });
    await act(roundId, p, 'split');
    k.skewMs += 60_000;
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.service.verifier.verifyRound(roundId)).ok).toBe(true);
  });
  it('that comes back after the hand has gone on is returned at once', async () => {
    const p = k.player(1_000n);
    const roundId = await round(p);
    let go!: () => void;
    const hang = new Promise<void>((ok) => { go = ok; });
    let asked!: () => void;
    const asking = new Promise<void>((ok) => { asked = ok; });
    k.wallet.faults.on = (op, at) => { if (op === 'reserve' && at === 'before') { asked(); return hang; } return undefined; };
    const slow = reasonOf(act(roundId, p, 'double'));
    await asking;
    k.wallet.faults.on = undefined;
    await act(roundId, p, 'stand');
    k.skewMs += 120_000; // the engine no longer believes that the request is on its way
    expect(await advance(roundId)).toBe('SETTLED');
    go();
    expect(await slow).toBe('superseded');
    expect(cash(p)).toBe(900n);
    expect(reserved(p)).toBe(0n);
  });
  it('is asked for at most 20 times', async () => {
    const p = k.player(100n);
    const roundId = await round(p);
    for (let i = 0; i < 20; i++) await expect(act(roundId, p, 'double')).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await expect(act(roundId, p, 'double')).rejects.toMatchObject({ detail: { rule: 'too_many_attempts' } });
    await act(roundId, p, 'stand');
  });
});

describe('time', () => {
  it('is over at the very millisecond of the deadline, not after it', async () => {
    const p = k.player();
    const { roundId } = await dealt(['5 4 2', '', '', '7 T'], [p]);
    const deadline = Date.parse((await k.service.rounds.get(roundId)).play!.hand!.seats[0]!.decideBy!);
    const at = (ms: number) => k.engine({ now: () => new Date(ms) });
    expect(await reasonOf(act(roundId, p, 'hit', {}, at(deadline)))).toBe('decision_time_over');
    expect(await actionsOf(roundId)).toEqual([]);
    await act(roundId, p, 'hit', {}, at(deadline - 1));
    expect(await actionsOf(roundId)).toEqual(['0 hit']);
  });
  it('that is over stands, for each seat on its own clock', async () => {
    const [a, b] = [k.player(), k.player()];
    const { roundId } = await dealt(['5 4 2', '5 4 2', '', '7 T'], [a, b]);
    k.skewMs += 10_000;
    await act(roundId, a, 'hit'); // has 15 s again
    expect(await k.service.hands.tick(roundId)).toBe(false);
    k.skewMs += 5_100;
    expect(await reasonOf(act(roundId, b, 'hit', { seat: 1 })), 'too late, although no worker has been there yet').toBe('decision_time_over');
    expect(await advance(roundId)).toBe('PLAYING');
    expect(await actionsOf(roundId)).toEqual(['0 hit', '1 stand auto']);
    const due = (await k.round(roundId)).due_at as Date;
    expect(due.toISOString()).toBe((await k.service.rounds.get(roundId)).play!.hand!.seats[0]!.decideBy);
    k.skewMs += 9_000;
    await act(roundId, a, 'hit');
    k.skewMs += 15_100;
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await actionsOf(roundId)).at(-1)).toBe('0 stand auto');
  });
  it('declines insurance, and stands on all hands of somebody who has gone', async () => {
    const [a, b] = [k.player(), k.player()];
    const { roundId } = await dealt(['8 8 3 3', '9 8', '', 'A 8'], [a, b]);
    await act(roundId, a, 'no_insurance');
    k.skewMs += 15_100;
    expect(await advance(roundId)).toBe('PLAYING');
    expect(await actionsOf(roundId)).toEqual(['0 no_insurance', '1 no_insurance auto']);
    await act(roundId, b, 'stand', { seat: 1 }); // a new question: whoever is back may answer it
    await act(roundId, a, 'split');
    k.skewMs += 15_100;
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await actionsOf(roundId)).slice(3)).toEqual(['0 split', '0 stand auto', '0 stand auto']);
    const [first, second] = await k.query(`select at from round_actions where round_id = $1 and automatic and seat = 0`, [roundId]);
    expect(first.at).toEqual(second.at);
  });
  it('waits a little for a stake that was asked for in time, but not for ever', async () => {
    for (const [late, expected] of [[4_000, 'done'], [5_500, 'decision_time_over']] as const) {
      const p = k.player(1_000n);
      const { roundId } = await dealt(['5 6 9', '', '', '7 T'], [p]);
      k.skewMs += 14_000;
      k.wallet.faults.on = (op, at) => { if (op === 'reserve' && at === 'before') k.skewMs += late; };
      expect(await reasonOf(act(roundId, p, 'double')), `${late}`).toBe(expected);
      k.wallet.faults.on = undefined;
      await advance(roundId);
      expect(await actionsOf(roundId)).toEqual([expected === 'done' ? '0 double' : '0 stand auto']);
      expect(reserved(p)).toBe(0n);
      expect(cash(p)).toBe(expected === 'done' ? 1_200n : 900n);
    }
  });
  it('while the wallet is away the hand still ends, and the stake comes back later', async () => {
    const p = k.player(1_000n);
    const { roundId } = await dealt(['5 6 9', '', '', '7 T'], [p]);
    k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(act(roundId, p, 'double')).rejects.toThrow();
    for (const op of ['reserve', 'settle', 'refund']) k.wallet.faults.down.add(op);
    k.skewMs += 20_100;
    expect(await k.service.advancer.runDue(20, undefined, 'play')).toBeGreaterThan(0);
    expect((await k.round(roundId)).state).toBe('RESOLVED');
    expect(await advance(roundId)).toBe('SETTLING');
    k.wallet.faults.down.clear();
    k.skewMs += 60_000;
    expect(await advance(roundId)).toBe('SETTLED');
    expect([cash(p), reserved(p)]).toEqual([900n, 0n]);
  });
});

describe('a round for one player', () => {
  it('is provably fair: commitment, seed, cards, decisions, and then the seed of the server', async () => {
    const p = k.player(1_000n);
    const open = await k.service.openInstant({ playerId: p, roundKey: 'one', tableId: 'solo-bj' });
    expect(open).toMatchObject({ commitment: expect.any(String), play: { shoe: { commitment: null } } });
    await place(open.roundId, 0, p, { amount: 100n });
    let v = await k.service.play({ roundId: open.roundId, playerId: p, clientSeed: 'mine' });
    if (v.state === 'PLAYING') expect(v.serverSeed).toBeNull();
    while (v.state === 'PLAYING') v = (await act(open.roundId, p, (await k.service.ownHand(open.roundId, p)).seats[0]!.legal.find((a) => a.stake === null)!.action)).round;
    expect(v).toMatchObject({ state: 'SETTLED', commitment: open.commitment });
    const after = await k.service.rounds.get(open.roundId);
    expect(sha256Hex(Buffer.from(after.serverSeed!, 'hex'))).toBe(open.commitment);
    expect(after.draws).toHaveLength(2);
    expect((await k.outbox(open.roundId)).filter((e) => e.topic.startsWith('rgs.hand')).every((e) => e.payload.playerId === p && e.partition_key === open.roundId)).toBe(true);
  });
  it('is not played for a stranger, and cannot be called off once the cards are out', async () => {
    const p = k.player(1_000n);
    const { roundId } = await k.service.openInstant({ playerId: p, roundKey: 'two', tableId: 'solo-bj' });
    await place(roundId, 0, p);
    await k.service.play({ roundId, playerId: p, clientSeed: 'mine' });
    await expect(k.service.ownHand(roundId, k.player())).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(k.service.rounds.void({ roundId, actor: 'ops', reason: 'x' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    // Any cards: after the question of insurance, the time begins anew.
    while ((await k.round(roundId)).state === 'PLAYING') { k.skewMs += 15_100; await advance(roundId); }
    expect((await k.round(roundId)).state).toBe('SETTLED');
  });
});

describe('dealing', () => {
  it('waits for the RNG service, and gives the stakes back if that does not answer', async () => {
    const p = k.player(1_000n);
    const { roundId } = await k.handRound(key);
    await place(roundId, 0, p);
    k.skewMs += 20_000;
    k.rng.faults.down.add('draw');
    expect(await advance(roundId)).toBe('DEALING');
    expect((await k.service.rounds.get(roundId)).play!.hand).toBeNull();
    k.skewMs += 61_000;
    expect(await advance(roundId)).toBe('VOIDED');
    expect((await k.service.rounds.get(roundId)).voidReason).toBe('draw_timeout');
    expect(cash(p)).toBe(1_000n);
  });
  it('voids a round whose shoe somebody had drawn before', async () => {
    const p = k.player(1_000n);
    const { roundId } = await k.handRound(key);
    await place(roundId, 0, p);
    k.rng.gates.delete(roundId);
    await k.rng.draw({ roundId, drawSeq: 0, spec: { kind: 'shuffle', purpose: 'shoe', n: 104 } });
    k.skewMs += 20_000;
    expect(await advance(roundId)).toBe('VOIDED');
    expect((await k.service.rounds.get(roundId)).voidReason).toBe('predrawn');
    expect(k.failures.map((f) => f.operation)).toContain('predrawn');
  });
  it('by many workers at once happens once', async () => {
    const p = k.player();
    const { roundId } = await k.handRound(key);
    await place(roundId, 0, p);
    k.skewMs += 20_000; k.shoe(['5 4 2', '', '', '7 T']);
    await Promise.all(Array.from({ length: 8 }, () => advance(roundId, k.engine())));
    k.skewMs += 15_100;
    await Promise.all(Array.from({ length: 8 }, () => advance(roundId, k.engine())));
    expect((await k.round(roundId)).state).toBe('SETTLED');
    const events = await k.events(roundId);
    for (const once of ['dealing', 'drawn', 'dealt', 'played', 'resolved', 'shoe_finished', 'settled']) expect(events.filter((e) => e === once), once).toHaveLength(1);
    expect(await actionsOf(roundId)).toEqual(['0 stand auto']);
  });
});

describe('what leaves the engine', () => {
  /** Every answer and every event of a round, at every step, for the dealer's two cards given. */
  async function everything(second: string): Promise<string[]> {
    const [a, b] = [k.player(1_000n), k.player(1_000n)];
    const { roundId, tableId } = await k.handRound(key);
    await place(roundId, 0, a); await place(roundId, 1, b);
    k.skewMs += 20_000;
    k.shoe(['5S 4S 2S 3S', '8S 8H TS 9S 5H', '', `7S ${second} 4C`]);
    await advance(roundId);
    const said: string[] = [];
    const clean = (o: unknown) => JSON.stringify(o, (key, x) => (typeof x === 'bigint' ? String(x) : /^(roundId|tableId|betId|betKey|commitment|.*(At|By|Time|MsLeft)|sequence)$/.test(key) ? undefined : x));
    const listen = async () => {
      said.push(clean(await k.service.rounds.get(roundId)), clean(await k.service.rounds.current(tableId)), clean(await k.service.ownHand(roundId, a)), clean(await k.service.ownHand(roundId, b)), clean((await k.service.bets.history({ playerId: a })).items));
      for (const e of await k.outbox(roundId)) said.push(clean({ ...e.payload, playerId: undefined }));
    };
    await listen();
    await act(roundId, a, 'hit'); await listen();
    await act(roundId, b, 'split', { seat: 1 }); await listen();
    await act(roundId, a, 'hit'); await listen();
    await expect(act(roundId, b, 'surrender', { seat: 1 })).rejects.toSatisfy((e: PlatformError) => { said.push(clean({ m: e.message, d: e.detail })); return true; });
    expect((await k.round(roundId)).state).toBe('PLAYING');
    said.push(...k.failures.map((f) => JSON.stringify(f)));
    return said;
  }
  it('says the same, whatever lies face down', async () => {
    const [one, other] = [await everything('KD'), await everything('5D')];
    expect(one.length).toBeGreaterThan(40);
    expect(other).toEqual(one);
    for (const text of one) expect(text).not.toMatch(/KD|"4C"|"5H"|stateHash|state_hash|actionsHash|"salt"/);
  });
  it('has a commitment that nobody can try out', async () => {
    const p = k.player();
    const { roundId } = await dealt(['5S 4S 2S 3S', '', '', '7S KD'], [p]);
    const view = (await k.service.rounds.get(roundId)).play!.hand as HandView;
    expect(HandViewSchema.safeParse(view).success).toBe(true);
    const [order, salt] = (await k.query('select value from round_draws where round_id = $1 order by idx', [roundId])).map((r) => r.value);
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(view.commitment).toBe(shoeCommitment(order, salt));
    expect(view.commitment).not.toBe(shoeCommitment(order, ''));
  });
});
