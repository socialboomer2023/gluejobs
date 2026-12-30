import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, PlatformError, type DrawSpec } from '@gp/contracts';
import * as sdk from './index';
import { GameContractError, GameRegistry, checkRtp, parseGameConfig, planOf, resolveChecked, type AnyGame, type Outcome } from './index';
import { COIN_CONFIG, coinFlip } from './coin-flip';

const violation = (path: string) => (e: unknown) => {
  expect(e).toBeInstanceOf(PlatformError);
  expect(e).toMatchObject({ code: ErrorCode.VALIDATION });
  expect(JSON.stringify((e as PlatformError).detail), 'the place of the fault').toContain(path);
};
const refused = (raw: unknown, path: string) => { let e: unknown; try { parseGameConfig(coinFlip, raw); } catch (x) { e = x; } violation(path)(e); };
const usd = COIN_CONFIG.currencies.USD;

describe('configuration', () => {
  it('fills in the defaults, keeps amounts exact and survives storage', () => {
    const c = parseGameConfig(coinFlip, { currencies: { USD: { exposureCap: '9007199254740993', limits: { default: { min: '1', max: '9007199254740993' } } } }, game: { profitPercent: 95 } });
    expect(c.json).toMatchObject({ rtpBounds: { minBps: 8500, maxBps: 9900 }, maxBetsPerPlayer: 100, maxBetsPerRound: 10_000 });
    expect(c.exposureCap('USD')).toBe(9_007_199_254_740_993n);
    expect(c.limits('USD', 'single')).toEqual({ min: 1n, max: 9_007_199_254_740_993n });
    expect(parseGameConfig(coinFlip, JSON.parse(JSON.stringify(c.json))).json).toEqual(c.json);
  });

  it('takes the limits of the bet type before the default, and offers nothing that is not configured', () => {
    const c = parseGameConfig(coinFlip, { ...COIN_CONFIG, currencies: { USD: { exposureCap: '1000', limits: { default: { min: '1', max: '10' }, double: { min: '2', max: '5' } } }, EUR: { exposureCap: '1000', limits: { single: { min: '3', max: '4' } } } } });
    expect(c.limits('USD', 'single')).toEqual({ min: 1n, max: 10n });
    expect(c.limits('USD', 'double')).toEqual({ min: 2n, max: 5n });
    expect(c.limits('EUR', 'double')).toBeNull();
    expect(c.limits('GBP', 'single')).toBeNull();
    expect(c.exposureCap('GBP')).toBeNull();
    // Keys that every object has are not configured either.
    expect([c.limits('constructor', 'single'), c.limits('USD', 'constructor'), c.exposureCap('toString')]).toEqual([null, { min: 1n, max: 10n }, null]);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['an unknown key', { extra: 1 }, 'extra'], ['no currency', { currencies: {} }, 'currencies'], ['an invalid currency', { currencies: { usd: usd } }, 'currencies'],
    ['no limits', { currencies: { USD: { exposureCap: '1', limits: {} } } }, 'limits'], ['a number for an amount', { currencies: { USD: { ...usd, exposureCap: 5 } } }, 'exposureCap'],
    ['a fraction', { currencies: { USD: { ...usd, exposureCap: '5.5' } } }, 'exposureCap'], ['a cap of zero', { currencies: { USD: { ...usd, exposureCap: '0' } } }, 'exposureCap'],
    ['a cap beyond 64 bits', { currencies: { USD: { ...usd, exposureCap: '9223372036854775808' } } }, 'exposureCap'],
    ['a minimum above the maximum', { currencies: { USD: { ...usd, limits: { default: { min: '11', max: '10' } } } } }, 'limits'],
    ['limits for a bet the game does not have', { currencies: { USD: { ...usd, limits: { default: { min: '1', max: '10' }, tripel: { min: '1', max: '10' } } } } }, 'tripel'],
    ['a percentage as text', { game: { profitPercent: '95' } }, 'profitPercent'], ['an unknown key of the game', { game: { profitPercent: 95, x: 1 } }, 'x'], ['no game part', { game: undefined }, 'game'],
    ['no bets per player', { maxBetsPerPlayer: 0 }, 'maxBetsPerPlayer'], ['too many bets per round', { maxBetsPerRound: 100_001 }, 'maxBetsPerRound'],
    ['bounds upside down', { rtpBounds: { minBps: 9900, maxBps: 9900 } }, 'rtpBounds'], ['a ceiling above 100 %', { rtpBounds: { minBps: 8500, maxBps: 10_001 } }, 'maxBps'],
  ])('refuses %s', (_what, change, path) => refused({ ...COIN_CONFIG, ...change }, path));

  it.each([null, 'x', [], 5, undefined])('refuses %j', (raw) => refused(raw, 'issues'));
});

