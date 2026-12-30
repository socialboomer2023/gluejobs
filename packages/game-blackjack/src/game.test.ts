import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { PlacedBet, PlayContext } from '@gp/game-sdk';
import { MIN_ROWS, RulesSchema, blackjack, cardOf, isNatural, shoeCommitment, shoeSize, stakeUnit, totalOf, valueOf, type BlackjackSelection, type BlackjackState, type Rules } from './index';

const rules = (o: object = {}): Rules => RulesSchema.parse({ seats: 1, ...o });
const NUMBER = new Map(Array.from({ length: 52 }, (_, i) => [cardOf(i), i]));
const FILL = '2S';
/** A shoe in which each column has the given cards, and then twos. The last column is the dealer's. */
function shoe(r: Rules, columns: string[], start = 0): PlayContext<Rules> {
  const cells = columns.map((c) => c.split(' ').filter(Boolean).map((x) => (x.length === 1 ? `${x}S` : x)));
  const order = Array.from({ length: shoeSize(r) }, (_, i) => { const at = i - start; return at < 0 ? 0 : NUMBER.get(cells[at % (r.seats + 1)]![Math.floor(at / (r.seats + 1))] ?? FILL)!; });
  return { roundId: 'r', config: r, draws: [{ purpose: 'shoe', drawSeq: 0, value: order }, { purpose: 'shoe-salt', drawSeq: 0, value: 'ab'.repeat(32) }], start };
}
const bet = (seat = 0, amount = 100n): PlacedBet<BlackjackSelection> => ({ betId: `s${seat}`, betType: 'main', amount, selection: { seat } });

/** One seat plays to the end. An action with a stake gets one named after it. */
function play(c: PlayContext<Rules>, actions = '', amount = 100n) {
  let s = blackjack.begin(c, [bet(0, amount)]);
  const stakes = new Map([['s0', amount]]);
  for (const [i, action] of actions.split(' ').filter(Boolean).entries()) {
    const legal = blackjack.legalActions(c, s, 0).find((a) => a.action === action);
    if (!legal || !blackjack.waiting(c, s).includes(0)) throw new Error(`${action} is not possible`);
    const id = legal.stake ? `${action}${i}` : null;
    if (id) stakes.set(id, legal.stake!.amount);
    s = blackjack.apply(c, s, 0, action, id);
  }
  return { s, stakes, waiting: blackjack.waiting(c, s), view: blackjack.publicView(c, s) };
}
/** What comes back less what was staked, and the results of the hands. */
function net(c: PlayContext<Rules>, actions = '', amount = 100n): [net: bigint, ...results: (string | null)[]] {
  const { s, stakes, waiting, view } = play(c, actions, amount);
  expect(waiting).toEqual([]);
  const { payouts } = blackjack.resolve(c, s);
  expect(payouts.map((p) => p.betId).sort()).toEqual([...stakes.keys()].sort());
  return [payouts.reduce((a, p) => a + p.payout, 0n) - [...stakes.values()].reduce((a, b) => a + b, 0n), ...view.seats[0]!.hands.map((h) => h.result)];
}
const options = (c: PlayContext<Rules>, actions = '') => { const { s, waiting } = play(c, actions); return waiting.length ? blackjack.legalActions(c, s, 0).map((a) => a.action).sort().join(' ') : ''; };

/** The best total, found by trying every ace as 1 and as 11. */
function oracleTotal(values: number[]): { total: number; soft: boolean } {
  let sums = [{ t: 0, soft: false }];
  for (const v of values) sums = v === 1 ? sums.flatMap((s) => [{ ...s, t: s.t + 1 }, { t: s.t + 11, soft: true }]) : sums.map((s) => ({ ...s, t: s.t + v }));
  const fine = sums.filter((s) => s.t <= 21).sort((a, b) => b.t - a.t)[0];
  const least = sums.reduce((a, b) => (a.t < b.t ? a : b));
  return { total: (fine ?? least).t, soft: fine?.soft ?? false };
}
const RANK = 'A23456789T';

