import { describe, expect, it } from 'vitest';
import type { PlayContext } from '@gp/game-sdk';
import { RulesSchema, analyse, blackjack, blackjackRtp, fullShoe, shoeSize, type RtpAnalysis, type Rules } from './index';
import { modelAction } from './testing';

const rules = (o: object = {}): Rules => RulesSchema.parse({ seats: 1, insurance: false, ...o });
const VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
class Needed extends Error { constructor(readonly at: number) { super(); } }

/**
 * The expectation by walking through every shoe, with the code that plays. A place in the shoe gets a card only when the game looks at it;
 * then the walk goes on once for every value that is left, weighted with its number. No assumption about splits, order or the dealer.
 */
function walkAll(r: Rules, model: RtpAnalysis, shoe: number[]): { ev: number; staked: number; leaves: number } {
  let ev = 0;
  let staked = 0;
  let leaves = 0;
  const left = shoe.slice();
  const placed = new Map<number, number>();
  const order = new Proxy([] as number[], { get: (t, k) => { if (typeof k !== 'string' || !/^\d+$/.test(k)) return Reflect.get(t, k); const v = placed.get(Number(k)); if (v === undefined) throw new Needed(Number(k)); return v - 1; } });
  const c: PlayContext<Rules> = { roundId: 'r', config: r, draws: [{ purpose: 'shoe', drawSeq: 0, value: order }, { purpose: 'shoe-salt', drawSeq: 0, value: '' }], start: 0 };
  const once = (): { back: number; stakes: number } => {
    let s = blackjack.begin(c, [{ betId: 'b', betType: 'main', amount: 1000n, selection: { seat: 0 } }]);
    let stakes = 1000n;
    for (let i = 0; blackjack.waiting(c, s).length > 0; i++) {
      const legal = blackjack.legalActions(c, s, 0);
      const wanted = modelAction(model, blackjack.publicView(c, s), 0, legal.map((a) => a.action));
      const a = legal.find((x) => x.action === wanted);
      if (!a) throw new Error(`the strategy wants to ${wanted}, which is not legal`);
      if (a.stake) stakes += a.stake.amount;
      s = blackjack.apply(c, s, 0, wanted, a.stake ? `x${i}` : null);
    }
    return { back: Number(blackjack.resolve(c, s).payouts.reduce((a, p) => a + p.payout, 0n)) / 1000, stakes: Number(stakes) / 1000 };
  };
  const walk = (weight: number) => {
    try {
      const { back, stakes } = once();
      ev += weight * (back - stakes); staked += weight * stakes; leaves++;
    } catch (e) {
      if (!(e instanceof Needed)) throw e;
      const all = left.slice(1).reduce((a, b) => a + b, 0);
      if (all === 0) throw new Error('the small shoe is too small');
      for (const v of VALUES) {
        const n = left[v]!;
        if (n === 0) continue;
        left[v]!--; placed.set(e.at, v);
        walk((weight * n) / all);
        left[v]!++; placed.delete(e.at);
      }
    }
  };
  walk(1);
  return { ev, staked, leaves };
}
const small = (o: Partial<Record<number, number>>): number[] => { const c = [0, ...VALUES.map((v) => o[v] ?? 0)]; c[0] = c.reduce((a, b) => a + b, 0); return c; };

