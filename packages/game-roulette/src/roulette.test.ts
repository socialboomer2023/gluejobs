import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { checkRtp, parseGameConfig, planOf, resolveChecked, type PlacedBet } from '@gp/game-sdk';
import { DEFAULT_PAYOUTS, allSelections, coveredNumbers, europeanRoulette, type RouletteSelection } from './index';

/*
 * The independent implementation. It knows the layout only as lists written with plain arithmetic, in the order of the printed table,
 * and shares nothing with the code under test.
 */
const key = (n: number[]) => [...n].sort((a, b) => a - b).join('-');
const INSIDE: Record<string, Set<string>> = {
  straight: new Set(), split: new Set(['0-1', '0-2', '0-3']), street: new Set(['0-1-2', '0-2-3']), corner: new Set(['0-1-2-3']), six_line: new Set(),
};
for (let n = 0; n <= 36; n++) INSIDE.straight!.add(`${n}`);
for (let n = 1; n <= 36; n++) {
  if (n % 3 !== 0) INSIDE.split!.add(`${n}-${n + 1}`);
  if (n + 3 <= 36) INSIDE.split!.add(`${n}-${n + 3}`);
  if (n % 3 === 1) INSIDE.street!.add(`${n}-${n + 1}-${n + 2}`);
  if (n % 3 !== 0 && n + 4 <= 36) INSIDE.corner!.add(`${n}-${n + 1}-${n + 3}-${n + 4}`);
  if (n % 3 === 1 && n + 5 <= 36) INSIDE.six_line!.add([0, 1, 2, 3, 4, 5].map((i) => n + i).join('-'));
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const OUTSIDE: [object, number[], number][] = [
  ...[1, 2, 3].map((c): [object, number[], number] => [{ type: 'column', index: c }, range(0, 11).map((i) => 3 * i + c), 2]),
  ...[1, 2, 3].map((d): [object, number[], number] => [{ type: 'dozen', index: d }, range(12 * d - 11, 12 * d), 2]),
  [{ type: 'red' }, RED, 1], [{ type: 'black' }, range(1, 36).filter((n) => !RED.includes(n)), 1],
  [{ type: 'odd' }, range(0, 17).map((i) => 2 * i + 1), 1], [{ type: 'even' }, range(1, 18).map((i) => 2 * i), 1], [{ type: 'low' }, range(1, 18), 1], [{ type: 'high' }, range(19, 36), 1],
];
const PROFIT: Record<string, number> = { straight: 35, split: 17, street: 11, corner: 8, six_line: 5 };
const SIZE: Record<string, number> = { straight: 1, split: 2, street: 3, corner: 4, six_line: 6 };
/** Every legal bet: selection, numbers, profit to 1. */
const LEGAL: [object, number[], number][] = [
  ...Object.entries(INSIDE).flatMap(([type, sets]) => [...sets].map((k): [object, number[], number] => [{ type, numbers: k.split('-').map(Number) }, k.split('-').map(Number), PROFIT[type]!])),
  ...OUTSIDE,
];

const config = parseGameConfig(europeanRoulette, { currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '1', max: '1000' } } } }, game: {} });
const check = (selection: unknown) => europeanRoulette.validateBet({ selection, amount: 1n }, config.game);
const placed = (selection: unknown, amount: bigint, betId = 'b'): PlacedBet<RouletteSelection> => {
  const c = check(selection);
  if (!c.ok) throw new Error(`${JSON.stringify(selection)}: ${c.reason}`);
  return { betId, betType: c.betType, amount, selection: c.selection };
};
const plan = planOf(europeanRoulette, 'r', config);
const spin = (bets: PlacedBet<RouletteSelection>[], number: number) => resolveChecked(europeanRoulette, { roundId: 'r', config, bets }, plan, [{ purpose: 'spin', drawSeq: 0, value: number }]);