describe('cards', () => {
  it('there are 52 different ones in a deck, four of each rank', () => {
    const deck = Array.from({ length: 416 }, (_, i) => cardOf(i));
    expect(new Set(deck.slice(0, 52)).size).toBe(52);
    for (const c of new Set(deck)) expect(deck.filter((x) => x === c)).toHaveLength(8);
    expect(['AS', '2H', '9D', 'TC', 'JS', 'QS', 'KS'].map(valueOf)).toEqual([1, 2, 9, 10, 10, 10, 10]);
  });
  it('totals of all hands of up to seven values, in any order', () => {
    let n = 0;
    const walk = (from: number, hand: number[]) => {
      if (hand.length > 0) { n++; expect(totalOf([...hand].reverse().map((v) => `${RANK[v - 1]}S`)), String(hand)).toEqual(oracleTotal(hand)); }
      if (hand.length < 7) for (let v = from; v <= 10; v++) walk(v, [...hand, v]);
    };
    walk(1, []);
    expect(n).toBe(19_447);
  });
  it('a blackjack is an ace and a ten, and nothing else', () => {
    expect(['AS KH', 'TC AD'].map((h) => isNatural(h.split(' ')))).toEqual([true, true]);
    expect(['7S 7S 7S', '9S 2S', 'AS 9S', 'AS 5S 5S'].map((h) => isNatural(h.split(' ')))).toEqual([false, false, false, false]);
  });
});

describe('the dealer', () => {
  it.each([true, false])('draws as the rules say, for every hand of up to 7 cards; hits soft 17: %s', (dealerHitsSoft17) => {
    const r = rules({ dealerHitsSoft17, insurance: false });
    let hands = 0;
    // The oracle decides by the possible totals: stop when one of them is good enough, or when all are too high.
    const stops = (v: number[]) => { const { total, soft } = oracleTotal(v); return v.length >= 2 && (total >= 18 || (total === 17 && (!soft || !dealerHitsSoft17))); };
    const walk = (v: number[]) => {
      if (stops(v)) {
        hands++;
        const cards = v.map((x) => `${RANK[x - 1]}S`);
        // The player has 20, so that the dealer has to play.
        const c = shoe(r, ['T T', cards.join(' ')]);
        const { view } = play(c, oracleTotal(v.slice(0, 2)).total === 21 ? '' : 'stand');
        const { total, soft } = oracleTotal(v);
        expect(view.dealer, String(v)).toEqual({ cards, hidden: 0, total, soft, blackjack: v.length === 2 && total === 21 });
        expect(view.seats[0]!.hands[0]!.result).toBe(total > 21 || total < 20 ? 'win' : total === 20 ? 'push' : 'lose');
        return;
      }
      if (v.length < 7) for (let x = 1; x <= 10; x++) walk([...v, x]);
    };
    walk([]);
    expect(hands).toBeGreaterThan(38_000);
  });
  it('does not draw when there is nobody to play against, and shows the second card all the same', () => {
    expect(play(shoe(rules(), ['T 6 T', '9 5']), 'hit').view).toMatchObject({ phase: 'done', dealer: { cards: ['9S', '5S'], hidden: 0, total: 14 } });
    expect(play(shoe(rules(), ['A K', '9 5'])).view.dealer.cards).toHaveLength(2);
    expect(play(shoe(rules({ surrender: 'late' }), ['T 6', '9 5']), 'surrender').view.dealer.cards).toHaveLength(2);
  });
});

