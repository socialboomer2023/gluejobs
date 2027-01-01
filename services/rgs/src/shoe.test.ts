import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@gp/contracts';
import { verifyFairDraw } from '@gp/fair';
import { cardOf, shoeCommitment } from '@gp/game-baccarat';
import { Kit, baccaratConfig, down } from '../test/kit';
import { isOpen, type PlaceBet } from './index';

let k: Kit;
let key: string;
let solo: string;
const table = { bettingWindowMs: 20_000, cadenceMs: 25_000, drawDeadlineMs: 60_000, mode: 'live' as const, actor: 't' };
const one = { bettingWindowMs: 600_000, drawDeadlineMs: 60_000, mode: 'instant' as const, actor: 't' };
beforeAll(async () => {
  k = await Kit.create('rgs_shoe');
  key = await k.baccarat();
  solo = await k.baccarat({ cutCard: null });
  await k.service.tables.create({ ...one, tableId: 'bac-solo', configKey: solo });
});
afterAll(async () => { await k?.stop(); });
afterEach(async () => { await k.query(`update tables set status = 'closed' where mode = 'live'`); k.skewMs = 0; k.rng.next = []; k.failures.length = 0; for (const f of [k.rng.faults, k.wallet.faults]) { f.down.clear(); f.on = undefined; } });

const place = (roundId: string, type: string, playerId = k.player(), over: Partial<PlaceBet> = {}) => k.service.bets.place({ roundId, playerId, betKey: k.id('key'), currency: 'USD', amount: 100n, selection: { type }, ...over });
const view = (roundId: string) => k.service.rounds.get(roundId);
const next = async (tableId: string) => { k.skewMs += 25_000; return k.nextRound(tableId); };
/** A table with a shoe whose cards are known, after the shuffle. */
async function ready(cards: string, configKey = key) {
  const { tableId, shoeId } = await k.shoeTable(configKey);
  const order = k.cards(cards);
  expect(await k.service.advancer.advance(shoeId)).toBe('SETTLED');
  return { tableId, shoeId, order, commitment: shoeCommitment(order, '5a'.repeat(32)) };
}

describe('tables', () => {
  it('a live one needs a shoe for several rounds, one for a single player a shoe for each', async () => {
    const { tables } = k.service;
    await expect(tables.create({ ...table, tableId: 'x', configKey: solo })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'wrong_kind_of_shoe' } });
    await expect(tables.create({ ...one, tableId: 'x', configKey: key })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'wrong_kind_of_shoe' } });
    await expect(tables.create({ ...table, tableId: 'x', configKey: key, decisionMs: 5_000 })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(tables.update({ tableId: 'bac-solo', actor: 't', configKey: key })).rejects.toMatchObject({ detail: { reason: 'wrong_kind_of_shoe' } });
  });
  it('a later version of the wrong kind is found out when a round is opened', async () => {
    const [a, b] = [await k.baccarat(), await k.baccarat({ cutCard: null })];
    const live = await k.service.tables.create({ ...table, tableId: k.id('t'), configKey: a });
    const alone = await k.service.tables.create({ ...one, tableId: k.id('t'), configKey: b });
    await k.service.configs.create({ configKey: a, version: 2, gameId: 'baccarat', gameVersion: '1.0.0', config: baccaratConfig({ cutCard: null }), createdBy: 't' });
    await k.service.configs.create({ configKey: b, version: 2, gameId: 'baccarat', gameVersion: '1.0.0', config: baccaratConfig(), createdBy: 't' });
    await k.service.rounds.openDue();
    expect(await k.service.rounds.current(live.tableId)).toBeNull();
    expect(k.failures).toMatchObject([{ operation: 'openRound', causeMessage: expect.stringContaining('serves several rounds') }]);
    await expect(k.service.openInstant({ playerId: k.player(), roundKey: 'a', tableId: alone.tableId })).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'table_settings' } });
  });
});

