import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { blackjack } from '@gp/game-blackjack';
import { Kit } from '../test/kit';
import type { PlaceBet } from './index';

let k: Kit;
let key: string;
beforeAll(async () => { k = await Kit.create('rgs_seats'); key = await k.blackjack(); });
afterAll(async () => { await k?.stop(); });
afterEach(() => { k.skewMs = 0; k.failures.length = 0; k.wallet.rules = () => null; });

const place = (roundId: string, seat: number, playerId = k.player(), over: Partial<PlaceBet> = {}) => k.service.bets.place({ roundId, playerId, betKey: k.id('key'), currency: 'USD', amount: 100n, selection: { seat }, ...over });
const table = { mode: 'live' as const, bettingWindowMs: 20_000, cadenceMs: 20_000, drawDeadlineMs: 60_000, actor: 't' };

describe('tables of a game with decisions', () => {
  it('need a time for them, and other tables must not have one', async () => {
    const { tables } = k.service;
    await expect(tables.create({ ...table, tableId: 'x', configKey: key })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(tables.create({ ...table, tableId: 'x', configKey: 'roulette', decisionMs: 5 })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    const t = await tables.create({ ...table, tableId: k.id('t'), configKey: key, decisionMs: 9_000, resultPauseMs: 4_000 });
    expect(t).toMatchObject({ gameId: 'blackjack', decisionMs: 9_000, resultPauseMs: 4_000 });
    expect(await tables.update({ tableId: t.tableId, actor: 't', decisionMs: 7_000, status: 'closed' })).toMatchObject({ decisionMs: 7_000, resultPauseMs: 4_000 });
    await expect(tables.update({ tableId: t.tableId, actor: 't', configKey: 'roulette' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
  });
  it('leave so much time that the longest hand has ended a day before the wallet returns the stakes', async () => {
    const [DAY, HOUR] = [86_400_000, 3_600_000];
    const engine = k.engine({ reservationTtlMs: 5 * DAY });
    // Betting and the draw take a day each, a day is left for paying: two for the hand, and each decision can take 5 s more.
    const most = (2 * DAY) / blackjack.maxDecisions - 5_000;
    const slow = { ...table, bettingWindowMs: DAY, cadenceMs: DAY, drawDeadlineMs: DAY, configKey: key };
    const refused = { code: ErrorCode.VALIDATION, detail: { reason: 'hand_outlives_stakes', maxDecisionMs: most } };
    await expect(engine.tables.create({ ...slow, tableId: 'too-slow', decisionMs: most + 1 })).rejects.toMatchObject(refused);
    const { tableId } = await engine.tables.create({ ...slow, tableId: k.id('slow'), decisionMs: most });
    await expect(engine.tables.update({ tableId, actor: 't', decisionMs: most + 1 })).rejects.toMatchObject(refused);
    // Every other time counts too.
    await engine.tables.update({ tableId, actor: 't', bettingWindowMs: DAY - HOUR, decisionMs: most + 1 });
    await expect(engine.tables.update({ tableId, actor: 't', bettingWindowMs: DAY })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await engine.tables.update({ tableId, actor: 't', drawDeadlineMs: HOUR });
    await expect(engine.tables.update({ tableId, actor: 't', bettingWindowMs: DAY, drawDeadlineMs: DAY })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    // An engine whose stakes live shorter opens no round there, and the table can still be closed.
    const hasty = k.engine({ reservationTtlMs: 3 * DAY });
    expect(await hasty.rounds.openDue()).toBe(0);
    expect(k.failures).toMatchObject([{ operation: 'openRound', causeMessage: expect.stringContaining('decision') }]);
    expect(await hasty.tables.update({ tableId, actor: 't', status: 'closed' })).toMatchObject({ status: 'closed' });
    expect(await hasty.tables.update({ tableId: 'solo', actor: 't', drawDeadlineMs: DAY, bettingWindowMs: DAY }), 'without decisions there is no hand').toMatchObject({ decisionMs: null });
  });
  it('a table for one player needs rules for one', async () => {
    const solo = { tableId: k.id('solo'), mode: 'instant' as const, bettingWindowMs: 1_000, drawDeadlineMs: 1_000, decisionMs: 1_000, actor: 't' };
    await expect(k.service.tables.create({ ...solo, configKey: key })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'not_for_one_player' } });
    const one = await k.blackjack({ decks: 1, seats: 1, maxSeatsPerPlayer: 1, blackjackPays: '6:5' });
    await expect(k.service.tables.create({ ...solo, configKey: one, resultPauseMs: 5 })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await k.service.tables.create({ ...solo, configKey: one });
    // A later version for more seats is found out when a round is opened.
    await k.service.configs.create({ configKey: one, version: 2, gameId: 'blackjack', gameVersion: '1.0.0', createdBy: 't', config: { ...(await k.query('select config from game_configs where config_key = $1', [key]))[0].config } });
    await expect(k.service.rounds.openInstant({ playerId: k.player(), roundKey: 'a', tableId: solo.tableId })).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'table_settings' } });
  });
});

describe('a round', () => {
  it('opens with an unknown shoe and says who may sit where', async () => {
    const { roundId } = await k.handRound(key);
    const v = await k.service.rounds.get(roundId);
    expect(v).toMatchObject({ state: 'OPEN', draws: [], play: { decisionMs: 15_000, seats: 3, shoe: { roundId, start: 0, commitment: null, finished: false }, taken: [], hand: null } });
    expect(v.drawPlan.map((p) => p.spec)).toEqual([{ kind: 'shuffle', purpose: 'shoe', n: 104 }, { kind: 'bytes', purpose: 'shoe-salt', n: 32 }]);
    const p = k.player();
    const b = await place(roundId, 1, p);
    expect(b).toMatchObject({ state: 'ACCEPTED', betType: 'main', seat: 1, parentBetId: null });
    expect((await k.service.rounds.get(roundId)).play!.taken).toEqual([1]);
    expect((await k.query(`select data from round_events where round_id = $1 and type = 'bet_accepted'`, [roundId]))[0].data).toMatchObject({ seat: 1, parentBetId: null, exposure: '1200' });
  });
  it('has one stake on a seat, whoever comes first', async () => {
    const { roundId } = await k.handRound(key);
    const p = k.player();
    const b = await place(roundId, 0, p, { betKey: 'same' });
    expect(await place(roundId, 0, p, { betKey: 'same' })).toMatchObject({ betId: b.betId, replayed: true });
    for (const who of [p, k.player()]) await expect(place(roundId, 0, who)).rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'seat_taken' } });
    await expect(place(roundId, 3)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(place(roundId, 1, p, { amount: 101n })).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'a stake must be a multiple of 2' } });
    await expect(place(roundId, 1, p, { amount: 8n })).rejects.toMatchObject({ detail: { rule: 'bet_min' } });
  });
  it('a seat is free again when its stake was refused', async () => {
    const { roundId } = await k.handRound(key);
    await expect(place(roundId, 0, k.player(1n))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await k.liability(roundId)).toBe(0n);
    await place(roundId, 0);
  });
  it('100 players and three seats: three of them play', async () => {
    const { roundId } = await k.handRound(key);
    const other = k.engine();
    const results = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => (i % 2 ? other : k.service).bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 100n, selection: { seat: i % 3 } })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results) if (r.status === 'rejected') expect((r.reason as PlatformError).detail.rule).toBe('seat_taken');
    expect(await k.liability(roundId)).toBe(3_600n);
  });
  it('one player may hold as many seats as the rules say', async () => {
    const { roundId } = await k.handRound(await k.blackjack({ maxSeatsPerPlayer: 2 }));
    const p = k.player();
    await place(roundId, 0, p);
    await place(roundId, 2, p);
    await expect(place(roundId, 1, p)).rejects.toMatchObject({ detail: { rule: 'max_seats_per_player', max: 2 } });
  });
  it('counts everything that may follow a stake against the cap at once', async () => {
    // Three hands, each doubled and won: 12 times the stake.
    const { roundId } = await k.handRound(await k.blackjack({}, { currencies: { USD: { exposureCap: '2399', limits: { default: { min: '2', max: '1000' } } } } }));
    await place(roundId, 0);
    await expect(place(roundId, 1)).rejects.toMatchObject({ detail: { rule: 'exposure_limit' } });
    await place(roundId, 1, k.player(), { amount: 98n });
    expect(await k.liability(roundId)).toBe(1_200n + 1_176n);
    expect((await k.query('select max_payout, exposure from bets where round_id = $1 order by seq', [roundId]))[0]).toEqual({ max_payout: '250', exposure: '1200' });
  });
});