describe('what a hand is worth', () => {
  const r = rules();
  it.each<[string, object, string[], string, bigint, ...string[]]>([
    ['a better hand wins', {}, ['T 9', 'T 8'], 'stand', 100n, 'win'],
    ['a worse one loses', {}, ['T 7', 'T 8'], 'stand', -100n, 'lose'],
    ['equal ones push', {}, ['T 8', 'T 8'], 'stand', 0n, 'push'],
    ['too much loses, also when the dealer would have been bust', {}, ['T 6 T', 'T 6 T'], 'hit', -100n, 'bust'],
    ['the dealer is bust', {}, ['T 3', 'T 6 T'], 'stand', 100n, 'win'],
    ['a blackjack pays 3 to 2', {}, ['A K', 'T 8'], '', 150n, 'blackjack'],
    ['a blackjack pays 6 to 5', { blackjackPays: '6:5' }, ['A K', 'T 8'], '', 120n, 'blackjack'],
    ['a blackjack pays 1 to 1', { blackjackPays: '1:1' }, ['A K', 'T 8'], '', 100n, 'blackjack'],
    ['a blackjack beats 21', {}, ['A K', '6 5 T'], '', 150n, 'blackjack'],
    ['two blackjacks push', {}, ['A K', 'T A'], '', 0n, 'push'],
    ['21 loses against a blackjack', { dealerPeek: false }, ['5 6 T', 'T A'], 'hit', -100n, 'lose'],
    ['21 stands by itself, and pushes', {}, ['5 6 T', '5 6 T'], 'hit', 0n, 'push'],
    ['a blackjack of the dealer ends it at once', {}, ['T 9', 'T A'], '', -100n, 'lose'],
    ['a double wins twice', {}, ['5 6 9', 'T 8'], 'double', 200n, 'win'],
    ['a double gets one card, whatever it is', {}, ['5 6 2 9', 'T 8'], 'double', -200n, 'lose'],
    ['a double pushes', {}, ['5 6 7', 'T 8'], 'double', 0n, 'push'],
    ['a double can be bust', {}, ['T 6 K', 'T 8'], 'double', -200n, 'bust'],
    ['surrender costs half', { surrender: 'late' }, ['T 6', 'T 8'], 'surrender', -50n, 'surrender'],
    ['a split makes two hands', {}, ['8 8 T 3 T', 'T 8'], 'split stand hit', 100n, 'push', 'win'],
    ['21 after a split is no blackjack', {}, ['A A K K', 'T 8'], 'split', 200n, 'win', 'win'],
    ['ten and ace from tens neither', {}, ['K T A A', 'T 8'], 'split', 200n, 'win', 'win'],
    ['split aces get one card', {}, ['A A 5 6', 'T 8'], 'split', -200n, 'lose', 'lose'],
    ['split aces can be hit where that is allowed', { hitSplitAces: true }, ['A A 5 K 5', 'T 8'], 'split hit', 200n, 'win', 'win'],
    ['double after split', {}, ['8 8 3 T T', 'T 8'], 'split double stand', 200n, 'win', 'push'],
    ['up to four hands', {}, ['8 8 8 8 T T T T', 'T 7'], 'split split stand stand split stand stand', 400n, 'win', 'win', 'win', 'win'],
    ['insurance wins 2 to 1 and evens it out', {}, ['T 9', 'A K'], 'insurance', 0n, 'lose'],
    ['insurance is lost without a blackjack', {}, ['T 9', 'A 7'], 'insurance stand', 50n, 'win'],
    ['even money: insurance on a blackjack', {}, ['A K', 'A K'], 'insurance', 100n, 'push'],
    ['even money without the blackjack', {}, ['A K', 'A 8'], 'insurance', 100n, 'blackjack'],
    ['no insurance', {}, ['T 9', 'A K'], 'no_insurance', -100n, 'lose'],
    ['no hole card: a double is returned', { dealerPeek: false }, ['5 6 T', 'T A'], 'double', -100n, 'lose'],
    ['no hole card: a double is lost', { dealerPeek: false, lostToDealerBlackjack: 'all' }, ['5 6 T', 'T A'], 'double', -200n, 'lose'],
    ['no hole card: a split is returned', { dealerPeek: false }, ['8 8 T T', 'T A'], 'split stand stand', -100n, 'lose', 'push'],
    ['no hole card: a split hand that was bust is returned too', { dealerPeek: false }, ['8 8 T 6 T', 'T A'], 'split stand hit', -100n, 'lose', 'push'],
    ['no hole card: a split is lost', { dealerPeek: false, lostToDealerBlackjack: 'all' }, ['8 8 T T', 'T A'], 'split stand stand', -200n, 'lose', 'lose'],
    ['no hole card: insurance', { dealerPeek: false }, ['T 9', 'A K'], 'insurance stand', 0n, 'lose'],
    ['no hole card: two blackjacks', { dealerPeek: false }, ['A K', 'T A'], '', 0n, 'push'],
    ['five cards win where that is a rule', { fiveCardCharlie: true }, ['2 2 2 2 3', '5 6 T'], 'hit hit hit', 100n, 'charlie'],
    ['and otherwise do not', {}, ['2 2 2 2 3', '5 6 T'], 'hit hit hit stand', -100n, 'lose'],
    ['five cards lose against a blackjack', { fiveCardCharlie: true, dealerPeek: false }, ['2 2 2 2 3', 'T A'], 'hit hit hit', -100n, 'lose'],
    ['six cards need no help', { fiveCardCharlie: true }, ['2 2 2 2 T', '5 6 T'], 'hit hit hit', 100n, 'charlie'],
  ])('%s', (_what, o, columns, actions, won, ...results) => { expect(net(shoe(rules(o), columns), actions)).toEqual([won, ...results]); });

  it('of a stake beyond 2^53, up to the largest that there is, is exact', () => {
    const max = 2n ** 63n - 1n;
    for (const [pays, num, den] of [['3:2', 3n, 2n], ['6:5', 6n, 5n], ['1:1', 1n, 1n]] as const) {
      const c = shoe(rules({ blackjackPays: pays }), ['A K', 'T 8']);
      const unit = stakeUnit(c.config);
      for (const amount of [max - (max % unit), 2n ** 53n * unit + unit, unit]) expect(net(c, '', amount)[0], `${pays} ${amount}`).toBe((amount * num) / den);
    }
    expect(net(shoe(rules({ surrender: 'late' }), ['T 6', 'T 8']), 'surrender', max - 1n)[0]).toBe(-(max - 1n) / 2n);
    expect(net(shoe(r, ['T 9', 'A K']), 'insurance', max - 1n)[0]).toBe(0n);
  });
  it('stakes that would have to be rounded are refused', () => {
    const units = [[{}, 2n], [{ blackjackPays: '6:5' }, 10n], [{ blackjackPays: '6:5', insurance: false }, 5n], [{ blackjackPays: '1:1', insurance: false }, 1n], [{ blackjackPays: '1:1', insurance: false, surrender: 'late' }, 2n], [{ insurance: false }, 2n]] as const;
    for (const [o, unit] of units) {
      const c = rules(o);
      expect(stakeUnit(c)).toBe(unit);
      expect(blackjack.validateBet({ selection: { seat: 0 }, amount: unit * 3n }, c).ok).toBe(true);
      if (unit > 1n) expect(blackjack.validateBet({ selection: { seat: 0 }, amount: unit * 3n + 1n }, c)).toMatchObject({ ok: false, reason: expect.stringContaining('multiple') });
    }
  });
});

