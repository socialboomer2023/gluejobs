import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, type DrawValue } from '@gp/contracts';
import { withTx } from '@gp/db';
import { EXAMPLE_WHEEL, KINDS, moneyWheel, type Kind } from '@gp/game-money-wheel';
import { europeanRoulette } from '@gp/game-roulette';
import { GameRegistry } from '@gp/game-sdk';
import { Kit, down, wheelConfig, wheelDraws } from '../test/kit';
import { voidRound, type PlaceBet, type RoundRow } from './index';

let k: Kit;
let key: string;
beforeAll(async () => { k = await Kit.create('rgs_wheel'); key = await k.wheel(); });
afterAll(async () => { await k?.stop(); });
afterEach(async () => { await k.query(`update tables set status = 'closed' where mode = 'live'`); k.skewMs = 0; k.rng.next = []; k.failures.length = 0; for (const f of [k.rng.faults, k.wallet.faults]) { f.down.clear(); f.on = undefined; } });

const place = (roundId: string, type: string, playerId = k.player(), over: Partial<PlaceBet> = {}) => k.service.bets.place({ roundId, playerId, betKey: k.id('key'), currency: 'USD', amount: 100n, selection: { type }, ...over });
const view = (roundId: string) => k.service.rounds.get(roundId);
const advance = (roundId: string) => k.service.advancer.advance(roundId);
const cash = (p: string) => k.wallet.balance(`player:${p}:cash`);
/** A round after the lock whose wheel has stopped where it is told to. `bonus`: the further draws. */
async function stopped(segment: Kind, o: Parameters<typeof wheelDraws>[1] & { bets?: [string, bigint?][]; config?: string; drawDeadlineMs?: number } = {}) {
  const { tableId, roundId } = await k.wheelTable(o.config ?? key, { ...(o.drawDeadlineMs ? { drawDeadlineMs: o.drawDeadlineMs } : {}) });
  const players = [];
  for (const [type, amount = 100n] of o.bets ?? [[segment], ['number_1']]) { const p = k.player(1_000n); await place(roundId, type, p, { amount }); players.push(p); }
  k.rng.next = wheelDraws(segment, o);
  k.skewMs += 20_000;
  return { tableId, roundId, players, state: await advance(roundId) };
}

describe('a number', () => {
  it('ends the round like any spin: nothing is drawn beyond the wheel', async () => {
    const { roundId, players: [a, b], state } = await stopped('number_5', { topSlot: 'number_5', times: 7, bets: [['number_5'], ['grand_wheel']] });
    expect(state).toBe('SETTLED');
    expect([cash(a!), cash(b!), k.wallet.total()]).toEqual([900n + 100n * 36n, 900n, 0n]);
    const v = await view(roundId);
    expect(v).toMatchObject({ results: { topSlot: { segment: 'number_5', multiplier: 7 }, wheel: { segment: 'number_5' }, topSlotHit: true, bonus: null, multiplier: 35 }, display: { title: '5 pays 35 to 1' } });
    expect(v.bonus).toBeUndefined();
    expect(v.draws.map((d) => d.purpose)).toEqual(['top_slot_segment', 'top_slot_multiplier', 'wheel']);
    expect(await k.events(roundId)).toEqual(['opened', 'bet_accepted', 'bet_accepted', 'locked', 'drawing', 'draw_requested', 'drawn', 'resolved', 'settling', 'bet_settled', 'bet_settled', 'settled']);
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toHaveLength(3);
  });
});

