import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ErrorCode } from '@gp/contracts';
import { GameContractError, MAX_WAIT_MS, checkRtp, parseGameConfig, planOf, resolveChecked, secondStage, showTime, worstCase, type GameDefinition, type PaidBet, type PlanDraw, type SecondStage } from './index';

interface Config { waitMs: number }
type Game = GameDefinition<Config, unknown>;
const stage: SecondStage<Config> = {
  after: ({ config }, draws) => (draws[0]!.value === 2 ? { results: { first: 2 }, display: {}, plan: [{ kind: 'int', purpose: 'times', min: 1, max: 5 }], waitMs: config.waitMs } : null),
  maxWaitMs: (c) => c.waitMs,
};
/** 0 and 1 pay nothing; 2 leads to a second draw, which pays 1 to 5 times the stake. */
const two: Game = {
  id: 'two-stages', version: '1.0.0', rulesVersion: 'test', kind: 'shared-round', testOnly: true,
  configSchema: z.object({ waitMs: z.number().int() }).strict(),
  validateBet: () => ({ ok: true, betType: 'any', position: 'any', selection: {} }),
  plan: () => [{ kind: 'int', purpose: 'first', min: 0, max: 2 }],
  resolve: ({ bets }, d) => ({ results: { first: d[0]!.value as number, times: (d[1]?.value as number) ?? null }, display: {}, payouts: bets.map((b) => ({ betId: b.betId, payout: b.amount * BigInt((d[1]?.value as number) ?? 0) })) }),
  maxExposure: (bets) => bets.reduce((a, b) => a + b.amount * 5n, 0n),
  rtpModel: () => [{ betType: 'any', returned: 15n, staked: 15n }],
  bonus: stage,
  showMs: (r) => (r.times === null ? 10 : 20),
  cappedReturn: (_t, stake, cap) => ({ returned: [1n, 2n, 3n, 4n, 5n].reduce((a, n) => a + (stake * n < cap ? stake * n : cap), 0n), staked: stake * 15n }),
};
const usd = { exposureCap: '10000', limits: { default: { min: '1', max: '100' } } };
const configOf = (game: Game, currency: object = usd, waitMs = 5) => parseGameConfig(game, { currencies: { USD: currency, EUR: usd }, game: { waitMs } });
const config = configOf(two);
const plan = planOf(two, 'r', config);
const first = (v: number): PlanDraw => ({ purpose: 'first', drawSeq: 0, value: v });
const times = (v: number): PlanDraw => ({ purpose: 'times', drawSeq: 0, value: v });
const bet = (betId: string, amount = 10n, player = 'p', currency = 'USD'): PaidBet => ({ betId, betType: 'any', amount, selection: {}, payee: { player, currency } });
const run = (draws: PlanDraw[], o: { game?: Game; bets?: PaidBet[]; config?: typeof config } = {}) => resolveChecked(o.game ?? two, { roundId: 'r', config: o.config ?? config, bets: o.bets ?? [bet('a')] }, plan, draws);
const broken = (change: Partial<SecondStage<Config>>): Game => ({ ...two, bonus: { ...stage, ...change } });
const after = (x: object): Game => broken({ after: (r, d) => { const s = stage.after(r, d); return s && { ...s, ...x }; } });

describe('a round that is decided in two stages', () => {
  it('says after the first draws whether there are more, which ones, and when', () => {
    expect(secondStage(two, 'r', config, plan, [first(0)])).toBeNull();
    expect(secondStage(two, 'r', config, plan, [first(2)])).toEqual({ results: { first: 2 }, display: {}, waitMs: 5, plan: [{ spec: { kind: 'int', purpose: 'times', min: 1, max: 5 }, drawSeq: 0 }] });
    const { bonus: _none, ...one } = two;
    expect(secondStage(one, 'r', config, plan, [first(2)])).toBeNull();
  });
  it('is resolved with the draws of both, and with no others', () => {
    expect(run([first(1)])).toEqual({ results: { first: 1, times: null }, display: {}, payouts: [{ betId: 'a', payout: 0n }] });
    expect(run([first(2), times(4)]).payouts).toEqual([{ betId: 'a', payout: 40n }]);
    for (const wrong of [[first(2)], [first(1), times(4)], [times(4), first(2)], [first(2), times(6)], [first(2), times(4), times(4)], [first(2), { ...times(4), drawSeq: 1 }], [first(3), times(4)], []]) expect(() => run(wrong), JSON.stringify(wrong)).toThrow(GameContractError);
  });
  let n = 0;
  it.each<[string, Game, string]>([
    ['has no draws', after({ plan: [] }), 'a plan needs'], ['has a broken draw', after({ plan: [{ kind: 'int', purpose: 'times', min: 5, max: 1 }] }), 'invalid'],
    ['uses a name of the first one again', after({ plan: [{ kind: 'int', purpose: 'first', min: 0, max: 1 }] }), 'name of the first'], ['tells amounts', after({ results: { n: 1n } }), 'malformed'], ['tells a list', after({ display: [] }), 'malformed'],
    ['waits for less than nothing', after({ waitMs: -1 }), 'wait'], ['waits for half a millisecond', after({ waitMs: 0.5 }), 'wait'], ['waits longer than it said', after({ waitMs: 6 }), 'wait'],
    ['waits too long', broken({ after: () => ({ results: {}, display: {}, plan: [{ kind: 'int', purpose: 'times', min: 1, max: 5 }], waitMs: MAX_WAIT_MS + 1 }), maxWaitMs: () => MAX_WAIT_MS + 1 }), 'wait'],
    ['is another one when asked again', broken({ after: (r, d) => ({ ...stage.after(r, d)!, results: { n: n++ } }) }), 'differs'],
  ])('refuses a second stage that %s', (_what, game, message) => {
    expect(() => secondStage(game, 'r', config, plan, [first(2)])).toThrow(GameContractError);
    expect(() => secondStage(game, 'r', config, plan, [first(2)])).toThrow(message);
    expect(() => run([first(2), times(4)], { game })).toThrow(GameContractError);
  });
  it('first draws that are not those of the plan lead nowhere', () => { expect(() => secondStage(two, 'r', config, plan, [first(5)])).toThrow('not those of the plan'); });
  it('takes as long to be shown as the game says, within reason', () => {
    expect([showTime(two, config, { times: null }), showTime(two, config, { times: 3 }), showTime({ ...two, showMs: undefined } as unknown as Game, config, {})]).toEqual([10, 20, 0]);
    for (const bad of [-1, 1.5, NaN, MAX_WAIT_MS * 10 + 1]) expect(() => showTime({ ...two, showMs: () => bad }, config, {}), String(bad)).toThrow(GameContractError);
  });
});