describe('legal bets, against an independent implementation', () => {
  it('that implementation has the known number of bets', () => {
    expect(Object.values(INSIDE).map((s) => s.size)).toEqual([37, 60, 14, 23, 11]);
    expect(LEGAL).toHaveLength(157);
  });

  it.each(['straight', 'split', 'street', 'corner', 'six_line'])('%s: of all sets of the right size, exactly the legal ones are accepted', (type) => {
    const size = SIZE[type]!;
    const accepted = new Set<string>();
    let tried = 0;
    const walk = (from: number, chosen: number[]): void => {
      if (chosen.length === size) {
        tried++;
        if (check({ type, numbers: chosen }).ok) accepted.add(chosen.join('-'));
        return;
      }
      for (let n = from; n <= 36; n++) walk(n + 1, [...chosen, n]);
    };
    walk(0, []);
    expect(tried).toBe({ 1: 37, 2: 666, 3: 7770, 4: 66_045, 6: 2_324_784 }[size]);
    expect([...accepted].sort()).toEqual([...INSIDE[type]!].sort());
  });

  it('a set of the wrong size is refused, a legal bet of another type included', () => {
    for (const [type, size] of Object.entries(SIZE)) for (const [other, sets] of Object.entries(INSIDE)) if (SIZE[other] !== size) for (const k of sets) expect(check({ type, numbers: k.split('-').map(Number) }).ok).toBe(false);
  });

  it('allSelections lists exactly the legal bets', () => {
    const id = (s: object) => JSON.stringify(s, Object.keys(s).sort());
    expect(allSelections().map(id).sort()).toEqual(LEGAL.map(([s]) => id(s)).sort());
  });

  it.each<[string, unknown]>([
    ['nothing', undefined], ['null', null], ['text', 'red'], ['an unknown type', { type: 'basket' }], ['the type of every object', { type: 'constructor' }], ['no numbers', { type: 'split' }], ['numbers as text', { type: 'straight', numbers: ['5'] }],
    ['37', { type: 'straight', numbers: [37] }], ['-1', { type: 'straight', numbers: [-1] }], ['a fraction', { type: 'straight', numbers: [1.5] }], ['minus zero', { type: 'straight', numbers: [-0] }], ['a number twice', { type: 'split', numbers: [5, 5] }], ['too many numbers', { type: 'split', numbers: Array(10_000).fill(1) }],
    ['column 0', { type: 'column', index: 0 }], ['column 4', { type: 'column', index: 4 }], ['dozen without index', { type: 'dozen' }], ['an unknown key', { type: 'red', numbers: [1] }], ['a payout from the client', { type: 'red', payout: 5 }],
  ])('refuses %s', (_what, selection) => { expect(check(selection)).toEqual({ ok: false, reason: expect.any(String) }); });

  it('the order of the numbers does not matter, neither for the bet nor for its limit', () => {
    fc.assert(fc.property(fc.constantFrom(...LEGAL.filter(([s]) => 'numbers' in s)).chain(([s, n]) => fc.tuple(fc.constant(s), fc.shuffledSubarray(n, { minLength: n.length }))), ([s, numbers]) => {
      expect(check({ ...s, numbers })).toEqual(check(s));
    }));
    const positions = LEGAL.map(([s]) => check(s)).map((c) => (c.ok ? c.position : ''));
    expect(new Set(positions).size, 'no two bets share a position').toBe(157);
  });
});