describe('what a player may do', () => {
  it.each<[string, object, string[], string, string]>([
    ['two cards', {}, ['5 4', '6 5'], '', 'double hit stand'],
    ['a pair', {}, ['8 8', '6 5'], '', 'double hit split stand'],
    ['king and ten are a pair', {}, ['K T', '6 5'], '', 'double hit split stand'],
    ['three cards', {}, ['5 4 2', '6 5'], 'hit', 'hit stand'],
    ['a pair that came later is none', {}, ['5 3 8', '6 5'], 'hit', 'hit stand'],
    ['surrender', { surrender: 'late' }, ['5 4', '6 5'], '', 'double hit stand surrender'],
    ['no surrender later', { surrender: 'late' }, ['5 4 2', '6 5'], 'hit', 'hit stand'],
    ['no surrender after a split', { surrender: 'late' }, ['8 8 3 T', '6 5'], 'split', 'double hit stand'],
    ['surrender after the question of insurance', { surrender: 'late' }, ['5 4', 'A 5'], 'no_insurance', 'double hit stand surrender'],
    ['double on 9 to 11: 9', { double: '9-11' }, ['5 4', '6 5'], '', 'double hit stand'],
    ['double on 9 to 11: 8', { double: '9-11' }, ['5 3', '6 5'], '', 'hit stand'],
    ['double on 9 to 11: soft 19 is no 9', { double: '9-11' }, ['A 8', '6 5'], '', 'hit stand'],
    ['double on 9 to 11: 12', { double: '9-11' }, ['7 5', '6 5'], '', 'hit stand'],
    ['double on 10 and 11: 9', { double: '10-11' }, ['5 4', '6 5'], '', 'hit stand'],
    ['double on 10 and 11: 10', { double: '10-11' }, ['6 4', '6 5'], '', 'double hit stand'],
    ['double after split', {}, ['8 8 3 T', '6 5'], 'split', 'double hit stand'],
    ['no double after split', { doubleAfterSplit: false }, ['8 8 3 T', '6 5'], 'split', 'hit stand'],
    ['a third pair', {}, ['8 8 8 T', '6 5'], 'split', 'double hit split stand'],
    ['two hands at most', { maxHands: 2 }, ['8 8 8 T', '6 5'], 'split', 'double hit stand'],
    ['no splitting', { maxHands: 1 }, ['8 8', '6 5'], '', 'double hit stand'],
    ['aces again', { resplitAces: true }, ['A A A T', '6 5'], 'split', 'split stand'],
    ['aces again, to the limit', { resplitAces: true, maxHands: 3 }, ['A A A T A 5', '6 5'], 'split split', ''],
    ['aces not again', {}, ['A A A T', '6 5'], 'split', ''],
    ['aces that can be hit, not again', { hitSplitAces: true }, ['A A A T', '6 5'], 'split', 'double hit stand'],
    ['an ace that can be hit', { hitSplitAces: true }, ['A A 5 T', '6 5'], 'split', 'double hit stand'],
    ['insurance, before anything else', {}, ['8 8', 'A 5'], '', 'insurance no_insurance'],
    ['insurance with a blackjack', {}, ['A K', 'A 5'], '', 'insurance no_insurance'],
    ['only against an ace', {}, ['8 7', 'T 5'], '', 'double hit stand'],
    ['not where it is not offered', { insurance: false }, ['8 7', 'A 5'], '', 'double hit stand'],
    ['nothing against a blackjack', {}, ['8 7', 'T A'], '', ''],
    ['nothing with 21', {}, ['A K', 'T 5'], '', ''],
  ])('%s', (_what, o, columns, before, expected) => { expect(options(shoe(rules(o), columns), before)).toBe(expected); });

  it('extra stakes are the first one again, and half of it for insurance', () => {
    const stakes = (c: PlayContext<Rules>, a = '') => Object.fromEntries(blackjack.legalActions(c, play(c, a).s, 0).filter((x) => x.stake).map((x) => [x.action, x.stake]));
    expect(stakes(shoe(rules(), ['8 8', '6 5']))).toEqual({ double: { betType: 'double', amount: 100n }, split: { betType: 'split', amount: 100n } });
    expect(stakes(shoe(rules(), ['8 8', 'A 5']))).toEqual({ insurance: { betType: 'insurance', amount: 50n } });
  });
  it('a seat without another card in its column can only stand', () => {
    const r = rules({ decks: 1, maxHands: 2 });
    // One row is left after the deal: enough to hit or double, not to split.
    const last = shoe(r, ['8 8 2 2', '6 5'], 52 - 2 * 3);
    expect(options(last)).toBe('double hit stand');
    expect(options(last, 'hit')).toBe('stand');
    expect(options(shoe(r, ['8 8 2 2', '6 5'], 52 - 2 * 4))).toBe('double hit split stand');
    expect(options(shoe(r, ['8 8 2 2', '6 5'], 52 - 2 * 4), 'split')).toBe('stand');
  });
  it('whoever does nothing stands, and takes no insurance', () => {
    const c = shoe(rules(), ['8 8', 'A 5']);
    const s = blackjack.begin(c, [bet()]);
    expect(blackjack.autoAction(c, s, 0)).toBe('no_insurance');
    expect(blackjack.autoAction(c, blackjack.apply(c, s, 0, 'no_insurance', null), 0)).toBe('stand');
  });
});

