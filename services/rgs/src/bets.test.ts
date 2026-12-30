import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Kit, RED, down, straight } from '../test/kit';
import type { PlaceBet } from './index';

let k: Kit;
beforeAll(async () => { k = await Kit.create('rgs_bets'); });
afterAll(async () => { await k?.stop(); });
afterEach(() => { k.skewMs = 0; k.wallet.faults.on = undefined; k.wallet.faults.down.clear(); k.wallet.rules = () => null; k.wallet.realityCheckDue = false; });

const place = (roundId: string, playerId: string, over: Partial<PlaceBet> = {}) => k.service.bets.place({ roundId, playerId, betKey: k.id('key'), currency: 'USD', amount: 100n, selection: RED, ...over });
const violates = (rule: string) => ({ code: ErrorCode.RULE_VIOLATION, detail: { rule } });

describe('a bet', () => {
  it('is accepted with its stake reserved, recorded and announced', async () => {
    const { roundId, tableId } = await k.liveRound();
    const p = k.player(1000n);
    k.wallet.realityCheckDue = true;
    const b = await place(roundId, p, { betKey: 'mine', selection: straight(17) });
    expect(b).toEqual({ betId: expect.any(String), betKey: 'mine', roundId, playerId: p, currency: 'USD', amount: 100n, betType: 'straight', selection: { type: 'straight', numbers: [17] }, state: 'ACCEPTED', payout: null, refusal: null, createdAt: expect.any(Date), acceptedAt: expect.any(Date), closedAt: null, replayed: false, realityCheckDue: true });
    expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`)]).toEqual([900n, 100n]);
    expect(await k.liability(roundId)).toBe(3600n);
    expect(await k.events(roundId)).toEqual(['opened', 'bet_accepted']);
    expect((await k.outbox(roundId))[1]).toMatchObject({ topic: 'rgs.bet.placed', partition_key: p, payload: { betId: b.betId, tableId, betType: 'straight', amount: '100', configVersion: 1 } });
    expect(k.wallet.requests.at(-1)).toEqual({ betId: b.betId, roundId, playerId: p, currency: 'USD', amount: 100n, game: 'european-roulette', ttlMs: 7 * 86_400_000 });
  });

  it('is placed once per key, whoever asks and however often', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    const first = await place(roundId, p, { betKey: 'once' });
    expect(await place(roundId, p, { betKey: 'once' })).toEqual({ ...first, replayed: true });
    for (const other of [{ amount: 101n }, { selection: straight(1) }, { currency: 'EUR' }]) await expect(place(roundId, p, { betKey: 'once', ...other })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    const other = k.player();
    expect((await place(roundId, other, { betKey: 'once' })).betId, 'a key belongs to one player').not.toBe(first.betId);
    const second = await k.liveRound();
    expect((await place(second.roundId, p, { betKey: 'once' })).betId, 'and to one round').not.toBe(first.betId);
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(200n);
  });

  it('placed by many callers at once with one key is one bet', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => k.engine().bets.place({ roundId, playerId: p, betKey: 'race', currency: 'USD', amount: 100n, selection: RED })));
    expect(new Set(all.map((b) => b.betId)).size).toBe(1);
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(100n);
    expect(await k.liability(roundId)).toBe(200n);
    expect((await k.events(roundId)).filter((e) => e === 'bet_accepted')).toHaveLength(1);
  });

  it('is replayed after the round was locked, but a new one is refused', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    const b = await place(roundId, p, { betKey: 'early' });
    k.skewMs = 20_000;
    expect(await place(roundId, p, { betKey: 'early' })).toEqual({ ...b, replayed: true });
    await expect(place(roundId, p)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'betting_closed' } });
  });
});

describe('is refused, and nothing is reserved', () => {
  it.each<[string, Partial<PlaceBet>, object]>([
    ['below the minimum', { currency: 'EUR', amount: 9n }, violates('bet_min')], ['above the maximum of its type', { selection: straight(5), amount: 1001n }, violates('bet_max')], ['above the default maximum', { amount: 10_001n }, violates('bet_max')],
    ['in a currency that is not offered', { currency: 'GBP' }, violates('bet_not_offered')], ['that the game does not have', { selection: { type: 'split', numbers: [1, 5] } }, { code: ErrorCode.VALIDATION, detail: { reason: expect.any(String) } }],
    ['with a selection of nothing', { selection: undefined }, { code: ErrorCode.VALIDATION }], ['of zero', { amount: 0n }, { code: ErrorCode.VALIDATION }], ['of less than zero', { amount: -5n }, { code: ErrorCode.VALIDATION }], ['of more than 64 bits', { amount: 1n << 63n }, { code: ErrorCode.VALIDATION }],
    ['with a broken key', { betKey: 'a b' }, { code: ErrorCode.VALIDATION }], ['with a broken currency', { currency: 'usd' }, { code: ErrorCode.VALIDATION }], ['with an amount that is a number', { amount: 5 as never }, { code: ErrorCode.VALIDATION }],
  ])('a bet %s', async (_what, over, error) => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    await expect(place(roundId, p, over)).rejects.toMatchObject(error);
    expect(await k.query('select 1 from bets where round_id = $1', [roundId])).toEqual([]);
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(0n);
  });

  it('an unknown round, and the round of another player', async () => {
    await expect(place('nope', 'p')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    const { roundId } = await k.service.rounds.openInstant({ playerId: k.player(), roundKey: 'r', tableId: 'solo' });
    await expect(place(roundId, k.player())).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('the sum of many bets on one position above the maximum, in whatever order the numbers are given', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    const split = (numbers: number[]) => ({ type: 'split', numbers });
    await place(roundId, p, { amount: 6000n, selection: split([1, 2]) });
    await place(roundId, p, { amount: 4000n, selection: split([2, 1]) });
    await expect(place(roundId, p, { amount: 1n, selection: split([2, 1]) })).rejects.toMatchObject(violates('bet_max'));
    await place(roundId, p, { amount: 1n, selection: split([2, 3]) });
    await place(roundId, k.player(), { amount: 1n, selection: split([1, 2]) });
  });

  it('more bets than one player may have, refused ones included', async () => {
    await k.service.configs.create({ configKey: 'few', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 't', config: { maxBetsPerPlayer: 3, maxBetsPerRound: 5, currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '1', max: '1000' } } } }, game: {} } });
    const { roundId } = await k.liveRound('few');
    const p = k.player(20n);
    await place(roundId, p, { amount: 20n });
    for (let i = 0; i < 2; i++) await expect(place(roundId, p, { amount: 5n })).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await expect(place(roundId, p, { amount: 5n })).rejects.toMatchObject(violates('max_bets_per_player'));
    const other = k.player();
    await place(roundId, other); await place(roundId, other);
    // The two that were refused have given their places in the round back.
    await place(roundId, k.player()); await place(roundId, k.player());
    await expect(place(roundId, k.player())).rejects.toMatchObject(violates('max_bets_per_round'));
  });
});

describe('exposure', () => {
  it('may reach the cap exactly, and nothing above it', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    k.wallet.fund(p, 100_000n, 'EUR');
    await place(roundId, p, { currency: 'USD', amount: 1000n, selection: straight(2) }); // 36 000, but in another currency
    // The cap is 3600 EUR: 99 on a number is 3564, 18 on red is 36.
    await place(roundId, p, { currency: 'EUR', amount: 99n, selection: straight(1) });
    await expect(place(roundId, p, { currency: 'EUR', amount: 19n })).rejects.toMatchObject(violates('exposure_limit'));
    await place(roundId, p, { currency: 'EUR', amount: 18n });
    expect(await k.liability(roundId, 'EUR')).toBe(3600n);
    await expect(place(roundId, k.player(), { currency: 'EUR', amount: 10n })).rejects.toMatchObject(violates('exposure_limit'));
  });
  it('and the places of a round are not used up by players without money', async () => {
    await k.service.configs.create({ configKey: 'small', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 't', config: { maxBetsPerPlayer: 3, maxBetsPerRound: 2, currencies: { USD: { exposureCap: '400', limits: { default: { min: '1', max: '1000' } } } }, game: {} } });
    const { roundId } = await k.liveRound('small');
    for (let i = 0; i < 5; i++) await expect(place(roundId, k.player(1n))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect([await k.liability(roundId), (await k.round(roundId)).bets_count]).toEqual([0n, 0]);
    // Also when the answer to an earlier attempt was lost, and it is not certain yet that nothing is reserved.
    k.wallet.faults.failNext('reserve', 'before', down(ErrorCode.WALLET_UNAVAILABLE));
    const doubtful = k.player(1n);
    await expect(place(roundId, doubtful, { betKey: 'x' })).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE });
    expect((await k.round(roundId)).bets_count, 'as long as it may be accepted it has its place').toBe(1);
    await expect(place(roundId, doubtful, { betKey: 'x' })).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect([await k.liability(roundId), (await k.round(roundId)).bets_count]).toEqual([0n, 0]);
    await place(roundId, k.player()); await place(roundId, k.player());
    await expect(place(roundId, k.player(), { amount: 1n })).rejects.toMatchObject(violates('max_bets_per_round'));
  });
  it('is given back by a bet that the wallet refuses', async () => {
    const { roundId } = await k.liveRound();
    await expect(place(roundId, k.player(5n))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await k.liability(roundId)).toBe(0n);
  });
});

describe('the wallet', () => {
  it('refuses: the answer is final and the same for every retry', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    k.wallet.rules = () => new PlatformError(ErrorCode.RULE_VIOLATION, 'self-excluded', { rule: 'self_exclusion' });
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject(violates('self_exclusion'));
    k.wallet.rules = () => null;
    const calls = k.wallet.calls.length;
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject({ ...violates('self_exclusion'), message: 'self-excluded' });
    expect(k.wallet.calls.length, 'it is not asked again').toBe(calls);
    expect((await k.query('select state, closed_at is not null as closed from bets where round_id = $1', [roundId]))).toEqual([{ state: 'REJECTED', closed: true }]);
    expect(await k.events(roundId)).toEqual(['opened']);
  });

  it.each([ErrorCode.WALLET_UNAVAILABLE, ErrorCode.RULES_UNAVAILABLE, ErrorCode.LEDGER_UNAVAILABLE])('%s: the bet is not accepted, and a retry with the same key finds out', async (code) => {
    for (const at of ['before', 'after'] as const) {
      const { roundId } = await k.liveRound();
      const p = k.player();
      k.wallet.faults.failNext('reserve', at, down(code));
      await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject({ code, detail: { retryable: true } });
      expect(await k.query('select state from bets where round_id = $1', [roundId])).toEqual([{ state: 'PENDING' }]);
      expect(await k.liability(roundId), 'it counts until its fate is known').toBe(200n);
      expect(await place(roundId, p, { betKey: 'x' })).toMatchObject({ state: 'ACCEPTED' });
      expect(k.wallet.balance(`player:${p}:reserved`)).toBe(100n);
      expect(await k.liability(roundId)).toBe(200n);
    }
  });

  it('a refusal after a lost answer is not believed: the stake may be reserved', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    k.wallet.faults.failNext('reserve', 'before', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toThrow();
    k.wallet.rules = () => new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: 'bet_max' });
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject(violates('bet_max'));
    expect(await k.query('select state, due_at is not null as due from bets where round_id = $1', [roundId])).toEqual([{ state: 'CANCELLING', due: true }]);
    expect(await k.liability(roundId)).toBe(0n);
    await expect(place(roundId, p, { betKey: 'x' }), 'the player hears the same').rejects.toMatchObject(violates('bet_max'));
  });

  it('two attempts at once with different answers never leave an accepted bet whose stake was refused', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    let second: Promise<unknown> | undefined;
    // The first attempt has reserved the stake, but not returned; the second is then denied.
    k.wallet.faults.on = async (op, at) => {
      if (op !== 'reserve' || at !== 'after' || second) return;
      const [b] = [...k.wallet.bets.values()].slice(-1);
      k.wallet.bets.delete(b!.betId);
      k.wallet.rules = () => new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: 'loss_limit' });
      second = place(roundId, p, { betKey: 'x' }).catch((e) => e);
      await second;
      k.wallet.bets.set(b!.betId, b!);
    };
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject(violates('loss_limit'));
    expect(await second).toMatchObject(violates('loss_limit'));
    expect(await k.query('select state from bets where round_id = $1', [roundId])).toEqual([{ state: 'CANCELLING' }]);
  });

  it('a defect of the client is an outage, not an acceptance', async () => {
    const { roundId } = await k.liveRound();
    k.wallet.faults.failNext('reserve', 'before', new TypeError('oops'));
    await expect(k.service.placeBet({ roundId, playerId: k.player(), betKey: 'x', currency: 'USD', amount: 1n, selection: RED })).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { retryable: false } });
    expect(await k.query('select state from bets where round_id = $1', [roundId])).toEqual([{ state: 'PENDING' }]);
  });
});

describe('the end of betting', () => {
  it('between storing and accepting: the bet is refused, its stake goes back', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    k.wallet.faults.on = (op, at) => { if (op === 'reserve' && at === 'after') k.skewMs = 20_000; };
    await expect(place(roundId, p, { betKey: 'late' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'betting_closed' } });
    expect(await k.query('select state, accepted_at from bets where round_id = $1', [roundId])).toEqual([{ state: 'CANCELLING', accepted_at: null }]);
    k.wallet.faults.on = undefined;
    await expect(place(roundId, p, { betKey: 'late' })).rejects.toMatchObject({ detail: { reason: 'betting_closed' } });
  });
  it('one millisecond before the deadline a bet is accepted, at the deadline not', async () => {
    const { roundId } = await k.liveRound();
    const closesAt = new Date((await k.service.rounds.get(roundId)).closesAt);
    let at = new Date(closesAt.getTime() - 1);
    const exact = k.engine({ now: () => at });
    const bet = (betKey: string) => exact.bets.place({ roundId, playerId: k.player(), betKey, currency: 'USD', amount: 1n, selection: RED });
    expect((await bet('a')).state).toBe('ACCEPTED');
    at = closesAt;
    await expect(bet('b')).rejects.toMatchObject({ detail: { reason: 'betting_closed' } });
  });
});

describe('reading bets', () => {
  it('only the player of a bet sees it', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    const b = await place(roundId, p);
    const { replayed: _r, realityCheckDue: _c, ...stored } = b;
    expect(await k.service.bets.get(b.betId, p)).toEqual(stored);
    await expect(k.service.bets.get(b.betId, k.player())).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(k.service.bets.get('nope', p)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
  it('the history of a player has pages, newest first, without gaps or repetitions', async () => {
    const p = k.player();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) { const { roundId } = await k.liveRound(); ids.push((await place(roundId, p)).betId); if (i % 2) await place(roundId, k.player()); }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await k.service.bets.history({ playerId: p, limit: 2, ...(cursor ? { cursor } : {}) });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((i) => i.betId));
      cursor = page.next ?? undefined;
    } while (cursor);
    expect(seen).toEqual([...ids].reverse());
    const { items: [newest] } = await k.service.bets.history({ playerId: p });
    expect(newest).toMatchObject({ gameId: 'european-roulette', tableId: expect.any(String), roundState: 'OPEN', results: null, amount: 100n, state: 'ACCEPTED' });
    expect(Object.keys(newest!)).not.toContain('playerId');
    expect(await k.service.bets.history({ playerId: 'nobody' })).toEqual({ items: [], next: null });
    for (const bad of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { cursor: 'x' }, { cursor: '99999999999999999999999' }, { playerId: '' }]) await expect(k.service.bets.history({ playerId: p, ...bad })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
});
