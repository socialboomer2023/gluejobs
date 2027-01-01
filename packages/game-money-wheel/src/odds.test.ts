import { describe, expect, it } from 'vitest';
import { checkRtp, parseGameConfig } from '@gp/game-sdk';
import { Fraction, ORACLE_KINDS, casesOf, returnOf, type RawWheel } from '../test/oracle';
import { EXAMPLE_WHEEL, KINDS, moneyWheel, wheelCappedReturn, wheelOdds, wheelRtp, type Wheel } from './index';

const raw = (w: Wheel): RawWheel => JSON.parse(JSON.stringify(w)) as RawWheel;
const text = (r: { returned: bigint; staked: bigint }) => new Fraction(r.returned, r.staked).text;
const bps = (r: { returned: bigint; staked: bigint }) => Number((r.returned * 1_000_000n) / r.staked) / 100;

/** Rules that are as different from the example as they can be. */
const VARIANTS: [string, Wheel][] = [
  ['the example', EXAMPLE_WHEEL],
  ['no top slot', { ...EXAMPLE_WHEEL, topSlot: null }],
  ['one drop, one spin', { ...EXAMPLE_WHEEL, pachinko: { ...EXAMPLE_WHEEL.pachinko, maxDrops: 1 }, grandWheel: { ...EXAMPLE_WHEEL.grandWheel, maxSpins: 1 } }],
  ['a low limit for multipliers', { ...EXAMPLE_WHEEL, maxMultiplier: 60 }],
  ['a small wheel with many doubles', {
    ...EXAMPLE_WHEEL, wheel: [...KINDS, 'number_1', 'number_1'], topSlot: { segments: { number_1: 1, number_2: 2, number_5: 3, number_10: 4, coin_flip: 5, target_hunt: 6, pachinko: 7, grand_wheel: 8 }, none: 9, multipliers: [{ value: 1, weight: 7 }, { value: 3, weight: 2 }] },
    coinFlip: { multipliers: [{ value: 2, weight: 1 }] }, targetHunt: { multipliers: [{ value: 9, count: 1 }, { value: 1, count: 2 }] }, pachinko: { slots: [1, 2, 'double', 'double', 'double'], maxDrops: 4 }, grandWheel: { segments: [3, 'double', 'triple', 'triple', 4, 5], maxSpins: 4 },
  }],
];

describe('returns', () => {
  it.each(VARIANTS)('%s: every kind returns exactly what walking through all cases gives', (_name, w) => {
    const model = wheelRtp(w);
    expect(model.map((e) => e.betType)).toEqual(ORACLE_KINDS);
    for (const e of model) expect(text(e), e.betType).toBe(returnOf(raw(w), e.betType).text);
  });
  it('the example, as worked out by a third program in another language', () => {
    expect(Object.fromEntries(wheelRtp(EXAMPLE_WHEEL).map((e) => [e.betType, `${e.returned}/${e.staked}`]))).toEqual({
      number_1: '43211/45000', number_2: '431743/450000', number_5: '43211/45000', number_10: '2591/2700', coin_flip: '25703557/27000000', target_hunt: '4121207/4320000', pachinko: '264095543/276480000', grand_wheel: '346181242667/364904448000',
    });
    expect(Object.fromEntries(wheelRtp(EXAMPLE_WHEEL).map((e) => [e.betType, bps(e)]))).toEqual({ number_1: 9602.44, number_2: 9594.28, number_5: 9602.44, number_10: 9596.29, coin_flip: 9519.83, target_hunt: 9539.83, pachinko: 9552.06, grand_wheel: 9486.9 });
  });
  it('the chances of what a kind pays add up, and are those of every case', () => {
    for (const [name, w] of VARIANTS) for (const [kind, o] of wheelOdds({ ...w, topSlot: null })) {
      const expected = new Map<number, Fraction>();
      for (const c of casesOf(raw(w), kind)) { const v = Math.min(c.value, w.maxMultiplier); expected.set(v, (expected.get(v) ?? new Fraction(0n)).plus(c.chance)); }
      expect([...o.pays.ways.values()].reduce((a, b) => a + b, 0n), `${name} ${kind}`).toBe(o.pays.total);
      expect(Object.fromEntries([...o.pays.ways].map(([v, n]) => [v, new Fraction(n, o.pays.total).text])), `${name} ${kind}`).toEqual(Object.fromEntries([...expected].map(([v, f]) => [v, f.text])));
      expect(o.most).toBe(Math.max(...expected.keys()));
    }
  });
  it.each(VARIANTS)('%s: with a most that can be won, the return falls with the stake, and is exact', (_name, w) => {
    for (const kind of KINDS) {
      let before: Fraction | undefined;
      for (const stake of [1n, 7n, 100n, 333n, 5_000n]) {
        const r = wheelCappedReturn(kind, stake, 10_000n, w);
        expect(text(r), `${kind} at ${stake}`).toBe(returnOf(raw(w), kind, stake, 10_000n).text);
        const now = new Fraction(r.returned, r.staked);
        if (before) expect(now.n * before.d <= before.n * now.d, `${kind} at ${stake}`).toBe(true);
        before = now;
      }
      expect(text(wheelCappedReturn(kind, 1n, 10n ** 12n, w)), 'never reached').toBe(text(wheelRtp(w).find((e) => e.betType === kind)!));
    }
  });
});

describe('the bounds of a configuration', () => {
  const config = (game: object, o: { min?: number; max?: number; maxWin?: string; most?: string } = {}) => parseGameConfig(moneyWheel, { rtpBounds: { minBps: o.min ?? 9_400, maxBps: o.max ?? 9_700 }, currencies: { USD: { exposureCap: '100000000000', ...(o.maxWin ? { maxWin: o.maxWin } : {}), limits: { default: { min: '10', max: o.most ?? '10000' } } } }, game });
  const ok = (...a: Parameters<typeof config>) => checkRtp(moneyWheel, config(...a));
  it('the example fits between 94 and 97 %, and each kind is judged by itself', () => {
    expect(ok(EXAMPLE_WHEEL)).toMatchObject({ ok: true });
    expect(ok(EXAMPLE_WHEEL, { min: 9_487 }).betTypes.filter((b) => !b.ok).map((b) => b.betType)).toEqual(['grand_wheel']);
    expect(ok({ ...EXAMPLE_WHEEL, topSlot: null }).betTypes.filter((b) => b.ok)).toEqual([]);
  });
  it('a most that can be won is part of it: at the highest stake', () => {
    const r = ok(EXAMPLE_WHEEL, { maxWin: '1000000' });
    const grand = r.betTypes.find((b) => b.betType === 'grand_wheel')!;
    expect(grand).toMatchObject({ ok: false, lowest: { currency: 'USD', stake: '10000' } });
    expect(new Fraction(BigInt(grand.lowest!.returned), BigInt(grand.lowest!.staked)).text).toBe(returnOf(raw(EXAMPLE_WHEEL), 'grand_wheel', 10_000n, 1_000_000n).text);
    expect(ok(EXAMPLE_WHEEL, { maxWin: '100000000' }).ok).toBe(true);
  });
});
