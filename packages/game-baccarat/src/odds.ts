import type { LowestReturn, RtpEntry } from '@gp/game-sdk';
import { BET_TYPES, offers, shoeSize, stakeUnit, type BaccaratBetType, type Rules } from './rules';
import { UNIT, returnOf, type Facts } from './payouts';
import { bankerDraws, isNatural, playerDraws } from './tableau';

/** All that payouts depend on. `ways`: how many ordered draws of six cards from a full shoe lead to it. */
export interface OutcomeClass extends Facts { ways: number }

const RANKS = 13;
const known = new Map<number, readonly OutcomeClass[]>();
/**
 * Every outcome that a full shoe can have, by going through the ranks of the first four cards and the values of the others. A whole number
 * of ways, and for eight decks all of them together are less than 2^53, so that nothing is rounded.
 */
export function outcomeClasses(decks: number): readonly OutcomeClass[] {
  const before = known.get(decks);
  if (before) return before;
  const size = shoeSize({ decks });
  const ofRank = new Array<number>(RANKS).fill(4 * decks);
  const ofValue = [16 * decks, ...new Array<number>(9).fill(4 * decks)];
  const valueOf = (rank: number): number => (rank >= 9 ? 0 : rank + 1);
  const found = new Map<number, OutcomeClass>();

  /** `left`: cards that no longer matter, of the six. */
  const add = (player: number, banker: number, natural: boolean, pairs: number, ways: number, left: number): void => {
    for (let i = 0; i < left; i++) ways *= size - 6 + left - i;
    if (ways === 0) return;
    const key = pairs * 1_000 + (natural ? 500 : 0) + player * 10 + banker;
    const c = found.get(key);
    if (c) c.ways += ways; else found.set(key, { player, banker, natural, playerPair: (pairs & 1) !== 0, bankerPair: (pairs & 2) !== 0, ways });
  };
  /** One more card of each value, and what is left without it. */
  const third = (ways: number, go: (value: number, ways: number) => void): void => {
    for (let v = 0; v < 10; v++) { const n = ofValue[v]!; ofValue[v] = n - 1; go(v, ways * n); ofValue[v] = n; }
  };

  const four = [0, 0, 0, 0];
  const deal = (at: number, ways: number): void => {
    if (at < 4) {
      for (let rank = 0; rank < RANKS; rank++) {
        const n = ofRank[rank]!;
        four[at] = rank;
        ofRank[rank] = n - 1; ofValue[valueOf(rank)]!--;
        deal(at + 1, ways * n);
        ofRank[rank] = n; ofValue[valueOf(rank)]!++;
      }
      return;
    }
    const [p1, b1, p2, b2] = four as [number, number, number, number];
    const player = (valueOf(p1) + valueOf(p2)) % 10;
    const banker = (valueOf(b1) + valueOf(b2)) % 10;
    const pairs = (p1 === p2 ? 1 : 0) + (b1 === b2 ? 2 : 0);
    if (isNatural(player, banker)) return add(player, banker, true, pairs, ways, 2);
    if (!playerDraws(player)) {
      if (!bankerDraws(banker, null)) return add(player, banker, false, pairs, ways, 2);
      return third(ways, (v, w) => add(player, (banker + v) % 10, false, pairs, w, 1));
    }
    third(ways, (v, w) => {
      const total = (player + v) % 10;
      if (!bankerDraws(banker, v)) return add(total, banker, false, pairs, w, 1);
      third(w, (x, y) => add(total, (banker + x) % 10, false, pairs, y, 0));
    });
  };
  deal(0, 1);
  const classes = [...found.values()];
  known.set(decks, classes);
  return classes;
}

/** The expectation of every bet that the table offers, by the code that pays. Exact for the first round of a shoe, and on average for each later one. */
export function baccaratRtp(rules: Rules): RtpEntry[] {
  const classes = outcomeClasses(rules.decks);
  const staked = classes.reduce((a, c) => a + BigInt(c.ways), 0n) * UNIT;
  return BET_TYPES.filter((t) => offers(rules, t)).map((betType) => ({ betType, returned: classes.reduce((a, c) => a + BigInt(c.ways) * returnOf(betType, c, rules), 0n), staked }));
}

/**
 * Where payouts are rounded down. The fraction that is lost begins anew with every multiple of the unit on which nothing is lost, and weighs
 * less the higher the stake is: so the worst stake is among the first `unit` ones. It is seldom the smallest.
 */
export function baccaratLowestReturn(betType: string, { min, max }: { min: bigint; max: bigint }, rules: Rules): LowestReturn | null {
  const type = betType as BaccaratBetType;
  const unit = stakeUnit({ ...rules, rounding: 'refuse' }, type);
  if (rules.rounding === 'refuse' || unit === 1n) return null;
  const ways = new Map<bigint, bigint>();
  for (const c of outcomeClasses(rules.decks)) { const r = returnOf(type, c, rules); ways.set(r, (ways.get(r) ?? 0n) + BigInt(c.ways)); }
  const all = [...ways.values()].reduce((a, b) => a + b, 0n);
  let worst: LowestReturn | null = null;
  for (let stake = min; stake <= max && stake < min + unit; stake++) {
    const returned = [...ways].reduce((a, [r, n]) => a + n * ((stake * r) / UNIT), 0n);
    if (worst === null || returned * worst.stake < worst.returned * stake) worst = { stake, returned, staked: all * stake };
  }
  return worst;
}
