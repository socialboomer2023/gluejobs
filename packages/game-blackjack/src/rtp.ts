/**
 * What a set of rules returns, worked out without the code that plays: from the number of cards of each value, by enumeration.
 *
 * The player is the best one who looks only at the own hand and the dealer's card: no counting, no look at other hands, no insurance. In
 * detail: every dealer hand that the finite shoe allows, with its probability for the cards that remain; for each player hand, by its
 * cards and not only by its total, the decision with the highest expectation. After a split each hand follows one strategy that knows the
 * pair, the own cards and the dealer's card, and pairs are split again as far as the rules allow. For this strategy the expectation is
 * exact, up to the rounding of floating point numbers (below 1e-12), which decide nothing but whether a configuration is accepted.
 *
 * It holds for a round at a random place of a shuffled shoe. With a cut card, where the last round begins depends on the cards before it:
 * the known "cut card effect", some hundredths of a percent, is not in it.
 */
import type { RtpEntry } from '@gp/game-sdk';
import type { Rules } from './rules';

/** Number of cards of each value 1 to 10; at 0 their sum. */
type Counts = number[];
/** Expected result and expected stakes, in units of the first stake. */
type Value = readonly [ev: number, staked: number];
export type Decision = 'stand' | 'hit' | 'double' | 'split' | 'surrender';

const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const fullShoe = (decks: number): Counts => [52 * decks, ...VALUES.map((v) => (v === 10 ? 16 : 4) * decks)];
const without = (c: Counts, v: number): Counts => { const r = c.slice(); r[v]!--; r[0]!--; return r; };
const plus = (a: Value, b: Value, w: number): Value => [a[0] + w * b[0], a[1] + w * b[1]];
const times = (a: Value, f: number): Value => [a[0] * f, a[1] * f];
const minus = (a: Value, b: Value): Value => [a[0] - b[0], a[1] - b[1]];
const NOTHING: Value = [0, 0];
const best = (hard: number, ace: boolean): number => (ace && hard <= 11 ? hard + 10 : hard);

// ---- the dealer ----

const BUST = 22;
const NATURAL = 23;
/**
 * The dealer's hands by their cards in ascending order, whatever the order in which they came, as a tree in one array: hands that begin
 * with the same cards share the way there. Node after node: depth, value of the card, how many of this value came before it, where to go
 * on when there is no such card left, and then the number of orders that end here for each end.
 */
const NODE = 4 + 7;
const treeOf = new Map<string, Int32Array>();
function dealerTree(up: number, hitsSoft17: boolean): Int32Array {
  const name = `${up} ${hitsSoft17}`;
  const made = treeOf.get(name);
  if (made) return made;
  interface Node { ways: number[]; next: Map<number, Node> }
  const node = (): Node => ({ ways: new Array<number>(7).fill(0), next: new Map() });
  const root = node();
  const walk = (hard: number, ace: boolean, drawn: number[]) => {
    const total = best(hard, ace);
    const natural = drawn.length === 1 && total === 21;
    if (drawn.length > 0 && (natural || total > 17 || (total === 17 && !(hitsSoft17 && total !== hard)))) {
      let at = root;
      for (const v of [...drawn].sort((x, y) => x - y)) { if (!at.next.has(v)) at.next.set(v, node()); at = at.next.get(v)!; }
      at.ways[(natural ? NATURAL : Math.min(total, BUST)) - 17]!++;
      return;
    }
    for (const v of VALUES) walk(hard + v, ace || v === 1, [...drawn, v]);
  };
  walk(up, up === 1, []);
  const flat: number[] = [];
  const write = (n: Node, depth: number, before: number, last: number) => {
    for (const [v, child] of n.next) {
      const at = flat.length;
      const same = v === last ? before + 1 : 0;
      flat.push(depth, v, same, 0, ...child.ways);
      write(child, depth + 1, same, v);
      flat[at + 3] = flat.length;
    }
  };
  write(root, 0, 0, 0);
  const tree = Int32Array.from(flat);
  treeOf.set(name, tree);
  return tree;
}

const chances = new Float64Array(40);
/** Probability of each end, 17 to NATURAL, when the open card is gone from `c` already. */
function dealerEnds(tree: Int32Array, c: Counts): Float64Array {
  const ends = new Float64Array(24);
  chances[0] = 1;
  const all = c[0]!;
  for (let i = 0; i < tree.length;) {
    const depth = tree[i]!;
    const there = c[tree[i + 1]!]! - tree[i + 2]!;
    if (there <= 0) { i = tree[i + 3]!; continue; }
    const p = (chances[depth]! * there) / (all - depth);
    chances[depth + 1] = p;
    for (let e = 0; e < 7; e++) { const ways = tree[i + 4 + e]!; if (ways !== 0) ends[17 + e]! += ways * p; }
    i += NODE;
  }
  return ends;
}