describe('a bonus', () => {
  it('is announced when the wheel has stopped, and drawn only after everybody could see that', async () => {
    const { roundId, players: [a, b], state } = await stopped('coin_flip', { topSlot: 'coin_flip', times: 3, bonus: [5, 2, 1] });
    expect(state).toBe('BONUS');
    const v = await view(roundId);
    expect(v).toMatchObject({ state: 'BONUS', results: null, draws: [], outcomeHash: null, bonus: { results: { topSlot: { segment: 'coin_flip', multiplier: 3 }, wheel: { segment: 'coin_flip' }, topSlotHit: true }, display: { title: 'Coin Flip' }, plan: [{ spec: { purpose: 'coin_red' } }, { spec: { purpose: 'coin_blue' } }, { spec: { purpose: 'coin_side' } }] } });
    expect(Date.parse(v.bonus!.drawsFrom) - Date.parse(v.serverTime)).toBeGreaterThan(8_000);
    expect(k.rng.log.filter((d) => d.roundId === roundId), 'the bonus exists nowhere').toHaveLength(3);
    expect([k.wallet.balance(`player:${a}:reserved`), k.wallet.balance(`player:${b}:reserved`)], 'stakes stay where they are').toEqual([100n, 100n]);
    await expect(place(roundId, 'coin_flip')).rejects.toMatchObject({ detail: { reason: 'betting_closed' } });

    k.skewMs += 8_000;
    expect(await advance(roundId)).toBe('BONUS');
    const r = await k.round(roundId);
    expect(r.due_at, 'nobody has to look at it before').toEqual(r.stage_due_at);
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toHaveLength(3);
    k.skewMs += 1_000;
    expect(await k.service.advancer.runDue()).toBeGreaterThan(0);
    expect(await view(roundId)).toMatchObject({ state: 'SETTLED', results: { bonus: { type: 'coin_flip', red: 10, blue: 4, side: 'blue', multiplier: 4 }, multiplier: 12 }, draws: [{}, {}, {}, { purpose: 'coin_red', value: 5 }, { purpose: 'coin_blue', value: 2 }, { purpose: 'coin_side', value: 1 }] });
    expect([cash(a!), cash(b!)]).toEqual([900n + 1_300n, 900n]);
    expect(await k.events(roundId)).toEqual(['opened', 'bet_accepted', 'bet_accepted', 'locked', 'drawing', 'draw_requested', 'drawn', 'bonus', 'bonus_drawn', 'resolved', 'settling', 'bet_settled', 'bet_settled', 'settled']);
  });

  it('tells in events and answers only what is known, until the result is there', async () => {
    const { tableId, roundId } = await stopped('target_hunt', { bonus: [[...Array(48).keys()].reverse(), 0] });
    const before = await k.outbox(roundId);
    expect(before.map((e) => e.topic)).toEqual(['rgs.round.opened', 'rgs.bet.placed', 'rgs.bet.placed', 'rgs.round.locked', 'rgs.round.bonus']);
    expect(before.at(-1)!.payload).toMatchObject({ playerId: null, tableId, results: { wheel: { segment: 'target_hunt' } }, bonusAt: expect.any(String) });
    for (const told of [before, await view(roundId), await k.service.rounds.results(tableId), await k.service.verifier.bundle(roundId)]) expect(JSON.stringify(told, (_, v) => (typeof v === 'bigint' ? `${v}` : v))).not.toMatch(/"grid"|"target"|hunt_target","drawSeq":0,"value/);
    k.skewMs += 9_000;
    await advance(roundId);
    expect((await k.outbox(roundId)).find((e) => e.topic === 'rgs.round.resolved')!.payload).toMatchObject({ results: { bonus: { type: 'target_hunt', target: 0, multiplier: 250 }, multiplier: 250 } });
  });

  it.each<[Kind, DrawValue[], number]>([['pachinko', [[...Array(16).keys()], 14, 15, 13], 65 * 4], ['grand_wheel', [2, 9, 17, 0], 200 * 6]])('%s goes on after a double, and pays the product', async (kind, bonus, pays) => {
    const { roundId, players: [a] } = await stopped(kind, { bonus });
    k.skewMs += 9_000;
    expect(await advance(roundId)).toBe('SETTLED');
    expect(cash(a!)).toBe(900n + 100n * BigInt(pays + 1));
  });

  it('the next round waits until everything has been shown, and then the pause of the table', async () => {
    const { tableId, roundId } = await k.wheelTable(key, { resultPauseMs: 3_000 });
    k.rng.next = wheelDraws('pachinko', { bonus: [[...Array(16).keys()], 14, 0] });
    k.skewMs += 20_000;
    await advance(roundId);
    k.skewMs += 9_000;
    await k.service.rounds.openDue();
    expect((await k.service.rounds.current(tableId))!.roundId, 'not during the bonus').toBe(roundId);
    expect(await advance(roundId)).toBe('SETTLED');
    const open = async () => { await k.service.rounds.openDue(); return (await k.service.rounds.current(tableId))!.roundId !== roundId; };
    k.skewMs += 13_000 + 6_000 + 2_000;
    expect(await open()).toBe(false);
    k.skewMs += 1_000;
    expect(await open()).toBe(true);
  });
});