describe('theoretical RTP', () => {
  const report = (profitPercent: number, minBps: number, maxBps: number) => checkRtp(coinFlip, parseGameConfig(coinFlip, { ...COIN_CONFIG, rtpBounds: { minBps, maxBps }, game: { profitPercent } }));
  it('is an exact fraction per bet type', () => {
    expect(report(95, 8500, 9900)).toEqual({ ok: true, minBps: 8500, maxBps: 9900, betTypes: [{ betType: 'single', returned: '195', staked: '200', ok: true }, { betType: 'double', returned: '38025', staked: '40000', ok: true }] });
  });
  it('the bounds belong to the allowed range, one basis point beyond does not', () => {
    // single 97.5 %, double 95.0625 %
    expect(report(95, 8500, 9750).ok).toBe(true);
    expect(report(95, 8500, 9749).betTypes.map((b) => b.ok)).toEqual([false, true]);
    expect(report(95, 9506, 9900).ok).toBe(true);
    expect(report(95, 9507, 9900).betTypes.map((b) => b.ok)).toEqual([true, false]);
    expect(report(95, 9507, 9900).ok).toBe(false);
  });
  it.each<[string, unknown]>([['nothing', []], ['a stake of zero', [{ betType: 'single', returned: 1n, staked: 0n }]], ['a negative return', [{ betType: 'single', returned: -1n, staked: 1n }]], ['a type twice', [{ betType: 'a', returned: 1n, staked: 1n }, { betType: 'a', returned: 1n, staked: 1n }]]])('refuses a model with %s', (_what, model) => {
    expect(() => checkRtp({ ...coinFlip, rtpModel: () => model } as AnyGame, parseGameConfig(coinFlip, COIN_CONFIG))).toThrow(GameContractError);
  });
});

describe('plan', () => {
  const config = parseGameConfig(coinFlip, COIN_CONFIG);
  it('numbers draws of the same purpose, as the draw service does', () => {
    expect(planOf(coinFlip, 'r1', config).map((p) => [p.spec.purpose, p.drawSeq])).toEqual([['flip', 0], ['flip', 1]]);
  });
  it.each<[string, unknown]>([['nothing', []], ['a broken spec', [{ kind: 'int', purpose: 'x', min: 5, max: 1 }]], ['too many draws', Array.from({ length: 101 }, () => ({ kind: 'int', purpose: 'x', min: 0, max: 1 }))]])('refuses a plan with %s', (_what, plan) => {
    expect(() => planOf({ ...coinFlip, plan: () => plan as DrawSpec[] }, 'r1', config)).toThrow(GameContractError);
  });
});