describe('what can be seen', () => {
  const hidden = (o: object, columns: string[], a = '') => play(shoe(rules(o), columns), a).view.dealer;
  it('one card of the dealer until all have decided, and nothing that tells the other', () => {
    expect(hidden({}, ['5 4', '6 K'])).toEqual({ cards: ['6S'], hidden: 1, total: 6, soft: false, blackjack: false });
    expect(hidden({}, ['5 4', 'A K'])).toEqual({ cards: ['AS'], hidden: 1, total: 11, soft: true, blackjack: false });
    expect(hidden({ dealerPeek: false }, ['5 4', 'T A']), 'without a hole card not even that there is a blackjack').toEqual({ cards: ['TS'], hidden: 0, total: 10, soft: false, blackjack: false });
    for (const second of 'A23456789T') {
      if (second === 'A') continue;
      expect(JSON.stringify(play(shoe(rules(), ['5 4 3', `T ${second}`]), 'hit').view)).toBe(JSON.stringify(play(shoe(rules(), ['5 4 3', 'T 9']), 'hit').view));
    }
  });
  it('the state holds only what was dealt to players', () => {
    const { s } = play(shoe(rules(), ['5 4 3 9D', '6 KH 7C']), 'hit');
    expect(JSON.stringify(s)).not.toMatch(/9D|KH|7C|6S/);
  });
});