describe('the most that one player can win', () => {
  it('cuts what the bets of a player get together, to the unit, says so, and leaves others alone', async () => {
    const config = await k.wheel({}, {}, { maxWin: '30000', limits: { default: { min: '10', max: '100' } } });
    const { roundId } = await k.wheelTable(config);
    const [p, q] = [k.player(2_000n), k.player(2_000n)];
    const ids: string[] = [];
    for (const [who, amount] of [[p, 40n], [p, 50n], [p, 10n], [q, 59n]] as const) ids.push((await place(roundId, 'target_hunt', who, { amount })).betId);
    expect((await k.bet(ids[0]!)).max_payout, 'the worst case of a bet').toBe('30000');
    expect(await k.liability(roundId)).toBe(120_000n);
    k.rng.next = wheelDraws('target_hunt', { topSlot: 'target_hunt', times: 2, bonus: [[...Array(48).keys()], 47] }); // 250 and twice that
    k.skewMs += 20_000;
    await advance(roundId);
    k.skewMs += 9_000;
    expect(await advance(roundId)).toBe('SETTLED');
    const bets = await Promise.all(ids.map((id) => k.bet(id)));
    expect(bets.map((b) => [b.payout, b.full_payout])).toEqual([['20040', null], ['9960', '25050'], ['0', '5010'], ['29559', null]]);
    expect([cash(p), cash(q)]).toEqual([2_000n - 100n + 30_000n, 2_000n - 59n + 29_559n]);
    expect(await k.service.bets.get(ids[1]!, p)).toMatchObject({ payout: 9_960n, fullPayout: 25_050n });
    expect((await k.service.bets.get(ids[0]!, p)).fullPayout).toBeUndefined();
    expect((await k.service.bets.history({ playerId: p })).items.map((b) => b.fullPayout)).toEqual([5_010n, 25_050n, undefined]);
    expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [] });
    for (const set of ['full_payout = null', 'full_payout = 99999']) await expect(k.query(`update bets set ${set} where bet_id = $1`, [ids[1]])).rejects.toThrow('the result of a bet cannot change');
  });
  it('the table takes no bet whose worst case it could not pay', async () => {
    const config = await k.wheel({}, {}, { maxWin: '30000', exposureCap: '65100', limits: { default: { min: '10', max: '100' } } });
    const { roundId } = await k.wheelTable(config);
    await place(roundId, 'grand_wheel');
    await place(roundId, 'pachinko');
    await expect(place(roundId, 'grand_wheel')).rejects.toMatchObject({ detail: { rule: 'exposure_limit' } });
    await place(roundId, 'number_1', k.player(), { amount: 100n }); // 5 100: exactly what is left
  });
});