// ---- the player ----

/**
 * Every set of cards has a number, the sum of the weights of its cards: one digit per value, each with room for the most cards of that
 * value that a seat can hold.
 */
const WEIGHT = (() => { const w = [0]; let n = 1; for (const [i, room] of [26, 16, 12, 11, 10, 9, 9, 8, 8, 9].entries()) { w[i + 1] = n; n *= room; } return w; })();
const keyOf = (cards: readonly number[]): number => cards.reduce((k, v) => k + WEIGHT[v]!, 0);

/** How a hand may be played, and what has been decided for it so far. `strategy` is filled while the full shoe is looked at. */
interface Situation {
  strategy: Map<number, Decision>;
  /** Null: the first hand. Otherwise the value of the pair that was split. */
  pair: number | null;
  values: Map<number, Value>;
}
/** A hand of cards, as far as its value depends on it. */
interface Hand { key: number; hard: number; ace: boolean; size: number }
const add = (h: Hand, v: number): Hand => ({ key: h.key + WEIGHT[v]!, hard: h.hard + v, ace: h.ace || v === 1, size: h.size + 1 });
const handOf = (...cards: number[]): Hand => cards.reduce(add, { key: 0, hard: 0, ace: false, size: 0 });

class Analysis {
  private readonly dealer: Int32Array;
  private readonly ends = new Map<number, Float64Array>();
  /** The value of the hole card that would make a blackjack, or 0. */
  private readonly danger: number;
  /**
   * Whether the player's decisions count only when the dealer has no blackjack: because the dealer has looked, or because a blackjack
   * takes no more than the first stake, whatever the player does.
   */
  readonly safe: boolean;
  /** The cards that the player does not know, at this point of the calculation, and the number of those that have left it. */
  private readonly unknown: Counts;
  private gone = 0;
  readonly first: Situation = { strategy: new Map(), pair: null, values: new Map() };
  readonly afterSplit = new Map<number, Situation>();

  constructor(private readonly r: Rules, up: number, shoe: Counts) {
    this.dealer = dealerTree(up, r.dealerHitsSoft17);
    this.danger = up === 1 ? 10 : up === 10 ? 1 : 0;
    this.safe = r.dealerPeek || r.lostToDealerBlackjack === 'original-only';
    this.unknown = without(shoe, up);
  }

  /** What `of` gives when the card is no longer among the unknown ones. */
  without<T>(v: number, of: () => T): T {
    this.unknown[v]!--; this.unknown[0]!--; this.gone += WEIGHT[v]!;
    const result = of();
    this.unknown[v]!++; this.unknown[0]!++; this.gone -= WEIGHT[v]!;
    return result;
  }
  /** Probability that the next card has the value `v`, whatever the dealer has. */
  plainChance(v: number): number { return this.unknown[v]! <= 0 ? 0 : this.unknown[v]! / this.unknown[0]!; }
  blackjackChance(): number { return this.danger ? this.plainChance(this.danger) : 0; }

  /** Probability that the next card has the value `v`, given what is known of the hole card. */
  private chance(v: number): number {
    const c = this.unknown;
    if (c[v]! <= 0) return 0;
    if (!this.safe || !this.danger) return c[v]! / c[0]!;
    const x = c[this.danger]!;
    return ((c[v]! / c[0]!) * ((c[0]! - 1 - (v === this.danger ? x - 1 : x)) / (c[0]! - 1))) / ((c[0]! - x) / c[0]!);
  }

  /** Expected result of a total that stands, for one unit. */
  private stand(total: number): number {
    let e = this.ends.get(this.gone);
    if (!e) this.ends.set(this.gone, (e = dealerEnds(this.dealer, this.unknown)));
    let ev = e[BUST]!;
    for (let t = 17; t <= 21; t++) ev += t < total ? e[t]! : t > total ? -e[t]! : 0;
    return this.safe ? ev / (1 - e[NATURAL]!) : ev - e[NATURAL]!;
  }
  stood(h: Hand): number { return this.stand(best(h.hard, h.ace)); }

  private mayDouble(s: Situation, h: Hand, total: number): boolean {
    if (h.size !== 2 || (s.pair !== null && !this.r.doubleAfterSplit)) return false;
    return this.r.double === 'any' || (h.hard === total && total <= 11 && total >= (this.r.double === '9-11' ? 9 : 10));
  }