describe('several seats', () => {
  const r = rules({ seats: 3, maxSeatsPerPlayer: 3 });
  const three = ['T 6 5', '5 6 9', '8 8 T T', 'T 8'];
  const all: [number, string][] = [[0, 'hit'], [1, 'double'], [2, 'split'], [2, 'stand'], [2, 'stand']];
  const run = (order: [number, string][], seats = [0, 1, 2], c = shoe(r, three)) => {
    let s = blackjack.begin(c, seats.map((n) => bet(n)));
    const count = new Map<number, number>();
    for (const [seat, action] of order) {
      const n = (count.get(seat) ?? 0) + 1;
      count.set(seat, n);
      const legal = blackjack.legalActions(c, s, seat).find((a) => a.action === action)!;
      s = blackjack.apply(c, s, seat, action, legal.stake ? `s${seat}:${n}` : null);
    }
    expect(blackjack.waiting(c, s)).toEqual([]);
    return { s, result: blackjack.resolve(c, s) };
  };
  it('any order of the same decisions gives the same round', () => {
    const expected = run(all);
    expect(expected.result.payouts.map((p) => [p.betId, p.payout])).toEqual([['s0', 200n], ['s1', 200n], ['s1:1', 200n], ['s2', 100n], ['s2:1', 100n]]);
    let n = 0;
    const walk = (done: [number, string][], left: [number, string][][]) => {
      if (left.every((l) => l.length === 0)) { n++; expect(run(done)).toEqual(expected); return; }
      left.forEach((l, i) => { if (l.length > 0) walk([...done, l[0]!], left.map((x, j) => (j === i ? x.slice(1) : x))); });
    };
    walk([], [0, 1, 2].map((seat) => all.filter(([x]) => x === seat)));
    expect(n).toBe(20);
  });
  it('neither the cards of a seat nor those of the dealer depend on who else plays', () => {
    const alone = run([[2, 'split'], [2, 'stand'], [2, 'stand']], [2]).s;
    expect(alone.seats[0]).toEqual(run(all).s.seats[2]);
    const dealer = (seats: number[]) => (run(all.filter(([x]) => seats.includes(x)), seats).result.results as any).dealer.cards;
    expect(dealer([0])).toEqual(dealer([0, 1, 2]));
  });
  it('the seats are dealt in turn and the dealer last, twice: as at a table', () => {
    const c = shoe(r, ['2H 5H', '3H 6H', '4H 7H', '9D 8D'], 8);
    const order = c.draws[0]!.value as number[];
    expect(order.slice(8, 16).map(cardOf)).toEqual(['2H', '3H', '4H', '9D', '5H', '6H', '7H', '8D']);
    expect(blackjack.begin(c, [bet(2), bet(0)]).seats.map((s) => [s.seat, s.hands[0]!.cards])).toEqual([[0, ['2H', '5H']], [2, ['4H', '7H']]]);
  });
  it('all are asked for insurance before anybody plays', () => {
    const c = shoe(r, ['T 6', '5 6', '8 8', 'A 8']);
    let s = blackjack.begin(c, [bet(0), bet(1)]);
    expect(blackjack.waiting(c, s)).toEqual([0, 1]);
    s = blackjack.apply(c, s, 1, 'no_insurance', null);
    expect(blackjack.waiting(c, s)).toEqual([0]);
    s = blackjack.apply(c, s, 0, 'no_insurance', null);
    expect(blackjack.waiting(c, s)).toEqual([0, 1]);
  });
});