describe('a table', () => {
  const live = { mode: 'live' as const, bettingWindowMs: 20_000, cadenceMs: 25_000, drawDeadlineMs: 60_000, actor: 't' };
  it('is for everybody: there is no wheel for one player', async () => {
    await expect(k.service.tables.create({ tableId: 'x', configKey: key, mode: 'instant', bettingWindowMs: 20_000, drawDeadlineMs: 60_000, actor: 't' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'live_only' } });
  });
  it('has no times with which a round could outlive its stakes', async () => {
    const short = k.engine({ reservationTtlMs: 3 * 86_400_000 });
    const day = 86_400_000;
    const times = (bettingWindowMs: number, drawDeadlineMs: number) => ({ ...live, tableId: k.id('t'), configKey: key, bettingWindowMs, cadenceMs: day, drawDeadlineMs });
    await short.tables.create(times(day - 9_000, day / 2));
    await expect(short.tables.create(times(day - 8_999, day / 2))).rejects.toMatchObject({ detail: { reason: 'round_outlives_stakes' } });
    const t = await k.service.tables.create(times(day, day / 2)); // where stakes live for a week
    await short.rounds.openDue();
    expect(await k.service.rounds.current(t.tableId)).toBeNull();
    expect(k.failures.at(-1)).toMatchObject({ operation: 'openRound', causeMessage: expect.stringContaining('longer than its stakes') });
  });
  it('tells its rules, its limits, its returns, and what the most that can be won does to them', async () => {
    const config = await k.wheel({}, {}, { maxWin: '300000' });
    const { tableId } = await k.wheelTable(config);
    const r = await k.service.tables.rules(tableId);
    expect(r).toMatchObject({ gameId: 'money-wheel', rules: { maxMultiplier: 20_000, wheel: EXAMPLE_WHEEL.wheel }, maxWin: { USD: '300000' }, limits: { USD: { coin_flip: { min: '10', max: '1000' } } } });
    expect(r.rtp.map((e) => e.betType)).toEqual([...KINDS]);
    expect(r.lowest!.map((l) => l.betType)).toEqual(['number_10', 'coin_flip', 'target_hunt', 'pachinko', 'grand_wheel']);
    for (const l of r.lowest!) { const e = r.rtp.find((x) => x.betType === l.betType)!; expect(BigInt(l.returned) * BigInt(e.staked) < BigInt(e.returned) * BigInt(l.staked)).toBe(true); }
    expect((await k.service.tables.rules((await k.liveRound()).tableId)).maxWin, 'other games have no such thing').toBeUndefined();
  });
  it('a configuration whose highest stake returns less than the floor is refused', async () => {
    await expect(k.service.configs.create({ configKey: 'low', version: 1, gameId: 'money-wheel', gameVersion: '1.0.0', config: wheelConfig({}, {}, { maxWin: '2000' }), createdBy: 't' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { rtpReport: { ok: false } } });
  });
});

describe('when something goes wrong between the wheel and the bonus', () => {
  it('an RNG service that is away: nobody voids the round, and it goes on when the service is back', async () => {
    const { roundId, tableId, players: [a] } = await stopped('coin_flip', { bonus: [0, 0, 0] });
    k.rng.faults.down.add('draw');
    for (const wait of [9_000, 30_000, 29_000]) { k.skewMs += wait; expect(await advance(roundId)).toBe('BONUS'); }
    expect(k.failures.map((f) => f.operation)).toEqual(['drawBonus', 'drawBonus', 'drawBonus']);
    expect((await k.service.workload()).overdueBonuses).toBe(0);
    k.skewMs += 1_000;
    expect(await advance(roundId)).toBe('BONUS');
    expect(k.failures.at(-1)).toMatchObject({ operation: 'bonusOverdue', retryable: false, tableId });
    expect((await k.service.workload()).overdueBonuses).toBe(1);
    await expect(k.service.rounds.void({ roundId, actor: 'a', reason: 'b' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    await k.service.rounds.openDue();
    expect((await k.service.rounds.current(tableId))!.roundId).toBe(roundId);
    k.rng.faults.down.clear();
    expect(await advance(roundId)).toBe('SETTLED');
    expect(cash(a!)).toBe(900n + 300n);
    expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true });
  });
  it('an answer that got lost is asked for again, and the draws are the same', async () => {
    const { roundId } = await stopped('pachinko');
    k.skewMs += 9_000;
    k.rng.faults.failNext('draw', 'after', down(ErrorCode.RNG_UNAVAILABLE));
    expect(await advance(roundId)).toBe('BONUS');
    expect(await advance(roundId)).toBe('SETTLED');
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toHaveLength(10);
    expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true });
  });
  it('many engines at once make one bonus of it', async () => {
    const { roundId, players: [a] } = await stopped('coin_flip', { bonus: [1, 1, 1] });
    k.skewMs += 9_000;
    await Promise.all(Array.from({ length: 6 }, () => k.engine().advancer.advance(roundId)));
    expect(await advance(roundId)).toBe('SETTLED');
    expect(k.failures).toEqual([]);
    expect(cash(a!)).toBe(900n + 400n);
    expect((await k.events(roundId)).filter((e) => ['bonus', 'bonus_drawn', 'resolved', 'settled'].includes(e))).toHaveLength(4);
  });
  const asOwner = async (sql: string, params: unknown[] = []) => {
    for (const t of ['round_draws', 'rounds', 'game_configs']) await k.query(`alter table ${t} disable trigger user`);
    try { await k.query(sql, params); } finally { for (const t of ['round_draws', 'rounds', 'game_configs']) await k.query(`alter table ${t} enable trigger user`); }
  };
  const report = (roundId: string, actor = 'anna', s = k.service) => s.reportStuck({ roundId, actor, reason: 'the RNG service is gone, incident 9' });
  const confirm = (roundId: string, actor = 'ben', s = k.service) => s.confirmStuck({ roundId, actor, reason: 'looked at the log' });

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['the segment', (id) => asOwner(`update round_draws set value = '0' where round_id = $1 and purpose = 'wheel'`, [id])],
    ['a draw that is gone', (id) => asOwner('delete from round_draws where round_id = $1 and idx = 2', [id])],
    ['what was announced', (id) => asOwner(`update rounds set stage = jsonb_set(stage, '{results,topSlotHit}', 'true') where round_id = $1`, [id])],
    ['the plan of the bonus', (id) => asOwner(`update rounds set stage_plan = jsonb_set(stage_plan, '{2,spec,max}', '0') where round_id = $1`, [id])],
  ])('a change of %s in the database stops the round, and two people can call it off', async (_what, change) => {
    const { roundId, tableId, players } = await stopped('coin_flip');
    await change(roundId);
    k.skewMs += 9_000;
    expect(await advance(roundId)).toBe('BONUS');
    expect(k.failures.at(-1)).toMatchObject({ operation: 'resolve', causeMessage: expect.stringContaining('history of the round') });
    expect(k.rng.log.filter((d) => d.roundId === roundId), 'nothing more is drawn').toHaveLength(3);
    await expect(report(roundId)).rejects.toMatchObject({ detail: { reason: 'too_early' } });
    k.skewMs += 60_000;
    await expect(confirm(roundId)).rejects.toMatchObject({ detail: { reason: 'not_reported' } });
    expect(await report(roundId)).toEqual({ roundId, tableId, reportedBy: 'anna', reportedAt: expect.any(String) });
    expect((await k.service.tables.list()).find((t) => t.tableId === tableId)!.status).toBe('closed');
    await expect(confirm(roundId, ' ANNA ')).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN, detail: { reason: 'second_person' } });
    expect((await view(roundId)).state).toBe('BONUS');
    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'cannot_finish', finishedAt: expect.any(String), results: null });
    expect(players.map(cash)).toEqual([1_000n, 1_000n]);
    expect(await confirm(roundId), 'again').toMatchObject({ state: 'VOIDED' });
    expect((await k.query('select actor, action, detail from operator_actions where target = $1 order by id', [roundId])).map((a) => [a.actor, a.action, a.detail.state])).toEqual([['anna', 'stuck_round_reported', 'BONUS'], ['ben', 'stuck_round_confirmed', 'BONUS']]);
    k.skewMs += 25_000;
    await k.service.tables.update({ tableId, actor: 'ben', status: 'open' });
    expect(await k.nextRound(tableId)).not.toBe(roundId);
  });
  it('so does a change before the wheel has been looked at, and the same two people can end that', async () => {
    const { tableId, roundId } = await k.wheelTable(key);
    const p = k.player(1_000n);
    await place(roundId, 'grand_wheel', p);
    k.rng.next = wheelDraws('number_1');
    k.skewMs += 20_000;
    // It can draw, and dies before it has looked at what it was: the draws lie there alone.
    const dying = k.engine({ pool: new Proxy(k.db.pool, { get: (t, name) => (name === 'connect' ? async () => { if ((await k.query('select 1 from round_draws where round_id = $1', [roundId])).length > 0) throw new Error('died'); return t.connect(); } : typeof (t as any)[name] === 'function' ? (t as any)[name].bind(t) : (t as any)[name]) }) as never });
    await dying.advancer.advance(roundId).catch(() => undefined);
    expect((await k.round(roundId)).state).toBe('DRAWING');
    await asOwner(`update round_draws set value = '0' where round_id = $1 and purpose = 'wheel'`, [roundId]);
    expect(await advance(roundId), 'the grand wheel does not win by that').toBe('DRAWING');
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toHaveLength(3);
    await expect(report(roundId)).rejects.toMatchObject({ detail: { reason: 'too_early' } });
    k.skewMs += 60_000;
    expect(await report(roundId)).toMatchObject({ tableId });
    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'cannot_finish' });
    expect(cash(p)).toBe(1_000n);
  });
  it('a damaged configuration before the bonus is a reason too, and after the wheel was drawn', async () => {
    const config = await k.wheel();
    const { roundId, players } = await stopped('coin_flip', { config });
    await asOwner(`update game_configs set config = jsonb_set(config, '{game,maxMultiplier}', '10') where config_key = $1`, [config]);
    k.skewMs += 69_000;
    const fresh = k.engine();
    expect(await fresh.advancer.advance(roundId)).toBe('BONUS');
    await report(roundId, 'anna', fresh);
    expect(await confirm(roundId, 'ben', fresh)).toMatchObject({ state: 'VOIDED', voidReason: 'cannot_finish' });
    expect(players.map(cash)).toEqual([1_000n, 1_000n]);
  });
  it('a service that stays away for good: stakes back, and the verifier reports the round', async () => {
    const { roundId, players } = await stopped('grand_wheel');
    k.rng.faults.down.add('draw');
    k.skewMs += 69_000;
    await report(roundId);
    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED' });
    expect(players.map(cash)).toEqual([1_000n, 1_000n]);
    expect((await k.service.verifier.verifyRound(roundId)).problems.map((p) => p.code)).toContain('voided_after_draw');
  });
  it('is no way to call off a round that can be finished: the engine finishes it first', async () => {
    const { roundId, players: [a] } = await stopped('coin_flip', { bonus: [0, 0, 0] });
    k.skewMs += 69_000;
    await expect(report(roundId)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'not_stuck' } });
    expect((await view(roundId)).state).toBe('SETTLED');
    const second = await stopped('coin_flip', { bonus: [0, 0, 0] });
    k.rng.faults.down.add('draw');
    k.skewMs += 69_000;
    await report(second.roundId);
    k.rng.faults.down.clear();
    await expect(confirm(second.roundId), 'the service came back between the two').rejects.toMatchObject({ detail: { reason: 'not_stuck' } });
    expect([cash(a!), cash(second.players[0]!)]).toEqual([1_200n, 1_200n]);
  });
  it('nor any other round, and a build that lacks the game cannot tell', async () => {
    const stuck = { code: ErrorCode.INVALID_STATE, detail: { reason: 'not_stuck' } };
    const { roundId } = await k.wheelTable(key);
    await expect(report(roundId), 'open').rejects.toMatchObject(stuck);
    const roulette = (await k.liveRound()).roundId;
    k.rng.faults.down.add('draw');
    k.skewMs += 90_000;
    await expect(report(roulette), 'another game').rejects.toMatchObject(stuck);
    k.rng.faults.down.clear();
    k.skewMs = 0;
    const drawn = (await k.liveRound()).roundId;
    k.skewMs += 90_000;
    const lacking = k.engine({ games: new GameRegistry([moneyWheel]) });
    await lacking.advancer.advance(drawn);
    k.skewMs += 90_000;
    expect([(await k.round(drawn)).state, k.rng.log.filter((d) => d.roundId === drawn).length]).toEqual(['DRAWING', 1]);
    await expect(k.service.stuck.report({ roundId: drawn, actor: 'anna', reason: 'x' }), 'another game, drawn and not evaluated').rejects.toMatchObject(stuck);
    await expect(report('nowhere')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    k.skewMs = 0;
    const s = await stopped('coin_flip');
    k.skewMs += 69_000;
    const old = k.engine({ games: new GameRegistry([europeanRoulette]) });
    await expect(report(s.roundId, 'anna', old)).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE });
    expect((await view(s.roundId)).state).toBe('BONUS');
    for (const bad of [{ actor: '' }, { reason: ' ' }, { extra: 1 }]) await expect(k.service.stuck.report({ roundId: s.roundId, actor: 'a', reason: 'r', ...bad } as never)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
  it('and the database asks for two people too', async () => {
    const { roundId } = await stopped('coin_flip');
    const tryVoid = (reason: 'cannot_finish' | 'operator' | 'draw_timeout') => withTx(k.db.pool, async (c) => voidRound(c, (await k.round(roundId)) as RoundRow, new Date(), reason));
    const act = (actor: string, action: string) => k.query(`insert into operator_actions (at, actor, action, target, detail) values (now(), $1, $2, $3, '{}')`, [actor, action, roundId]);
    for (const reason of ['operator', 'draw_timeout'] as const) await expect(tryVoid(reason)).rejects.toThrow('a drawn round cannot be voided');
    await expect(tryVoid('cannot_finish')).rejects.toThrow('two people');
    await act('anna', 'stuck_round_reported');
    await act('Anna ', 'stuck_round_confirmed');
    await expect(tryVoid('cannot_finish')).rejects.toThrow('two people');
    await act('ben', 'stuck_round_confirmed');
    await tryVoid('cannot_finish');
    expect(await k.round(roundId)).toMatchObject({ state: 'VOIDED', void_reason: 'cannot_finish' });
  });
  it('before the wheel is drawn it is as with every round: stakes back at the deadline', async () => {
    k.rng.faults.down.add('draw');
    const { roundId, players, state } = await stopped('coin_flip');
    expect(state).toBe('DRAWING');
    k.skewMs += 60_000;
    expect(await advance(roundId)).toBe('VOIDED');
    expect((await view(roundId)).voidReason).toBe('draw_timeout');
    expect(players.map(cash)).toEqual([1_000n, 1_000n]);
  });
});

it('a choice for the bonus is not a bet, and there is no other way to send one', async () => {
  const { roundId } = await k.wheelTable(key);
  const p = k.player();
  const reserved = k.wallet.reserved();
  for (const more of [{ pick: 7 }, { flapper: 1 }, { side: 'red' }]) await expect(k.service.bets.place({ roundId, playerId: p, betKey: k.id('k'), currency: 'USD', amount: 100n, selection: { type: 'target_hunt', ...more } })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  await expect(k.service.bets.place({ roundId, playerId: p, betKey: 'k', currency: 'USD', amount: 100n, selection: { type: 'target_hunt' }, pick: 7 } as never)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  expect(k.wallet.reserved()).toBe(reserved);
});