  /** The value of a hand of at least two cards that is not a blackjack and is not split (any more). Its cards have left the unknown ones. */
  hand(s: Situation, h: Hand): Value {
    if (h.hard > 21) return [-1, 1];
    const total = best(h.hard, h.ace);
    if (this.r.fiveCardCharlie && h.size === 5) return [this.safe ? 1 : 1 - 2 * this.blackjackChance(), 1];
    if (total === 21 || (s.pair === 1 && !this.r.hitSplitAces)) return [this.stand(total), 1];
    const known = s.values.get(h.key);
    if (known) return known;
    const value = this.decide(s, h, total);
    s.values.set(h.key, value);
    return value;
  }
  private decide(s: Situation, h: Hand, total: number): Value {
    const known = s.strategy.get(h.key);
    let decision: Decision = 'hit';
    let value: Value = [-Infinity, 1];
    const consider = (d: Decision, allowed: boolean, of: () => Value) => {
      if (known === undefined ? !allowed : known !== d) return;
      const v = of();
      if (known !== undefined || v[0] > value[0]) { decision = d; value = v; }
    };
    consider('stand', total > 11, () => [this.stand(total), 1]); // below, another card can do no harm
    consider('hit', true, () => this.next((v) => this.hand(s, add(h, v))));
    consider('double', this.mayDouble(s, h, total), () => this.next((v) => { const n = add(h, v); return [n.hard > 21 ? -2 : 2 * this.stood(n), 2]; }));
    if (known === undefined) s.strategy.set(h.key, decision);
    return value;
  }
  /** The expectation over the next card. */
  private next(of: (v: number) => Value): Value {
    let sum = NOTHING;
    for (const v of VALUES) { const p = this.chance(v); if (p > 0) sum = plus(sum, this.without(v, () => of(v)), p); }
    return sum;
  }

  /**
   * A pair of `p`, split, all hands together. The other hands take cards from the same shoe, so that what becomes of them says something
   * about the cards of this one. All cards that nobody has seen are alike in this, and that is enough:
   *
   * f(j, k) is an expectation about one hand when `j` further cards at known places are `p`, and `k` at known places are not. For k = 0
   * those cards are just gone from the shoe. And as the next such card is a `p` with probability q(j, k),
   *   f(j, k) = q(j, k) f(j + 1, k) + (1 - q(j, k)) f(j, k + 1),
   * which gives all others.
   *
   * Null: far from being as good as `otherwise`.
   */
  split(p: number, otherwise: number): Value | null {
    const hands = p === 1 && !this.r.resplitAces ? 2 : this.r.maxHands;
    if (!this.afterSplit.has(p)) this.afterSplit.set(p, { strategy: new Map(), pair: p, values: new Map() });
    const base = this.afterSplit.get(p)!;
    const one = handOf(p);
    interface Facts { /** The second card is a `p`. */ pair: number; /** Of a hand with any second card. */ any: Value; /** Counted only if the second card is no `p`. */ other: Value }
    const facts: Facts[][] = [];
    const known = (j: number, k: number): Facts => {
      const row = (facts[j] ??= []);
      if (row[k]) return row[k]!;
      if (k === 0) {
        const s = j === 0 ? base : { ...base, values: new Map() };
        const look = (): Facts => ({
          pair: this.chance(p), any: this.next((v) => this.hand(s, add(one, v))), other: this.next((v) => (v === p ? NOTHING : this.hand(s, add(one, v)))),
        });
        const gone = (n: number): Facts => (n === 0 ? look() : this.without(p, () => gone(n - 1)));
        return (row[0] = gone(j));
      }
      const now = known(j, k - 1);
      const q = now.pair;
      if (q === 0) return (row[k] = now);
      const next = known(j + 1, k - 1);
      const turn = (a: Value, b: Value): Value => times(minus(a, times(b, q)), 1 / (1 - q));
      return (row[k] = { pair: (q - q * next.pair) / (1 - q), any: turn(now.any, next.any), other: turn(now.other, next.other) });
    };
    /** `open`: hands that wait for their second card, one after the other. `j` were a further `p` and split again, `k` were not. */
    const walk = (count: number, open: number, j: number, k: number): Value => {
      if (open === 0 || count === hands) {
        const played = k === 0 ? NOTHING : times(known(j, k - 1).other, k / (1 - known(j, k - 1).pair));
        return open === 0 ? played : plus(played, known(j, k).any, open);
      }
      const q = known(j, k).pair;
      return plus(q === 0 ? NOTHING : times(walk(count + 1, open + 1, j + 1, k), q), walk(count, open - 1, j, k + 1), 1 - q);
    };
    // Splitting again is the same choice as splitting at all: when that is clearly worse, the exact number is of no use.
    if (2 * known(0, 0).any[0] < otherwise - 0.1) return null;
    return walk(2, 2, 0, 0);
  }