describe('any round', () => {
  const anyRules = fc.record({
    decks: fc.constantFrom(4, 6, 8), seats: fc.integer({ min: 1, max: 7 }), dealerHitsSoft17: fc.boolean(), blackjackPays: fc.constantFrom('3:2', '6:5', '1:1'), dealerPeek: fc.boolean(), all: fc.boolean(),
    double: fc.constantFrom('any', '9-11', '10-11'), doubleAfterSplit: fc.boolean(), maxHands: fc.integer({ min: 1, max: 4 }), resplit: fc.boolean(), hitSplitAces: fc.boolean(), late: fc.boolean(), insurance: fc.boolean(), fiveCardCharlie: fc.boolean(),
  }).map(({ all, late, resplit, ...o }) => rules({ ...o, lostToDealerBlackjack: !o.dealerPeek && all ? 'all' : 'original-only', surrender: late && o.dealerPeek ? 'late' : 'none', resplitAces: resplit && o.maxHands > 2 }));
  /** What a hand returns per unit, from what everybody can see at the end. */
  const oracle = (r: Rules, dealer: string[], h: { cards: string[]; result: string | null }, split: boolean): [bigint, bigint] => {
    const own = oracleTotal(h.cards.map(valueOf)).total;
    const theirs = oracleTotal(dealer.map(valueOf)).total;
    if (h.result === 'surrender') return [1n, 2n];
    if (own > 21) return [0n, 1n];
    if (own === 21 && h.cards.length === 2 && !split) return r.blackjackPays === '3:2' ? [5n, 2n] : r.blackjackPays === '6:5' ? [11n, 5n] : [2n, 1n];
    if (r.fiveCardCharlie && h.cards.length === 5) return [2n, 1n];
    return theirs > 21 || own > theirs ? [2n, 1n] : own === theirs ? [1n, 1n] : [0n, 1n];
  };
  it('has legal decisions until it ends, deals no card twice, and pays what the table shows', () => {
    const seen = { blackjack: 0, split: 0, insured: 0 };
    fc.assert(fc.property(anyRules, fc.integer(), fc.array(fc.nat(), { minLength: 60, maxLength: 60 }), fc.integer({ min: 0, max: 60 }), (r, seed, choices, start) => {
      const order = Array.from({ length: shoeSize(r) }, (_, i) => i);
      let x = seed >>> 0;
      for (let i = order.length - 1; i > 0; i--) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; const j = Math.floor((x / 2 ** 32) * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
      const c: PlayContext<Rules> = { roundId: 'r', config: r, draws: [{ purpose: 'shoe', drawSeq: 0, value: order }, { purpose: 'shoe-salt', drawSeq: 0, value: '00'.repeat(32) }], start };
      const bets = Array.from({ length: 1 + (choices[0]! % r.seats) }, (_, i) => bet((i + choices[1]!) % r.seats, 1000n));
      let s: BlackjackState = blackjack.begin(c, bets);
      const stakes = new Map(bets.map((b) => [b.betId, { ...b }]));
      for (let i = 2; ; i++) {
        const waiting = blackjack.waiting(c, s);
        const v = blackjack.publicView(c, s);
        expect(v.phase === 'done').toBe(waiting.length === 0);
        if (waiting.length === 0) break;
        expect(v.dealer.cards).toHaveLength(1);
        const seat = waiting[choices[i % 60]! % waiting.length]!;
        const legal = blackjack.legalActions(c, s, seat);
        expect(legal.some((a) => a.action === blackjack.autoAction(c, s, seat))).toBe(true);
        const a = legal[(choices[(i * 7) % 60]! + i) % legal.length]!;
        const id = a.stake ? `s${seat}:${i}` : null;
        if (id) stakes.set(id, { betId: id, selection: { seat }, ...a.stake! });
        s = blackjack.apply(c, s, seat, a.action, id);
      }
      const { payouts, end } = blackjack.resolve(c, s);
      const { dealer, seats } = blackjack.publicView(c, s);
      const paid = new Map(payouts.map((p) => [p.betId, p.payout]));
      expect(paid.size).toBe(payouts.length);
      expect([...paid.keys()].sort()).toEqual([...stakes.keys()].sort());
      for (const b of stakes.values()) expect(paid.get(b.betId)! <= blackjack.maxExposure([b], r)).toBe(true);
      // Which cells of the shoe were used: every card came from another one.
      const cells = s.seats.flatMap((y) => Array.from({ length: y.taken }, (_, k) => start + k * (r.seats + 1) + y.seat)).concat(dealer.cards.map((_, k) => start + k * (r.seats + 1) + r.seats));
      expect(new Set(cells).size).toBe(cells.length);
      expect(Math.max(...cells)).toBeLessThan(end);
      expect([...seats.flatMap((y) => y.hands.flatMap((h) => h.cards)), ...dealer.cards].sort()).toEqual(cells.map((n) => cardOf(order[n]!)).sort());
      for (const y of seats) {
        const own = [...stakes.values()].filter((b) => b.selection.seat === y.seat);
        const first = own.find((b) => b.betType === 'main')!;
        const got = own.reduce((a, b) => a + paid.get(b.betId)!, 0n);
        expect(got <= blackjack.liability(first, r)).toBe(true);
        const split = y.hands.length > 1;
        const insurance = own.find((b) => b.betType === 'insurance');
        const sum = own.filter((b) => b !== insurance).reduce((a, b) => a + b.amount, 0n);
        let due: bigint;
        if (dealer.blackjack) due = !split && isNatural(y.hands[0]!.cards) ? 1000n : r.lostToDealerBlackjack === 'all' ? 0n : sum - 1000n;
        else due = y.hands.reduce((a, h) => { const [n, d] = oracle(r, dealer.cards, h, split); return a + (1000n * (h.doubled ? 2n : 1n) * n) / d; }, 0n);
        if (insurance) due += dealer.blackjack ? 1500n : 0n;
        expect(got, JSON.stringify({ y, dealer, r })).toBe(due);
        seen.split += +split; seen.insured += +!!insurance; seen.blackjack += +dealer.blackjack;
      }
    }), { numRuns: 4_000, seed: 20261230 });
    expect(Object.values(seen).every((n) => n > 100), JSON.stringify(seen)).toBe(true);
  });
});

describe('rules as data', () => {
  it('have defaults and are stored as they are', () => { const r = RulesSchema.parse({}); expect(RulesSchema.parse(JSON.parse(JSON.stringify(r)))).toEqual(r); expect(r).toMatchObject({ decks: 6, seats: 7, shuffle: 'every-round', blackjackPays: '3:2', dealerPeek: true, fiveCardCharlie: false }); });
  it.each([
    [{ decks: 3 }], [{ decks: 1, seats: 2 }], [{ decks: 2, seats: 4 }], [{ seats: 8 }], [{ seats: 0 }], [{ blackjackPays: '2:1' }], [{ shuffle: 'cut-card' }], [{ cutCard: 100 }], [{ dealerPeek: true, lostToDealerBlackjack: 'all' }],
    [{ dealerPeek: false, surrender: 'late' }], [{ maxHands: 5 }], [{ maxHands: 2, resplitAces: true }], [{ seats: 2, maxSeatsPerPlayer: 3 }], [{ surprise: 1 }], [{ surrender: 'early' }],
  ])('refuses %j', (o) => { expect(RulesSchema.safeParse(o).success).toBe(false); });
  it('every round has its rows, also the last one before the cut card', () => {
    for (const [decks, seats, last] of [[8, 7, 209], [6, 1, 261], [1, 1, 1]] as const) {
      expect(RulesSchema.safeParse({ decks, seats, shuffle: 'cut-card', cutCard: last }).success, `${last}`).toBe(true);
      expect(RulesSchema.safeParse({ decks, seats, shuffle: 'cut-card', cutCard: last + 1 }).success, `${last + 1}`).toBe(false);
      expect(Math.floor((decks * 52 - (last - 1)) / (seats + 1))).toBe(MIN_ROWS);
    }
  });
  it('the shoe goes on until the cut card is reached', () => {
    const r = rules({ shuffle: 'cut-card', cutCard: 100 });
    const at = (start: number) => { const c = shoe(r, ['T 9', 'T 8'], start); return blackjack.resolve(c, play(c, 'stand').s); };
    expect(at(0)).toMatchObject({ end: 4, finished: false });
    expect(at(95)).toMatchObject({ end: 99, finished: false });
    expect(at(96)).toMatchObject({ end: 100, finished: true });
    const c = shoe(rules(), ['T 9', 'T 8']);
    expect(blackjack.resolve(c, play(c, 'stand').s).finished).toBe(true);
    const longest = shoe(r, ['5 4 2 2 2', 'T 8']);
    expect(blackjack.resolve(longest, play(longest, 'hit hit hit stand').s).end, 'as far as the longest column').toBe(10);
  });
  it('nobody has more decisions than the game says, however small the cards are', () => {
    const r = rules({ decks: 8, resplitAces: true, hitSplitAces: true });
    const longest = Math.max(...['A '.repeat(26), `${'A A 2 '.repeat(8)}A A`, `2 2 2 2 ${'A 2 '.repeat(11)}`, `A A A A ${'2 '.repeat(22)}`].map((cards) => {
      const c = shoe(r, [cards.trim(), 'A 5']);
      let s = blackjack.begin(c, [bet()]);
      let n = 0;
      for (; blackjack.waiting(c, s).length > 0; n++) {
        const legal = blackjack.legalActions(c, s, 0).map((a) => a.action);
        const action = ['no_insurance', 'split', 'hit', 'stand'].find((a) => legal.includes(a))!;
        s = blackjack.apply(c, s, 0, action, action === 'split' ? `s${n}` : null);
      }
      return n;
    }));
    expect(longest).toBeGreaterThan(20);
    expect(longest).toBeLessThanOrEqual(blackjack.maxDecisions);
  });
  it('a table for one player has one seat and a shoe for each round', () => {
    expect(blackjack.singlePlayer(rules())).toBeNull();
    expect(blackjack.singlePlayer(rules({ seats: 2 }))).toMatch(/one seat/);
    expect(blackjack.singlePlayer(rules({ shuffle: 'cut-card', cutCard: 100 }))).toMatch(/every round/);
  });
  it('a selection is a seat, and nothing else', () => {
    const r = rules({ seats: 3 });
    expect(blackjack.validateBet({ selection: { seat: 2 }, amount: 2n }, r)).toEqual({ ok: true, betType: 'main', position: 'seat:2', selection: { seat: 2 } });
    for (const selection of [{ seat: 3 }, { seat: -1 }, { seat: 1.5 }, { seat: '1' }, {}, null, [], { seat: 1, player: 'x' }]) expect(blackjack.validateBet({ selection, amount: 2n }, r).ok, JSON.stringify(selection)).toBe(false);
  });
  it('a commitment binds to order and salt', () => {
    const c = shoe(rules(), ['T 9', 'T 8']);
    const order = c.draws[0]!.value as number[];
    expect(blackjack.commitment(c.draws)).toBe(shoeCommitment(order, 'ab'.repeat(32)));
    expect(new Set([shoeCommitment([1, 2], 'aa'), shoeCommitment([2, 1], 'aa'), shoeCommitment([1, 2], 'ab')]).size).toBe(3);
    // Independently: printf '{"order":[1,2],"protocol":"gp-shoe-v1","salt":"aa"}' | sha256sum
    expect(shoeCommitment([1, 2], 'aa')).toBe('e27adc62c3715f17484fc443820627898fc2ffbd880f74440fc277f9b318d70d');
  });
});