describe('a live table', () => {
  it('shuffles first, in a round on which nobody can bet', async () => {
    const { tableId, shoeId } = await k.shoeTable(key);
    const v = await view(shoeId);
    expect(v).toMatchObject({ state: 'OPEN', bettingMsLeft: 0, draws: [], results: null, shoe: { roundId: shoeId, start: 0, commitment: null, finished: false, preparing: true } });
    expect(v.play).toBeUndefined();
    expect(v.drawPlan.map((p) => p.spec)).toEqual([{ kind: 'shuffle', purpose: 'shoe', n: 416 }, { kind: 'bytes', purpose: 'shoe-salt', n: 32 }]);
    const p = k.player();
    await expect(place(shoeId, 'player', p)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'betting_closed' } });
    expect([k.wallet.reserved(), await k.query('select 1 from bets where round_id = $1', [shoeId])]).toEqual([0n, []]);

    const order = k.cards('5H');
    expect(await k.service.advancer.advance(shoeId)).toBe('SETTLED');
    const commitment = shoeCommitment(order, '5a'.repeat(32));
    expect(await view(shoeId)).toMatchObject({ state: 'SETTLED', draws: [], results: { burn: { card: '5H', count: 5 }, shoe: { start: 0, end: 6, last: false } }, shoe: { commitment, finished: false, preparing: true } });
    expect(await k.events(shoeId)).toEqual(['opened', 'locked', 'drawing', 'draw_requested', 'drawn', 'resolved', 'settling', 'settled']);

    // No cadence after a shuffle, and the commitment is there before the first bet.
    const first = await k.nextRound(tableId);
    expect(await view(first)).toMatchObject({ state: 'OPEN', bettingMsLeft: expect.any(Number), drawPlan: [], draws: [], shoe: { roundId: shoeId, start: 6, commitment, finished: false, preparing: false } });
    const opened = (id: string) => k.outbox(id).then((e) => e[0]);
    expect((await opened(shoeId)).payload.shoe).toEqual({ roundId: shoeId, start: 0, commitment: null, preparing: true });
    expect((await opened(first)).payload.shoe).toEqual({ roundId: shoeId, start: 6, commitment, preparing: false });
    expect((await k.query(`select data->'shoe' as shoe from round_events where round_id = $1 and type = 'opened'`, [first]))[0].shoe).toEqual({ roundId: shoeId, start: 6, commitment });
  });

  it('takes no bet on the round of a shuffle, not even in the millisecond in which it is open', () => {
    const r = { state: 'OPEN' as const, closes_at: new Date(1_000), round_id: 'a', shoe_round_id: 'a', decision_ms: null };
    expect(isOpen(r, new Date(0))).toBe(false);
    for (const other of [{ shoe_round_id: null }, { shoe_round_id: 'b' }, { decision_ms: 5 }]) expect(isOpen({ ...r, ...other }, new Date(0)), JSON.stringify(other)).toBe(true);
  });

  it('waits after a shuffle for the pause of the table, and after a round for its cadence', async () => {
    const { tableId, shoeId } = await k.shoeTable(key, { resultPauseMs: 6_000 });
    k.cards('A 2');
    await k.service.advancer.advance(shoeId);
    k.skewMs += 5_000;
    await k.service.rounds.openDue();
    expect((await k.service.rounds.current(tableId))!.roundId).toBe(shoeId);
    k.skewMs += 1_100;
    const first = await k.nextRound(tableId);
    await k.finish(first); // 20 s
    k.skewMs += 4_000;
    await k.service.rounds.openDue();
    expect((await k.service.rounds.current(tableId))!.roundId).toBe(first);
    k.skewMs += 2_100;
    expect(await k.nextRound(tableId)).not.toBe(first);
  });

  it('pays all bets of a round from the stored shoe, without asking the RNG service again', async () => {
    // Player 2 + 4 = 6 stands; banker K + 7 wins.
    const { tableId } = await ready('A 3 2S KS 4S 7S 9H');
    const roundId = await k.nextRound(tableId);
    const [a, b] = [k.player(1_000n), k.player(1_000n)];
    await place(roundId, 'banker', a); await place(roundId, 'player', a); await place(roundId, 'tie', b); await place(roundId, 'player_pair', b);
    const draws = k.rng.calls.filter((c) => c === 'draw').length;
    k.rng.faults.down.add('draw').add('release').add('listDraws');
    const r = await k.finish(roundId);
    expect(k.rng.calls.filter((c) => c === 'draw')).toHaveLength(draws);
    expect(r).toMatchObject({ state: 'SETTLED', shoe_start: 2, shoe_end: 6, draw_requested_at: null, outcome: { results: { player: { cards: ['2S', '4S'], total: 6 }, banker: { cards: ['KS', '7S'], total: 7 }, winner: 'banker', shoe: { start: 2, end: 6, last: false } } } });
    expect([a, b].map((p) => k.wallet.balance(`player:${p}:cash`))).toEqual([1_000n - 200n + 195n, 800n]);
    expect([k.wallet.reserved(), k.wallet.total()]).toEqual([0n, 0n]);
    expect(await view(await next(tableId))).toMatchObject({ shoe: { start: 6 } });
  });

  it('deals on when nobody has bet', async () => {
    const { tableId } = await ready('A 3 2S KS 4S 7S 9H');
    const roundId = await k.nextRound(tableId);
    expect(await k.finish(roundId)).toMatchObject({ state: 'SETTLED', bets_count: 0, outcome: { results: { winner: 'banker' } } });
  });

  it('takes a new shoe after the round that has reached the cut card, and tells the old one then', async () => {
    const short = await k.baccarat({ cutCard: 12 });
    const { tableId, shoeId, order } = await ready('A 3 9 T T T T T 6 7 9 T T T', short);
    const ids: string[] = [await k.nextRound(tableId)];
    await k.finish(ids[0]!);
    for (let i = 0; i < 2; i++) {
      for (const id of [shoeId, ...ids]) expect((await view(id)).draws, 'not yet').toEqual([]);
      ids.push(await next(tableId));
      await k.finish(ids.at(-1)!);
    }
    expect(await Promise.all(ids.map(async (id) => (await view(id)).results!.shoe))).toEqual([{ start: 2, end: 6, last: false }, { start: 6, end: 10, last: false }, { start: 10, end: 14, last: true }]);
    for (const id of [shoeId, ...ids]) expect(await view(id)).toMatchObject({ shoe: { finished: true }, draws: [{ purpose: 'shoe', value: order }, { purpose: 'shoe-salt', value: '5a'.repeat(32) }] });
    expect((await k.events(shoeId)).at(-1)).toBe('shoe_finished');
    const fresh = await next(tableId);
    expect(await view(fresh)).toMatchObject({ shoe: { roundId: fresh, preparing: true, commitment: null } });
  });

  it('takes a new shoe for a new version of the configuration', async () => {
    const own = await k.baccarat();
    const { tableId, shoeId } = await ready('A 3 9 T T T', own);
    await k.finish(await k.nextRound(tableId));
    expect((await view(shoeId)).shoe).toMatchObject({ finished: false });
    await k.service.configs.create({ configKey: own, version: 2, gameId: 'baccarat', gameVersion: '1.0.0', config: baccaratConfig({ tiePays: 9 }), createdBy: 't' });
    const fresh = await next(tableId);
    expect((await view(shoeId)).shoe).toMatchObject({ finished: true });
    expect(await view(fresh)).toMatchObject({ configVersion: 2, shoe: { preparing: true } });
  });

  it('a table that is closed for good can have its shoe told first, as the runbook says, and the query there finds those that were not', async () => {
    const text = readFileSync(new URL('../../../docs/runbooks/baccarat-operations.md', import.meta.url), 'utf8');
    const query = /finds tables that were closed[^]*?```sql\n([^]*?)```/.exec(text)![1]!;
    const untold = async (tableId: string) => (await k.query(query)).filter((r) => r.table_id === tableId).length;
    const { tableId, shoeId } = await ready('A 3 9 T T T');
    const roundId = await k.nextRound(tableId);
    await place(roundId, 'player');
    await k.finish(roundId);
    await k.service.tables.update({ tableId, actor: 't', status: 'closed' });
    expect(await untold(tableId)).toBe(1);
    await k.service.tables.update({ tableId, actor: 't', status: 'open', configKey: await k.baccarat() });
    const shuffle = await next(tableId);
    expect(await view(shuffle)).toMatchObject({ shoe: { preparing: true } });
    await k.service.tables.update({ tableId, actor: 't', status: 'closed' });
    await k.service.advancer.advance(shuffle);
    expect((await view(shoeId)).shoe!.finished).toBe(true);
    expect(await untold(tableId), 'nobody has bet on the new one').toBe(0);
  });

  it('a round whose cards exist cannot be voided, by nobody; a shuffle can until it is drawn, and another one follows', async () => {
    const { tableId, shoeId } = await k.shoeTable(key);
    await k.service.rounds.void({ roundId: shoeId, actor: 'ops', reason: 'test' });
    expect(await k.round(shoeId)).toMatchObject({ state: 'VOIDED', void_reason: 'operator' });
    const again = await k.nextRound(tableId);
    expect(await view(again)).toMatchObject({ shoe: { preparing: true } });
    k.cards('A 3');
    await k.service.advancer.advance(again);
    await expect(k.service.rounds.void({ roundId: again, actor: 'ops', reason: 'test' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    const roundId = await k.nextRound(tableId);
    await expect(k.service.rounds.void({ roundId, actor: 'ops', reason: 'test' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
  });

  it('without the RNG service no shoe is shuffled; the table tries again, stops, and goes on when it is back', async () => {
    const engine = k.engine({ drawBreakerThreshold: 2, probeIntervalMs: 1_000 });
    const { tableId, shoeId } = await k.shoeTable(key);
    k.rng.faults.down.add('draw');
    let id = shoeId;
    for (let i = 0; i < 2; i++) {
      expect(await engine.advancer.advance(id)).toBe('DRAWING');
      k.skewMs += 61_000;
      expect(await engine.advancer.advance(id)).toBe('VOIDED');
      expect((await k.round(id)).void_reason).toBe('draw_timeout');
      await engine.rounds.openDue();
      id = (await k.service.rounds.current(tableId))!.roundId;
    }
    expect((await k.service.tables.list()).find((t) => t.tableId === tableId)!.pausedAt).not.toBeNull();
    k.rng.faults.down.clear();
    k.skewMs += 2_000;
    expect(await engine.breaker.probeDue()).toBe(1);
    const fresh = await k.nextRound(tableId);
    await engine.advancer.advance(fresh);
    expect(await view(await k.nextRound(tableId))).toMatchObject({ shoe: { roundId: fresh, preparing: false } });
  });

  it('does not deal from a shoe that has been changed: nothing is paid, and somebody is told', async () => {
    const { tableId, shoeId } = await ready('A 3 2S KS 4S 7S 9H');
    const roundId = await k.nextRound(tableId);
    const p = k.player(1_000n);
    await place(roundId, 'player', p);
    await k.query('alter table round_draws disable trigger user');
    // The player would win.
    await k.query(`update round_draws set value = jsonb_set(jsonb_set(value, '{3}', value->5), '{5}', value->3) where round_id = $1 and idx = 0`, [shoeId]);
    await k.query('alter table round_draws enable trigger user');
    k.skewMs += 20_000;
    expect(await k.service.advancer.advance(roundId)).toBe('DRAWING');
    k.skewMs += 120_000;
    expect(await k.service.advancer.advance(roundId), 'nor is it ever voided').toBe('DRAWING');
    expect(k.failures.at(-1)).toMatchObject({ operation: 'resolve', roundId, causeMessage: expect.stringContaining('committed to') });
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(100n);
  });

  it('keeps to the limits of each bet and to the cap, and gives stakes back that wallet or rules refuse', async () => {
    const tight = await k.baccarat({}, { currencies: { USD: { exposureCap: '2000', limits: { default: { min: '20', max: '500' }, tie: { min: '20', max: '100' } } }, EUR: { exposureCap: '2000', limits: { player: { min: '20', max: '100' } } } } });
    const { tableId } = await ready('A 3', tight);
    const roundId = await k.nextRound(tableId);
    const p = k.player();
    await place(roundId, 'tie', p); // can cost 900
    await expect(place(roundId, 'tie', p, { amount: 20n })).rejects.toMatchObject({ detail: { rule: 'bet_max' } });
    await expect(place(roundId, 'player', p, { amount: 19n })).rejects.toMatchObject({ detail: { rule: 'bet_min' } });
    await expect(place(roundId, 'banker', p, { amount: 110n })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'a stake on the banker must be a multiple of 20' } });
    await expect(place(roundId, 'either_pair', p)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(place(roundId, 'banker', p, { currency: 'EUR' })).rejects.toMatchObject({ detail: { rule: 'bet_not_offered' } });
    await expect(place(roundId, 'player_pair', k.player())).rejects.toMatchObject({ detail: { rule: 'exposure_limit' } });
    await place(roundId, 'player', p, { amount: 500n });
    expect(await k.liability(roundId)).toBe(1_900n);
    await expect(place(roundId, 'player', p, { amount: 20n }), 'the limit holds for all stakes on one place together').rejects.toMatchObject({ detail: { rule: 'bet_max' } });
    await expect(place(roundId, 'player', k.player(10n), { amount: 20n })).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await k.liability(roundId)).toBe(1_900n);
  });

  it('a repeated request is the same bet', async () => {
    const { tableId } = await ready('A 3');
    const roundId = await k.nextRound(tableId);
    const p = k.player(1_000n);
    k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(place(roundId, 'banker', p, { betKey: 'x' })).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE });
    const b = await place(roundId, 'banker', p, { betKey: 'x' });
    expect(await place(roundId, 'banker', p, { betKey: 'x' })).toMatchObject({ betId: b.betId, replayed: true });
    await expect(place(roundId, 'player', p, { betKey: 'x' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(900n);
  });
});

describe('the results of a table', () => {
  it('are those of the shoe in use, oldest first, and only what every round has told', async () => {
    const short = await k.baccarat({ cutCard: 12 });
    const { tableId, shoeId } = await ready('A 3 9 T T T T T 6 7 9 T T T', short);
    expect((await k.service.rounds.results(tableId)).map((r) => r.roundId)).toEqual([shoeId]);
    const ids = [await k.nextRound(tableId)];
    expect(await k.service.rounds.results(tableId), 'not the one that takes bets').toHaveLength(1);
    await k.finish(ids[0]!);
    for (let i = 0; i < 2; i++) { ids.push(await next(tableId)); await k.finish(ids.at(-1)!); }
    const results = await k.service.rounds.results(tableId);
    expect(results.map((r) => r.roundId)).toEqual([shoeId, ...ids]);
    expect(results.slice(1).map((r) => r.results.winner)).toEqual(['player', 'banker', 'player']);
    expect(Object.keys(results[1]!)).toEqual(['roundId', 'sequence', 'results', 'display', 'resolvedAt']);
    const fresh = await next(tableId);
    expect(await k.service.rounds.results(tableId), 'until the next one is there').toHaveLength(4);
    k.cards('A');
    await k.service.advancer.advance(fresh);
    expect((await k.service.rounds.results(tableId)).map((r) => r.roundId)).toEqual([fresh]);
  });
  it('a table for single players has none that are anybody else\'s business', async () => {
    for (const t of ['bac-solo', 'nowhere']) await expect(k.service.rounds.results(t)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
  it('of other live tables are the last ones', async () => {
    const { tableId, roundId } = await k.liveRound();
    expect(await k.service.rounds.results(tableId)).toEqual([]);
    await k.finish(roundId);
    expect(await k.service.rounds.results(tableId)).toMatchObject([{ roundId, results: { number: expect.any(Number) } }]);
  });
});

describe('the rules of a table', () => {
  const nine = (configKey: string, cutCard: number | null) => k.service.configs.create({ configKey, version: 2, gameId: 'baccarat', gameVersion: '1.0.0', config: baccaratConfig({ cutCard, tiePays: 9 }), createdBy: 't' });
  const said = async (tableId: string, of?: { roundId: string; playerId?: string }) => { const r = await k.service.tables.rules(tableId, of); return [r.configVersion, r.rules.tiePays]; };
  it('are those of the round that is going on, and when none is, those of the next one', async () => {
    const own = await k.baccarat();
    const { tableId } = await ready('A 3 9 T T T', own);
    const first = await k.nextRound(tableId);
    await nine(own, 402);
    expect(await said(tableId), 'its bets are paid by version 1').toEqual([1, 8]);
    await k.finish(first);
    expect(await said(tableId), 'nobody can bet by version 1 any more').toEqual([2, 9]);
    const shuffle = await next(tableId);
    expect(await said(tableId)).toEqual([2, 9]);
    expect([await said(tableId, { roundId: first }), await said(tableId, { roundId: shuffle })], 'or those of a round that is named').toEqual([[1, 8], [2, 9]]);
    const later = await k.baccarat({ tiePays: 9 });
    await k.service.tables.update({ tableId, actor: 't', configKey: later });
    expect(await k.service.tables.rules(tableId), 'another configuration is for the next round too').toMatchObject({ configKey: own });
  });
  it('of a round for one player are told to that player', async () => {
    const own = await k.baccarat({ cutCard: null });
    const { tableId } = await k.service.tables.create({ ...one, tableId: k.id('t'), configKey: own });
    const p = k.player();
    const { roundId } = await k.service.openInstant({ playerId: p, roundKey: 'a', tableId });
    await nine(own, null);
    expect(await said(tableId), 'a round that is opened now').toEqual([2, 9]);
    expect(await said(tableId, { roundId, playerId: p })).toEqual([1, 8]);
    for (const of of [{ roundId }, { roundId, playerId: k.player() }, { roundId: 'nowhere', playerId: p }]) await expect(k.service.tables.rules(tableId, of), JSON.stringify(of)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(k.service.tables.rules('bac-solo', { roundId, playerId: p }), 'at another table').rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});

describe('a round for one player', () => {
  it('is bound by the seed before the bets, tells its shoe at the end, and can be worked out by the player', async () => {
    const p = k.player(1_000n);
    const opened = await k.service.openInstant({ playerId: p, roundKey: 'a', tableId: 'bac-solo' });
    expect(opened).toMatchObject({ state: 'OPEN', commitment: expect.stringMatching(/^[0-9a-f]{64}$/), draws: [], drawPlan: [{ spec: { kind: 'shuffle', purpose: 'shoe', n: 416 } }] });
    expect([opened.shoe, opened.play]).toEqual([undefined, undefined]);
    await place(opened.roundId, 'player', p); await place(opened.roundId, 'banker', p);
    await k.service.play({ roundId: opened.roundId, playerId: p, clientSeed: 'mine' });
    const v = await view(opened.roundId);
    expect(v).toMatchObject({ state: 'SETTLED', serverSeed: expect.any(String), results: { burn: { count: expect.any(Number) }, shoe: { last: true } } });
    const order = v.draws[0]!.value as number[];
    expect(verifyFairDraw({ serverSeedHex: v.serverSeed!, commitment: opened.commitment!, clientSeed: 'mine', roundId: v.roundId, drawSeq: 0, spec: opened.drawPlan[0]!.spec, claimed: order })).toBe(true);
    const { burn, player, banker, shoe, winner } = v.results as any;
    expect(cardOf(order[0]!)).toBe(burn.card);
    expect([...player.cards, ...banker.cards].sort()).toEqual(order.slice(1 + burn.count, shoe.end).map(cardOf).sort());
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(winner === 'tie' ? 1_000n : winner === 'player' ? 1_000n : 995n);
    expect((await k.outbox(v.roundId)).filter((e) => e.topic.startsWith('rgs.round')).every((e) => e.payload.playerId === p && e.payload.shoe === undefined)).toBe(true);
  });
  it('is unknown to everybody else', async () => {
    const [p, other] = [k.player(), k.player()];
    const { roundId } = await k.service.openInstant({ playerId: p, roundKey: 'b', tableId: 'bac-solo' });
    await expect(k.service.rounds.get(roundId, other)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(place(roundId, 'player', other)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(k.service.play({ roundId, playerId: other, clientSeed: 'x' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});