describe('resolveChecked', () => {
  const config = parseGameConfig(coinFlip, COIN_CONFIG);
  const plan = planOf(coinFlip, 'r1', config);
  const bets = [
    { betId: 'a', betType: 'single', amount: 100n, selection: { type: 'single' as const, side: 'heads' as const } }, { betId: 'b', betType: 'double', amount: 7n, selection: { type: 'double' as const, side: 'heads' as const } },
    { betId: 'c', betType: 'single', amount: 100n, selection: { type: 'single' as const, side: 'tails' as const } },
  ];
  const draws = (a: unknown, b: unknown) => [{ purpose: 'flip', drawSeq: 0, value: a as number }, { purpose: 'flip', drawSeq: 1, value: b as number }];
  const run = (over: Partial<AnyGame> = {}, d = draws(0, 0)) => resolveChecked({ ...coinFlip, ...over } as AnyGame, { roundId: 'r1', config, bets }, plan, d);

  it('pays the coin', () => {
    expect(run()).toEqual({ results: { flips: ['heads', 'heads'] }, display: { title: 'heads, heads' }, payouts: [{ betId: 'a', payout: 195n }, { betId: 'b', payout: 26n }, { betId: 'c', payout: 0n }] });
    expect(run({}, draws(0, 1)).payouts.map((p) => p.payout)).toEqual([195n, 0n, 0n]);
    expect(run({}, draws(1, 0)).payouts.map((p) => p.payout)).toEqual([0n, 0n, 195n]);
  });
  it.each<[string, ReturnType<typeof draws>]>([
    ['one too few', draws(0, 0).slice(1)], ['one too many', [...draws(0, 0), ...draws(0, 0)]], ['in another order', draws(0, 0).reverse()], ['with another purpose', draws(0, 0).map((d) => ({ ...d, purpose: 'x' }))],
    ['outside the range', draws(0, 2)], ['not a number', draws('0', 0)], ['missing', draws(undefined, 0)],
  ])('refuses draws %s', (_what, d) => { expect(() => run({}, d)).toThrow(GameContractError); });

  const answer = (payouts: unknown, results: unknown = {}, display: unknown = {}) => ({ resolve: () => ({ results, display, payouts }) as Outcome });
  const zero = bets.map(({ betId }) => ({ betId, payout: 0n }));
  it.each<[string, Partial<AnyGame>]>([
    ['omits a bet', answer(zero.slice(1))], ['pays a bet twice', answer([...zero, zero[0]])], ['pays one twice instead of another', answer([zero[0], zero[0], zero[1]])], ['pays an unknown bet', answer([...zero.slice(1), { betId: 'x', payout: 0n }])],
    ['pays a negative amount', answer([{ betId: 'a', payout: -1n }, ...zero.slice(1)])], ['pays a number', answer([{ betId: 'a', payout: 1 }, ...zero.slice(1)])],
    ['pays more than the worst case it declared', answer([{ betId: 'a', payout: 196n }, ...zero.slice(1)])], ['returns results that are not data', answer(zero, { at: new Date() })], ['returns a list for results', answer(zero, [])],
    ['returns a bigint for display', answer(zero, {}, { n: 1n })], ['returns nothing', { resolve: () => undefined as unknown as Outcome }],
    ['answers differently the second time', (() => { let n = 0; return { resolve: () => ({ results: { n: n++ }, display: {}, payouts: zero }) }; })()],
  ])('refuses a game that %s', (_what, over) => { expect(() => run(over)).toThrow(GameContractError); });
  it('accepts exactly the declared worst case', () => { expect(run(answer([{ betId: 'a', payout: 195n }, ...zero.slice(1)])).payouts[0]!.payout).toBe(195n); });
  it('returns the payouts in the order of the bets', () => { expect(run(answer([...zero].reverse())).payouts.map((p) => p.betId)).toEqual(['a', 'b', 'c']); });
});

describe('GameRegistry', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const real = { ...coinFlip, testOnly: undefined };
  it('finds a game by id and exact version', () => {
    const g = new GameRegistry([real, { ...real, version: '1.1.0' }]);
    expect(g.get('coin-flip', '1.1.0').version).toBe('1.1.0');
    for (const [id, v] of [['coin-flip', '1.2.0'], ['other', '1.0.0'], ['constructor', '1.0.0']] as const) expect(() => g.get(id, v)).toThrow(expect.objectContaining({ code: ErrorCode.NOT_FOUND }));
    expect(g.has('coin-flip', '1.0.0')).toBe(true);
    expect(g.has('coin-flip', '9.0.0')).toBe(false);
  });
  it('refuses two games under one name, and names that do not fit', () => {
    expect(() => new GameRegistry([real, real])).toThrow('twice');
    for (const bad of [{ id: 'Coin' }, { version: '1' }, { rulesVersion: '' }]) expect(() => new GameRegistry([{ ...real, ...bad }])).toThrow('invalid');
  });
  it('takes test games only when told to, and never outside tests', () => {
    expect(() => new GameRegistry([coinFlip])).toThrow('test');
    expect(new GameRegistry([coinFlip], { allowTestGames: true }).has('coin-flip', '1.0.0')).toBe(true);
    for (const env of ['production', 'prod', 'Test', '']) { vi.stubEnv('NODE_ENV', env); expect(() => new GameRegistry([coinFlip], { allowTestGames: true }), env).toThrow('test'); }
  });
  it('the package does not export the test game', () => { expect(Object.values(sdk)).not.toContain(coinFlip); });
});