describe('the most that one player can win in a round', () => {
  const limited = configOf(two, { ...usd, maxWin: '200' });
  const paid = (bets: PaidBet[], t = 5) => run([first(2), times(t)], { bets, config: limited }).payouts;
  it('holds for the sum of the bets, in their order, and says what each would have got', () => {
    expect(paid([bet('a', 30n), bet('b', 10n), bet('c', 7n)])).toEqual([{ betId: 'a', payout: 150n }, { betId: 'b', payout: 50n }, { betId: 'c', payout: 0n, full: 35n }]);
    expect(paid([bet('a', 30n), bet('b', 11n), bet('c', 7n)])).toEqual([{ betId: 'a', payout: 150n }, { betId: 'b', payout: 50n, full: 55n }, { betId: 'c', payout: 0n, full: 35n }]);
    expect(paid([bet('a', 41n)])).toEqual([{ betId: 'a', payout: 200n, full: 205n }]);
    expect(paid([bet('a', 40n)]), 'exactly the most').toEqual([{ betId: 'a', payout: 200n }]);
  });
  it('is for each player and currency by itself', () => {
    expect(paid([bet('a', 100n), bet('b', 100n, 'q'), bet('c', 100n, 'p', 'EUR'), bet('d', 1n)]).map((p) => p.payout)).toEqual([200n, 200n, 500n, 0n]);
  });
  it('also where both currencies have one', () => {
    const both = parseGameConfig(two, { currencies: { USD: { ...usd, maxWin: '200' }, EUR: { ...usd, maxWin: '300' } }, game: { waitMs: 5 } });
    expect(run([first(2), times(5)], { config: both, bets: [bet('a', 100n), bet('b', 100n, 'p', 'EUR')] }).payouts.map((p) => p.payout)).toEqual([200n, 300n]);
  });
  it('needs to know whose bet it is, where there is such a limit', () => {
    const { payee: _nobody, ...anonymous } = bet('a');
    expect(() => paid([anonymous])).toThrow('whose');
    expect(run([first(2), times(1)], { bets: [anonymous] }).payouts).toEqual([{ betId: 'a', payout: 10n }]);
  });
  it('is the worst case of a bet, if that is less than what the game says', () => {
    expect([worstCase(two, limited, bet('a', 40n), 'USD'), worstCase(two, limited, bet('a', 41n), 'USD'), worstCase(two, limited, bet('a', 41n), 'EUR')]).toEqual([200n, 200n, 205n]);
  });
  it('lowers the return of the highest stake, which has to reach the floor too', () => {
    // At 100: 100 + 200 + 200 + 200 + 200 of 1500.
    expect(checkRtp(two, { ...limited, rtpBounds: { minBps: 6000, maxBps: 10_000 } }).betTypes).toEqual([{ betType: 'any', returned: '15', staked: '15', ok: true, lowest: { currency: 'USD', stake: '100', returned: '900', staked: '1500' } }]);
    expect(checkRtp(two, { ...limited, rtpBounds: { minBps: 6001, maxBps: 10_000 } }).ok).toBe(false);
    expect(checkRtp(two, { ...config, rtpBounds: { minBps: 6001, maxBps: 10_000 } })).toMatchObject({ ok: true, betTypes: [{ ok: true }] });
  });
  it.each<[string, Game, string]>([
    ['for a game that cannot say what it does to the return', { ...two, cappedReturn: undefined } as unknown as Game, '200'], ['above what the table can pay', two, '10001'], ['below twice the highest stake', two, '199'], ['of nothing', two, '0'],
  ])('is refused %s', (_what, game, maxWin) => {
    let e: any; try { configOf(game, { ...usd, maxWin }); } catch (x) { e = x; }
    expect(e).toMatchObject({ code: ErrorCode.VALIDATION });
    expect(JSON.stringify(e.detail)).toContain('maxWin');
  });
  it('is kept with the configuration, and is not there unless it was named', () => {
    expect([limited.maxWin('USD'), limited.maxWin('EUR'), limited.maxWin('GBP')]).toEqual([200n, null, null]);
    expect(configOf(two, JSON.parse(JSON.stringify((limited.json.currencies as any).USD))).json).toEqual(limited.json);
    expect(JSON.stringify(config.json)).not.toContain('maxWin');
  });
});