describe('the RTP of a set of rules', () => {
  it.each<[string, object, Partial<Record<number, number>>]>([
    ['pairs that are split again and again', {}, { 8: 6, 10: 6, 3: 2 }],
    ['splits up to three hands', { maxHands: 3 }, { 8: 5, 10: 6, 2: 2 }],
    ['aces and tens, with the dealer looking', { resplitAces: true }, { 1: 4, 10: 9, 6: 3 }],
    ['aces that get more than one card', { hitSplitAces: true, resplitAces: true, dealerHitsSoft17: true }, { 1: 4, 10: 9, 7: 4 }],
    ['no hole card, everything lost to a blackjack', { dealerPeek: false, lostToDealerBlackjack: 'all' }, { 1: 2, 10: 7, 5: 2, 9: 3 }],
    ['no hole card, only the first stake lost', { dealerPeek: false }, { 1: 2, 10: 7, 5: 2, 9: 3 }],
    ['surrender, and doubles on 10 and 11', { surrender: 'late', double: '10-11', dealerHitsSoft17: true }, { 1: 2, 10: 7, 6: 4, 5: 2 }],
    ['small cards and five of them', { fiveCardCharlie: true, blackjackPays: '6:5', dealerPeek: false, lostToDealerBlackjack: 'all' }, { 1: 2, 2: 6, 3: 3, 10: 5 }],
    ['no double after split', { doubleAfterSplit: false, blackjackPays: '1:1' }, { 5: 5, 10: 6, 9: 3 }],
  ])('is what a walk through all shoes gives, with the code that plays: %s', (_what, o, cards) => {
    const r = rules(o);
    const model = analyse(r, small(cards));
    const walked = walkAll(r, model, small(cards));
    expect(walked.leaves).toBeGreaterThan(300);
    expect(model.ev).toBeCloseTo(walked.ev, 12);
    if (model.staked !== null) expect(model.staked).toBeCloseTo(walked.staked, 12);
  });

  /** Rules that differ in one point from one deck, S17, DAS, split to three hands, with a hole card. */
  const variants: [string, object, 'better' | 'worse' | 'same'][] = [
    ['two decks', { decks: 2 }, 'worse'], ['the dealer hits soft 17', { dealerHitsSoft17: true }, 'worse'], ['6 to 5', { blackjackPays: '6:5' }, 'worse'],
    ['double on 9 to 11', { double: '9-11' }, 'worse'], ['no double after split', { doubleAfterSplit: false }, 'worse'], ['two hands', { maxHands: 2 }, 'worse'], ['aces again', { resplitAces: true }, 'better'],
    ['aces that can be hit', { hitSplitAces: true }, 'better'], ['surrender', { surrender: 'late' }, 'better'], ['no hole card, all lost', { dealerPeek: false, lostToDealerBlackjack: 'all' }, 'worse'],
    ['no hole card, one stake lost', { dealerPeek: false }, 'same'], ['five cards win', { fiveCardCharlie: true }, 'better'],
  ];
  it('moves in the direction in which a rule helps', () => {
    const base = blackjackRtp(rules({ decks: 1, maxHands: 3 })).ev;
    for (const [name, o, expected] of variants) {
      const d = blackjackRtp(rules({ decks: 1, maxHands: 3, ...o })).ev - base;
      expect(Math.abs(d) < 1e-12 ? 'same' : d > 0 ? 'better' : 'worse', `${name}: ${d}`).toBe(expected);
    }
  });
  it('is about what is generally said of the usual rules', () => {
    // Six decks, S17, DAS, no surrender: a house edge of about 0.40 %. From memory; the walk above is the evidence.
    expect(blackjackRtp(rules()).ev).toBeGreaterThan(-0.0042);
    expect(blackjackRtp(rules()).ev).toBeLessThan(-0.0038);
  });
  it('plays as everybody does who knows the game', () => {
    const a = blackjackRtp(rules({ surrender: 'late' }));
    const cases: [number[], number, number | null, string][] = [
      [[10, 6], 10, null, 'surrender'], [[10, 6], 6, null, 'stand'], [[10, 6], 7, null, 'hit'], [[5, 6], 6, null, 'double'], [[5, 6], 10, null, 'double'], [[8, 8], 6, null, 'split'], [[1, 1], 10, null, 'split'], [[10, 10], 6, null, 'stand'],
      [[5, 5], 6, null, 'double'], [[9, 9], 7, null, 'stand'], [[9, 9], 9, null, 'split'], [[1, 7], 9, null, 'hit'], [[1, 7], 2, null, 'stand'], [[1, 7], 5, null, 'double'], [[9, 3], 4, null, 'stand'], [[10, 2], 4, null, 'hit' /* the ten is missing in the dealer's cards */], [[10, 2], 2, null, 'hit'],
      [[8, 3], 6, 8, 'double'], [[8, 10], 10, 8, 'stand'], [[8, 5], 10, 8, 'hit'], [[8, 8], 6, 8, 'split'],
    ];
    for (const [hand, up, pair, expected] of cases) expect(a.decide(hand, up, pair, true), `${hand} against ${up}`).toBe(expected);
    expect(a.decide([8, 8], 6, 8, false), 'a pair at the limit is 16').toBe('stand');
  });
  it('is an exact fraction for the bounds of the platform, with insurance on its own', () => {
    const { model, ev, neverDecides } = blackjackRtp(rules({ insurance: true }));
    expect(model.map((m) => m.betType)).toEqual(['main', 'insurance']);
    expect(Number(model[0]!.returned) / Number(model[0]!.staked)).toBeCloseTo(1 + ev, 11);
    expect(model[1], '96 tens among the 309 other cards, paid 2 to 1').toEqual({ betType: 'insurance', returned: 288n, staked: 309n });
    expect(blackjackRtp(rules()).model.map((m) => m.betType)).toEqual(['main']);
    expect(neverDecides).toBeGreaterThan(-0.17);
    expect(neverDecides).toBeLessThan(-0.15);
    expect(blackjackRtp(rules({ insurance: true })), 'worked out once').toBe(blackjackRtp(rules({ insurance: true, seats: 5, shuffle: 'cut-card', cutCard: 50 })));
  });
  it('knows how many cards there are', () => { for (const decks of [1, 6, 8]) expect(fullShoe(decks).slice(1).reduce((a, b) => a + b, 0)).toBe(shoeSize({ decks })); });
});
