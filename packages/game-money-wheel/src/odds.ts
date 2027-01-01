import type { RtpEntry } from '@gp/game-sdk';
import { FACTORS, cellsOf } from './bonus';
import { KINDS, NUMBERS, isBonus, type BonusKind, type Kind, type Wheel } from './rules';

/** How many of `total` equally likely cases give each multiplier. Exact: weights are whole numbers of any size. */
export interface Distribution { total: bigint; ways: Map<number, bigint> }

const add = (ways: Map<number, bigint>, value: number, n: bigint): void => { ways.set(value, (ways.get(value) ?? 0n) + n); };
function distributionOf(pairs: Iterable<readonly [number, bigint]>): Distribution {
  const ways = new Map<number, bigint>();
  let total = 0n;
  for (const [value, n] of pairs) { add(ways, value, n); total += n; }
  return { total, ways };
}

/** Of up to `times` tries, each on any of the places, the last one only on those that pay. Every try that never happens counts all its cases. */
function triesDistribution(places: readonly (number | keyof typeof FACTORS)[], times: number): Distribution {
  const all = BigInt(places.length);
  const paying = places.filter((p): p is number => typeof p === 'number');
  const pairs: [number, bigint][] = [];
  let open = new Map<number, bigint>([[1, 1n]]);
  for (let i = 1; i <= times; i++) {
    const later = i === times ? 1n : all ** BigInt(times - i - 1) * BigInt(paying.length);
    const next = new Map<number, bigint>();
    for (const [factor, n] of open) for (const p of i === times ? paying : places) {
      if (typeof p === 'number') pairs.push([factor * p, n * later]); else add(next, factor * FACTORS[p], n);
    }
    open = next;
  }
  return distributionOf(pairs);
}

const BONUS_ODDS: Record<BonusKind, (w: Wheel) => Distribution> = {
  coin_flip: (w) => distributionOf(w.coinFlip.multipliers.map((m) => [m.value, BigInt(m.weight)])), // whichever side it is
  target_hunt: (w) => distributionOf(cellsOf(w).map((v) => [v, 1n])),
  pachinko: (w) => triesDistribution(w.pachinko.slots, w.pachinko.maxDrops),
  grand_wheel: (w) => triesDistribution(w.grandWheel.segments, w.grandWheel.maxSpins),
};

/** What the top slot does to a kind: 1 unless it has named that kind. */
function topSlotOdds({ topSlot: t }: Wheel, kind: Kind): Distribution {
  if (t === null) return { total: 1n, ways: new Map([[1, 1n]]) };
  const named = BigInt(t.segments[kind]);
  const names = Object.values(t.segments).reduce((a, n) => a + BigInt(n), BigInt(t.none));
  const multipliers = t.multipliers.reduce((a, m) => a + BigInt(m.weight), 0n);
  return distributionOf([[1, (names - named) * multipliers], ...t.multipliers.map((m): [number, bigint] => [m.value, named * BigInt(m.weight)])]);
}

export interface KindOdds {
  /** Of `segments`, how many are of this kind. */
  count: bigint;
  segments: bigint;
  /** What a bet on it pays to one, once the wheel has stopped there. */
  pays: Distribution;
  /** The most that this can be. */
  most: number;
}
function oddsOf(w: Wheel, kind: Kind): KindOdds {
  const base = isBonus(kind) ? BONUS_ODDS[kind](w) : { total: 1n, ways: new Map([[NUMBERS[kind], 1n]]) };
  const slot = topSlotOdds(w, kind);
  const pays = distributionOf([...base.ways].flatMap(([v, n]) => [...slot.ways].map(([m, k]) => [Math.min(v * m, w.maxMultiplier), n * k] as const)));
  return { count: BigInt(w.wheel.filter((k) => k === kind).length), segments: BigInt(w.wheel.length), pays, most: Math.max(...pays.ways.keys()) };
}

/** A configuration never changes, so its odds are worked out once. */
const known = new WeakMap<Wheel, Map<Kind, KindOdds>>();
export function wheelOdds(w: Wheel): ReadonlyMap<Kind, KindOdds> {
  let odds = known.get(w);
  if (!odds) known.set(w, (odds = new Map(KINDS.map((k) => [k, oddsOf(w, k)]))));
  return odds;
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
const reduced = (returned: bigint, staked: bigint) => { const d = gcd(returned, staked); return { returned: returned / d, staked: staked / d }; };

/** What a stake of `stake` returns when no payout is above `cap`. */
export function wheelCappedReturn(betType: string, stake: bigint, cap: bigint, w: Wheel): { returned: bigint; staked: bigint } {
  const { count, segments, pays } = wheelOdds(w).get(betType as Kind)!;
  let sum = 0n;
  for (const [n, ways] of pays.ways) { const payout = stake * BigInt(n + 1); sum += ways * (payout < cap ? payout : cap); }
  return reduced(count * sum, segments * pays.total * stake);
}

export const wheelRtp = (w: Wheel): RtpEntry[] => KINDS.map((betType) => {
  const { count, segments, pays } = wheelOdds(w).get(betType)!;
  let sum = 0n;
  for (const [n, ways] of pays.ways) sum += ways * BigInt(n + 1);
  return { betType, ...reduced(count * sum, segments * pays.total) };
});
