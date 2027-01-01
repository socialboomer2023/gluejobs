/**
 * The game once more, written from its description and not from its code, which it does not import: what each way to draw a round means, and
 * what every kind of bet returns. Slow and plain on purpose: it walks through every case with fractions.
 */
export class Fraction {
  constructor(readonly n: bigint, readonly d: bigint = 1n) {}
  plus(o: Fraction): Fraction { return new Fraction(this.n * o.d + o.n * this.d, this.d * o.d).short(); }
  times(o: Fraction): Fraction { return new Fraction(this.n * o.n, this.d * o.d).short(); }
  short(): Fraction { let [a, b] = [this.n, this.d]; while (b) [a, b] = [b, a % b]; return new Fraction(this.n / a, this.d / a); }
  get text(): string { const s = this.short(); return `${s.n}/${s.d}`; }
  get number(): number { return Number((this.n * 10n ** 15n) / this.d) / 1e15; }
}
export const ORACLE_KINDS = ['number_1', 'number_2', 'number_5', 'number_10', 'coin_flip', 'target_hunt', 'pachinko', 'grand_wheel'];

/** As in a stored configuration. */
export interface RawWheel {
  wheel: string[];
  topSlot: { segments: Record<string, number>; none: number; multipliers: { value: number; weight: number }[] } | null;
  coinFlip: { multipliers: { value: number; weight: number }[] };
  targetHunt: { multipliers: { value: number; count: number }[] };
  pachinko: { slots: (number | string)[]; maxDrops: number };
  grandWheel: { segments: (number | string)[]; maxSpins: number };
  maxMultiplier: number;
}
export interface Case { /** What the bonus or the number pays to one, before the top slot. */ value: number; chance: Fraction; /** The places that were hit one after the other. */ path: number[] }

/** Every way in which a chain of drops or spins can end. In the last one the places that multiply are closed. */
export function chains(places: (number | string)[], most: number): Case[] {
  const found: Case[] = [];
  const go = (left: number, factor: number, chance: Fraction, path: number[]): void => {
    const open = places.map((p, i) => ({ p, i })).filter(({ p }) => left > 1 || typeof p === 'number');
    for (const { p, i } of open) {
      const c = chance.times(new Fraction(1n, BigInt(open.length)));
      if (p === 'double') go(left - 1, factor * 2, c, [...path, i]);
      else if (p === 'triple') go(left - 1, factor * 3, c, [...path, i]);
      else found.push({ value: factor * (p as number), chance: c, path: [...path, i] });
    }
  };
  go(most, 1, new Fraction(1n), []);
  return found;
}

/** What a kind pays once the wheel has stopped there, without the top slot. */
export function casesOf(w: RawWheel, kind: string): Case[] {
  const fixed: Record<string, number> = { number_1: 1, number_2: 2, number_5: 5, number_10: 10 };
  if (kind in fixed) return [{ value: fixed[kind]!, chance: new Fraction(1n), path: [] }];
  if (kind === 'pachinko') return chains(w.pachinko.slots, w.pachinko.maxDrops);
  if (kind === 'grand_wheel') return chains(w.grandWheel.segments, w.grandWheel.maxSpins);
  if (kind === 'target_hunt') {
    const cells = w.targetHunt.multipliers.flatMap((m) => Array.from({ length: m.count }, () => m.value));
    return cells.map((value, i) => ({ value, chance: new Fraction(1n, BigInt(cells.length)), path: [i] }));
  }
  // Red, blue, and the side: every combination by itself.
  const all = w.coinFlip.multipliers.reduce((a, m) => a + m.weight, 0);
  const p = (weight: number) => new Fraction(BigInt(weight), BigInt(all));
  return w.coinFlip.multipliers.flatMap((red) => w.coinFlip.multipliers.flatMap((blue) => [red, blue].map((side) => ({ value: side.value, chance: p(red.weight).times(p(blue.weight)).times(new Fraction(1n, 2n)), path: [] }))));
}
/** By how much the top slot multiplies a kind, and how likely that is. */
export function topSlotCases(w: RawWheel, kind: string): { times: number; chance: Fraction }[] {
  if (!w.topSlot) return [{ times: 1, chance: new Fraction(1n) }];
  const names = BigInt(Object.values(w.topSlot.segments).reduce((a, b) => a + b, 0) + w.topSlot.none);
  const all = BigInt(w.topSlot.multipliers.reduce((a, m) => a + m.weight, 0));
  return w.topSlot.multipliers.flatMap((m) => [...Object.entries(w.topSlot!.segments), ['none', w.topSlot!.none] as const].map(([name, weight]) => ({ times: name === kind ? m.value : 1, chance: new Fraction(BigInt(weight) * BigInt(m.weight), names * all) })));
}

/** What one unit returns on average, when a stake of `stake` can get `cap` at most. */
export function returnOf(w: RawWheel, kind: string, stake = 1n, cap?: bigint): Fraction {
  const gathered = (cases: { key: number; chance: Fraction }[]) => { const m = new Map<number, Fraction>(); for (const c of cases) m.set(c.key, (m.get(c.key) ?? new Fraction(0n)).plus(c.chance)); return m; };
  const values = gathered(casesOf(w, kind).map((c) => ({ key: c.value, chance: c.chance })));
  const times = gathered(topSlotCases(w, kind).map((c) => ({ key: c.times, chance: c.chance })));
  let back = new Fraction(0n);
  let chances = new Fraction(0n);
  for (const [v, p] of values) for (const [t, q] of times) {
    const gets = stake + stake * BigInt(v * t > w.maxMultiplier ? w.maxMultiplier : v * t);
    back = back.plus(p.times(q).times(new Fraction(cap !== undefined && gets > cap ? cap : gets, stake)));
    chances = chances.plus(p.times(q));
  }
  if (chances.text !== '1/1') throw new Error(`the cases of ${kind} add up to ${chances.text}`);
  return back.times(new Fraction(BigInt(w.wheel.filter((s) => s === kind).length), BigInt(w.wheel.length)));
}