  /** The first two cards, when they are no blackjack. They have left the unknown ones. */
  start(a: number, b: number): { decision: Decision; value: Value } {
    const h = handOf(a, b);
    let value = this.hand(this.first, h);
    let decision = this.first.strategy.get(h.key)!;
    if (a === b && this.r.maxHands > 1) { const v = this.split(a, value[0]); if (v && v[0] > value[0]) [decision, value] = ['split', v]; }
    if (this.r.surrender === 'late' && -0.5 > value[0]) [decision, value] = ['surrender', [-0.5, 1]];
    return { decision, value };
  }
}

export interface RtpAnalysis {
  /** Expected result per first stake, such as -0.004. */
  ev: number;
  /** Expected sum of all stakes, insurance aside, per first stake. Null when it was not worked out: no hole card, and only the first stake is lost. */
  staked: number | null;
  /** The same for somebody who never decides, so that every hand stands. */
  neverDecides: number;
  model: RtpEntry[];
  /** What the player of this analysis does, in values from 1 to 10. `pair`: the value that was split, for a hand from a split. */
  decide(hand: readonly number[], up: number, pair: number | null, maySplit: boolean): Decision;
}

/** `shoe`: other than the full one only to check the method. */
export function analyse(r: Rules, shoe: Counts = fullShoe(r.decks)): RtpAnalysis {
  const [won, per] = ({ '3:2': [3, 2], '6:5': [6, 5], '1:1': [1, 1] } as const)[r.blackjackPays];
  const byUp = new Map<number, Analysis>();
  let ev = 0;
  let staked = 0;
  let neverDecides = 0;
  const first = new Map<string, Decision>();
  for (const up of VALUES) {
    if (shoe[up]! <= 0) continue;
    const a = new Analysis(r, up, shoe);
    byUp.set(up, a);
    for (const x of VALUES) for (const y of VALUES) {
      const p = a.plainChance(x);
      if (y < x || p === 0) continue;
      a.without(x, () => {
        const q = a.plainChance(y);
        if (q === 0) return;
        a.without(y, () => {
          const weight = (shoe[up]! / shoe[0]!) * p * q * (x === y ? 1 : 2);
          const danger = a.blackjackChance();
          if (x === 1 && y === 10) { const v = (1 - danger) * (won / per); ev += weight * v; neverDecides += weight * v; staked += weight; return; }
          const { decision, value } = a.start(x, y);
          first.set(`${x} ${y} ${up}`, decision);
          const whole = (v: number, lost: number) => (a.safe ? (1 - danger) * v + danger * lost : v);
          ev += weight * whole(value[0], -1);
          staked += weight * whole(value[1], 1);
          neverDecides += weight * whole(a.stood(handOf(x, y)), -1);
        });
      });
    }
  }
  const scale = 1_000_000_000_000;
  const d = BigInt(r.decks);
  return {
    ev, staked: r.dealerPeek || r.lostToDealerBlackjack === 'all' ? staked : null, neverDecides,
    model: [
      { betType: 'main', returned: BigInt(Math.round((1 + ev) * scale)), staked: BigInt(scale) },
      // The best case: no ten among the player's own two cards.
      ...(r.insurance ? [{ betType: 'insurance', returned: 48n * d, staked: 52n * d - 3n }] : []),
    ],
    decide(hand, up, pair, maySplit) {
      const a = byUp.get(up)!;
      if (pair !== null) return maySplit && hand.length === 2 && hand[0] === hand[1] ? 'split' : a.afterSplit.get(pair)!.strategy.get(keyOf(hand)) ?? 'stand';
      if (hand.length === 2) return first.get(`${Math.min(...hand)} ${Math.max(...hand)} ${up}`) ?? 'stand';
      return a.first.strategy.get(keyOf(hand)) ?? 'stand';
    },
  };
}

const known = new Map<string, RtpAnalysis>();
/** Kept for each set of rules: it takes some tenths of a second, and is asked for whenever a round is opened. */
export function blackjackRtp(r: Rules): RtpAnalysis {
  const key = JSON.stringify([r.decks, r.dealerHitsSoft17, r.blackjackPays, r.dealerPeek, r.lostToDealerBlackjack, r.double, r.doubleAfterSplit, r.maxHands, r.resplitAces, r.hitSplitAces, r.surrender, r.insurance, r.fiveCardCharlie]);
  let a = known.get(key);
  if (!a) known.set(key, (a = analyse(r)));
  return a;
}