describe('payouts', () => {
  it('every bet against every pocket, with amounts beyond the range of floats', () => {
    const amount = 9_007_199_254_740_993n; // 2^53 + 1
    for (const [selection, numbers, profit] of LEGAL) {
      const bet = placed(selection, amount);
      expect([...coveredNumbers(bet.selection)].sort((a, b) => a - b), JSON.stringify(selection)).toEqual([...numbers].sort((a, b) => a - b));
      for (let n = 0; n <= 36; n++) {
        const { payouts } = spin([bet], n);
        if (payouts[0]!.payout !== (numbers.includes(n) ? amount + amount * BigInt(profit) : 0n)) expect.fail(`${JSON.stringify(selection)} at ${n}: ${payouts[0]!.payout}`);
      }
    }
  });

  it('every one of the 157 bets returns exactly 36/37 of the stake', () => {
    for (const [selection] of LEGAL) {
      const bet = placed(selection, 1n);
      let returned = 0n;
      for (let n = 0; n <= 36; n++) returned += spin([bet], n).payouts[0]!.payout;
      expect(returned, JSON.stringify(selection)).toBe(36n);
    }
  });

  it('the RTP model says the same, and the house edge is exactly 1/37', () => {
    const report = checkRtp(europeanRoulette, config);
    expect(report.ok).toBe(true);
    expect(report.betTypes.map((b) => b.betType).sort()).toEqual([...new Set(LEGAL.map(([s]) => (s as { type: string }).type))].sort());
    for (const b of report.betTypes) expect(37n * (BigInt(b.staked) - BigInt(b.returned)), b.betType).toBe(BigInt(b.staked));
  });

  it('the model follows the configured payouts, and a generous table is refused by its bounds', () => {
    for (const type of Object.keys(DEFAULT_PAYOUTS)) {
      const more = parseGameConfig(europeanRoulette, { ...config.json, game: { payouts: { [type]: DEFAULT_PAYOUTS[type as keyof typeof DEFAULT_PAYOUTS] + 1 } } });
      const report = checkRtp(europeanRoulette, more);
      expect(report.betTypes.filter((b) => !b.ok).map((b) => b.betType), type).toEqual([type]);
      const bet = LEGAL.find(([s]) => (s as { type: string }).type === type)!;
      const returned = coveredNumbers(placed(bet[0], 1n).selection).size * (bet[2] + 2);
      const entry = report.betTypes.find((b) => b.betType === type)!;
      expect(BigInt(entry.returned) * 37n).toBe(BigInt(returned) * BigInt(entry.staked));
    }
  });

  it('shows number, colour and the rest of the result', () => {
    expect(spin([], 0)).toEqual({ results: { number: 0 }, display: { number: 0, color: 'green' }, payouts: [] });
    for (let n = 1; n <= 36; n++) expect(spin([], n).display.color).toBe(RED.includes(n) ? 'red' : 'black');
  });
});

describe('exposure', () => {
  it('is the worst pocket for the sum of the bets', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom(...LEGAL), fc.bigInt(1n, 10n ** 15n)), { maxLength: 12 }), (bets) => {
      const worst = range(0, 36).map((n) => bets.reduce((a, [[, numbers, profit], amount]) => a + (numbers.includes(n) ? amount * BigInt(profit + 1) : 0n), 0n)).reduce((a, b) => (a > b ? a : b));
      expect(europeanRoulette.maxExposure(bets.map(([[s], amount], i) => placed(s, amount, `b${i}`)), config.game)).toBe(worst);
    }));
  });
  it('of opposite bets is less than their sum, of the same number exactly the sum', () => {
    const red = placed({ type: 'red' }, 10n); const black = placed({ type: 'black' }, 10n); const five = placed({ type: 'straight', numbers: [5] }, 10n);
    expect(europeanRoulette.maxExposure([red, black], config.game)).toBe(20n);
    expect(europeanRoulette.maxExposure([five, five, red], config.game)).toBe(740n);
  });
});

describe('definition', () => {
  it('needs one spin over all 37 pockets', () => { expect(plan).toEqual([{ drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } }]); });
  it('fills in the usual payouts and refuses others that make no sense', () => {
    expect(config.json.game).toEqual({ payouts: { straight: 35, split: 17, street: 11, corner: 8, six_line: 5, column: 2, dozen: 2, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1 } });
    for (const payouts of [{ straight: 35.5 }, { straight: -1 }, { straight: '35' }, { basket: 6 }, { straight: 1001 }]) expect(() => parseGameConfig(europeanRoulette, { ...config.json, game: { payouts } })).toThrow('invalid game configuration');
  });
});
