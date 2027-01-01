import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { GameContractError, checkRtp, parseGameConfig, planOf, resolveChecked, resolveShoe, type PlacedBet, type PlanDraw } from '@gp/game-sdk';
import { PRINTED, dealByHand, printedSays, twentyUnitsReturn, type Paytable } from '../test/oracle';
import { BET_TYPES, RulesSchema, baccarat, bankerDraws, cardOf, outcomeClasses, playerDraws, pointsOf, shoeCommitment, stakeUnit, type BaccaratBetType, type Rules } from './index';

const ALL = { eitherPairPays: 5, dragonBonus: { natural: 1, by: [1, 2, 4, 6, 10, 30] } };
const TABLE: Paytable = { commissionPercent: 5, tie: 8, pair: 11, eitherPair: 5, dragon: { natural: 1, margins: { 4: 1, 5: 2, 6: 4, 7: 6, 8: 10, 9: 30 } } };
const configOf = (game: object = {}, over: object = {}) => parseGameConfig(baccarat, { currencies: { USD: { exposureCap: '9000000000000000000', limits: { default: { min: '1', max: '9000000000000000000' } } } }, game, ...over });
const rules = (game: object = {}): Rules => RulesSchema.parse(game);
const bet = (betType: string, amount = 20n, betId = betType): PlacedBet<any> => ({ betId, betType, amount, selection: { type: betType } });

/** An order of a shoe with the given cards on top; a rank alone means the first suit that is left. */
const shoeWith = (cards: string, decks = 8): number[] => {
  const left = Array.from({ length: 52 * decks }, (_, i) => i);
  const top = cards.split(' ').filter(Boolean).map((c) => { const i = left.findIndex((n) => (c.length === 1 ? cardOf(n)[0] === c : cardOf(n) === c)); return left.splice(i, 1)[0]!; });
  return [...top, ...left];
};
const drawsOf = (order: number[], salted = false): PlanDraw[] => [{ purpose: 'shoe', drawSeq: 0, value: order }, ...(salted ? [{ purpose: 'shoe-salt', drawSeq: 0, value: '5a'.repeat(32) }] : [])];
/** A round of the single-player game: the burn card and one that is laid aside, then the cards, player first. */
const play = (cards: string, bets: PlacedBet<any>[] = BET_TYPES.map((t) => bet(t)), game: object = ALL) => {
  const config = configOf(game);
  const r = resolveChecked(baccarat, { roundId: 'r', config, bets }, planOf(baccarat, 'r', config), drawsOf(shoeWith(`A 2 ${cards}`, config.game.decks)));
  return { ...r, paid: Object.fromEntries(r.payouts.map((p) => [p.betId, Number(p.payout)])) as Record<string, number>, results: r.results as any };
};
const hands = (r: { results: any }) => [r.results.player.cards.map((c: string) => c[0]).join(''), r.results.banker.cards.map((c: string) => c[0]).join('')];

describe('the tableau', () => {
  it('is the one that is printed: all totals of the banker against all third cards', () => {
    let checked = 0;
    for (const banker of Object.keys(PRINTED).map(Number)) for (const third of [null, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) { expect(bankerDraws(banker, third), `banker ${banker}, third card ${third}`).toBe(printedSays(banker, third)); checked++; }
    expect(checked).toBe(88);
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(playerDraws)).toEqual([true, true, true, true, true, true, false, false]);
  });
  it('whole rounds: every pair of totals and every third cards, against a second dealer', () => {
    // Two cards for every total, so that all 10 x 10 starts and all values that can follow them occur.
    const two = ['T T', 'T A', 'T 2', 'T 3', 'T 4', 'T 5', 'T 6', 'T 7', 'T 8', 'T 9'];
    const ranks = 'A23456789T'.split('');
    const seen = new Set<string>();
    for (const p of two) for (const b of two) for (const x of ranks) for (const y of ranks) {
      const [[p1, p2], [b1, b2]] = [p.split(' '), b.split(' ')] as [string[], string[]];
      const order = shoeWith(`A 2 ${[p1, b1, p2, b2, x, y].join(' ')}`);
      const cards = order.map(cardOf);
      const expected = dealByHand(cards.slice(2));
      const { results } = resolveChecked(baccarat, { roundId: 'r', config: std, bets: [] }, plan, drawsOf(order)) as { results: any };
      if (JSON.stringify([results.player.cards, results.banker.cards]) !== JSON.stringify([expected.player, expected.banker])) expect(results).toMatchObject({ player: { cards: expected.player }, banker: { cards: expected.banker } });
      seen.add(`${expected.player.length}${expected.banker.length}`);
    }
    expect([...seen].sort()).toEqual(['22', '23', '32', '33']);
  });
  const std = configOf();
  const plan = planOf(baccarat, 'r', std);
  it('known rounds', () => {
    expect(hands(play('9 T T T 5 5')), 'a natural ends it').toEqual(['9T', 'TT']);
    expect(hands(play('T 8 T T 5 5'))).toEqual(['TT', '8T']);
    expect(hands(play('T T 6 5 4 9')), 'the player stands, the banker draws the next card').toEqual(['T6', 'T54']);
    expect(hands(play('T T 7 6 4 9'))).toEqual(['T7', 'T6']);
    expect(hands(play('T T 5 3 8 9')), '3 against an 8').toEqual(['T58', 'T3']);
    expect(hands(play('T T 5 3 9 9'))).toEqual(['T59', 'T39']);
    expect(hands(play('T T 5 6 6 2'))).toEqual(['T56', 'T62']);
    expect(play('T T 5 6 6 2').results).toMatchObject({ player: { total: 1 }, banker: { total: 8 }, winner: 'banker', natural: false, burn: { count: 1 }, shoe: { start: 2, end: 8, last: true } });
  });
});

describe('what is paid', () => {
  it.each<[string, string, Partial<Record<BaccaratBetType, number>>]>([
    ['player wins with a natural', '9 T T T', { player: 40, banker: 0, tie: 0, player_dragon: 40, banker_dragon: 0, banker_pair: 240, either_pair: 120, player_pair: 0 }],
    ['banker wins, 5 % commission', 'T T 6 7', { banker: 39, player: 0, player_dragon: 0, banker_dragon: 0 }],
    ['a tie: player and banker push', 'T T 7 7', { player: 20, banker: 20, tie: 180, player_dragon: 0, banker_dragon: 0 }],
    ['a natural tie: the dragon bets push', 'T T 9 9', { player: 20, banker: 20, tie: 180, player_dragon: 20, banker_dragon: 20 }],
    ['two pairs', '4 2 4 2 T T', { player: 40, player_pair: 240, banker_pair: 240, either_pair: 120, player_dragon: 40 }],
    ['a pair is the same rank, not the same value', 'K Q Q K 9 T', { player_pair: 0, banker_pair: 0, either_pair: 0, player: 40, player_dragon: 620 }],
    ['a margin of four', 'T T 7 2 A', { player: 40, player_dragon: 40 }],
    ['a margin of three', 'T T 7 2 2', { player: 40, player_dragon: 0 }],
  ])('%s', (_what, cards, expected) => expect(play(cards).paid).toMatchObject(expected));

  it('without commission a banker who wins with six pays half', () => {
    const free = { ...ALL, banker: { rule: 'no-commission' } };
    expect(play('T T 5 6 T', undefined, free).paid).toMatchObject({ banker: 30, player: 0 });
    expect(play('T T 6 7', undefined, free).paid).toMatchObject({ banker: 40 });
  });

  it('every bet, over 20 000 random rounds, against the oracle, for every variant', () => {
    const variants: [object, Paytable][] = [
      [ALL, TABLE], [{ ...ALL, decks: 6, banker: { rule: 'no-commission' } }, { ...TABLE, commissionPercent: null }],
      [{ ...ALL, banker: { rule: 'commission', commissionBps: 400 }, tiePays: 9, pairPays: 12, rounding: 'down' }, { ...TABLE, commissionPercent: 4, tie: 9, pair: 12 }],
    ];
    const ready = variants.map(([game, table]) => { const config = configOf(game); return { config, table, plan: planOf(baccarat, 'r', config) }; });
    const results = new Set<string>();
    fc.assert(fc.property(fc.constantFrom(...ready), fc.integer({ min: 1, max: 2 ** 31 - 2 }), ({ config, table, plan }, seed) => {
      const order = shuffled(52 * config.game.decks, seed);
      const bets = BET_TYPES.map((t) => bet(t, 2_000n));
      const r = resolveChecked(baccarat, { roundId: 'r', config, bets }, plan, drawsOf(order)) as any;
      const cards = order.map(cardOf);
      const burned = cards[0]![0] === 'A' ? 1 : Number(cards[0]![0]) || 10;
      const expected = dealByHand(cards.slice(1 + burned));
      expect(r.results).toMatchObject({ burn: { card: cards[0], count: burned }, player: { cards: expected.player }, banker: { cards: expected.banker }, shoe: { start: 1 + burned, end: 52 * config.game.decks - expected.left.length } });
      for (const p of r.payouts) expect(Number(p.payout), p.betId).toBe(Math.round(100 * twentyUnitsReturn(p.betId, expected, table)));
      results.add(r.results.winner);
    }), { numRuns: 20_000, seed: 20270101 });
    expect(results.size).toBe(3);
  }, 60_000);

  it('amounts up to 64 bits are exact', () => {
    const big = 4_611_686_018_427_387_900n;
    expect(play('T T 6 7', [bet('banker', big)]).payouts[0]!.payout).toBe((big * 39n) / 20n);
  });
});

/** Only for made-up shoes: a permutation from a number. */
function shuffled(n: number, seed: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  let s = seed;
  for (let i = n - 1; i > 0; i--) { s = Number((BigInt(s) * 48_271n) % 2_147_483_647n); const j = s % (i + 1); [order[i], order[j]] = [order[j]!, order[i]!]; }
  return order;
}

describe('stakes', () => {
  const check = (selection: unknown, amount = 100n, game: object = {}) => baccarat.validateBet({ selection, amount }, rules(game));
  it('brings a bet into one form, and refuses everything else', () => {
    expect(check({ type: 'banker' })).toEqual({ ok: true, betType: 'banker', position: 'banker', selection: { type: 'banker' } });
    for (const bad of [null, 'banker', [], {}, { type: 'Banker' }, { type: 'banker', extra: 1 }, { type: 'constructor' }, { type: ['banker'] }, { type: 5 }]) expect(check(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
  });
  it('side bets are offered only when they are configured', () => {
    for (const type of ['either_pair', 'player_dragon', 'banker_dragon']) { expect(check({ type })).toMatchObject({ ok: false }); expect(check({ type }, 100n, ALL)).toMatchObject({ ok: true }); }
    expect(baccarat.rtpModel(rules()).map((e) => e.betType)).toEqual(['player', 'banker', 'tie', 'player_pair', 'banker_pair']);
    expect(baccarat.rtpModel(rules(ALL)).map((e) => e.betType)).toEqual([...BET_TYPES]);
  });
  it('a stake on which something would have to be rounded is refused, and no other', () => {
    const units: [object, bigint][] = [[{}, 20n], [{ banker: { rule: 'commission', commissionBps: 0 } }, 1n], [{ banker: { rule: 'commission', commissionBps: 250 } }, 40n], [{ banker: { rule: 'commission', commissionBps: 333 } }, 10_000n], [{ banker: { rule: 'no-commission' } }, 2n], [{ rounding: 'down' }, 1n]];
    for (const [game, unit] of units) {
      expect(stakeUnit(rules(game), 'banker'), JSON.stringify(game)).toBe(unit);
      expect(check({ type: 'banker' }, unit * 7n, game)).toMatchObject({ ok: true });
      if (unit > 1n) expect(check({ type: 'banker' }, unit * 7n + 1n, game)).toEqual({ ok: false, reason: `a stake on the banker must be a multiple of ${unit}` });
      for (const type of ['player', 'tie', 'player_pair']) expect(check({ type }, 1n, game)).toMatchObject({ ok: true });
    }
  });
  it('rounding, where it is chosen, gives the player the whole units and never more', () => {
    const paid = (amount: bigint, game: object, cards = 'T T 6 7') => play(cards, [bet('banker', amount)], { rounding: 'down', ...game }).payouts[0]!.payout;
    expect([1n, 19n, 20n, 21n, 39n, 41n].map((n) => paid(n, {}))).toEqual([1n, 37n, 39n, 40n, 76n, 79n]);
    expect([1n, 2n, 3n].map((n) => paid(n, { banker: { rule: 'no-commission' } }, 'T T 5 6 T'))).toEqual([1n, 3n, 4n]);
  });
  it('a stake that would need rounding is not paid somehow, if one gets through', () => {
    expect(() => play('T T 6 7', [bet('banker', 21n)])).toThrow('not a whole number');
  });
  it('the worst case of a set of bets is the most that any round pays for them, and is reached', () => {
    const amount = fc.bigInt(1n, 1_000n).map((n) => n * 20n);
    const classes = outcomeClasses(8);
    // Rounds that show each class once, found by dealing.
    const shown = new Map<string, string[][]>();
    for (let seed = 1; shown.size < 150 && seed < 60_000; seed++) { const d = dealByHand(shuffled(416, seed).slice(0, 6).map(cardOf)); const k = JSON.stringify(BET_TYPES.map((t) => twentyUnitsReturn(t, d, TABLE))); if (!shown.has(k)) shown.set(k, [d.player, d.banker]); }
    expect(classes.length).toBeGreaterThan(150);
    fc.assert(fc.property(fc.array(fc.tuple(fc.constantFrom(...BET_TYPES), amount), { minLength: 1, maxLength: 6 }), (list) => {
      const bets = list.map(([t, n], i) => bet(t, n, `b${i}`));
      const most = baccarat.maxExposure(bets, rules(ALL));
      let found = 0n;
      for (const [player, banker] of shown.values()) { const total = list.reduce((a, [t, n]) => a + (n / 20n) * BigInt(twentyUnitsReturn(t, { player: player!, banker: banker! }, TABLE)), 0n); if (total > found) found = total; }
      expect(most >= found).toBe(true);
      if (list.length === 1) expect(most).toBe(found);
    }), { numRuns: 300, seed: 1 });
    expect(baccarat.maxExposure([bet('player', 20n), bet('banker', 20n)], rules()), 'not both').toBe(40n);
    expect(baccarat.maxExposure([bet('tie', 20n), bet('player', 20n), bet('banker', 20n)], rules())).toBe(220n);
    expect(baccarat.maxExposure([], rules())).toBe(0n);
  });
});

describe('the shoe', () => {
  const shared = configOf({ cutCard: 20 });
  const plan = planOf(baccarat, 'r', shared);
  const at = (order: number[], start: number | null, bets: PlacedBet<any>[] = []) => resolveShoe(baccarat, { roundId: 'r', config: shared, bets, start }, plan, drawsOf(order, true)) as any;

  it('the first card says how many are burned', () => {
    for (const [card, count] of [['A', 1], ['2', 2], ['9', 9], ['T', 10], ['J', 10], ['Q', 10], ['K', 10]] as const) {
      expect(at(shoeWith(card), null), card).toMatchObject({ results: { burn: { card: `${card}S`, count }, shoe: { start: 0, end: count + 1, last: false } }, end: count + 1, finished: false, payouts: [] });
    }
  });
  it('tells of the burned cards only how many they are', () => {
    const order = shoeWith('5 KH QD 7C 8H 9D');
    expect(JSON.stringify(at(order, null))).not.toMatch(/KH|QD|7C|8H|9D/);
  });
  it('round follows round without a gap, until one ends at or behind the cut card', () => {
    const order = shoeWith('3 2 2 2 9 T T T T T 6 7 9 T T T T T 6 7');
    let { end, finished } = at(order, null);
    const seen = [end];
    while (!finished) { ({ end, finished } = at(order, end, [bet('player')])); seen.push(end); }
    expect(seen).toEqual([4, 8, 12, 16, 20]);
    expect(at(order, 16).results.shoe).toEqual({ start: 16, end: 20, last: true });
    expect(at(order, 15), 'behind it counts too').toMatchObject({ finished: true });
  });
  it('the last round that can begin has its six cards', () => {
    for (const decks of [6, 8] as const) {
      const config = configOf({ decks, cutCard: 52 * decks - 5 });
      const order = Array.from({ length: 52 * decks }, (_, i) => i);
      const six = shoeWith('2 T 3 T T T', decks).slice(0, 6);
      const rest = order.filter((n) => !six.includes(n));
      const r = resolveShoe(baccarat, { roundId: 'r', config, bets: [], start: 52 * decks - 6 }, planOf(baccarat, 'r', config), drawsOf([...rest, ...six], true));
      expect(r).toMatchObject({ end: 52 * decks, finished: true });
      expect(() => parseGameConfig(baccarat, { ...config.json, game: { decks, cutCard: 52 * decks - 4 } })).toThrow();
    }
  });
  it('needs a cut card that leaves at least one round whatever is burned', () => {
    expect(RulesSchema.safeParse({ cutCard: 11 }).success).toBe(false);
    const config = configOf({ cutCard: 12 });
    const first = resolveShoe(baccarat, { roundId: 'r', config, bets: [], start: null }, planOf(baccarat, 'r', config), drawsOf(shoeWith('K'), true));
    expect(first).toMatchObject({ end: 11, finished: false });
  });
  it('is bound by order and salt', () => {
    const order = shoeWith('');
    const c = baccarat.shoe!.commitment(drawsOf(order, true));
    expect(c).toBe(shoeCommitment(order, '5a'.repeat(32)));
    expect(c).toMatch(/^[0-9a-f]{64}$/);
    expect(baccarat.shoe!.commitment(drawsOf([order[1]!, order[0]!, ...order.slice(2)], true))).not.toBe(c);
  });
  it('a shoe for one round and one for many are not mixed up', () => {
    expect([baccarat.shoe!.serves(rules()), baccarat.shoe!.serves(rules({ cutCard: 402 }))]).toEqual([false, true]);
    expect(planOf(baccarat, 'r', configOf()).map((p) => p.spec.purpose)).toEqual(['shoe']);
    expect(plan.map((p) => p.spec)).toEqual([{ kind: 'shuffle', purpose: 'shoe', n: 416 }, { kind: 'bytes', purpose: 'shoe-salt', n: 32 }]);
    expect(() => resolveChecked(baccarat, { roundId: 'r', config: shared, bets: [] }, plan, drawsOf(shoeWith(''), true))).toThrow(GameContractError);
  });
});

describe('the configuration', () => {
  it('fills in what is customary, and storing it changes nothing', () => {
    expect(rules()).toEqual({ decks: 8, cutCard: null, banker: { rule: 'commission', commissionBps: 500 }, rounding: 'refuse', tiePays: 8, pairPays: 11, eitherPairPays: null, dragonBonus: null });
    expect(rules(rules(ALL))).toEqual(rules(ALL));
    expect(rules({ banker: { rule: 'commission' } }).banker).toEqual({ rule: 'commission', commissionBps: 500 });
  });
  it.each([{ decks: 1 }, { decks: 7 }, { cutCard: 0 }, { cutCard: 412 }, { cutCard: 307, decks: 6, extra: 1 }, { cutCard: 308, decks: 6 }, { banker: { rule: 'no-commission', commissionBps: 5 } }, { banker: { rule: 'free' } }, { banker: { rule: 'commission', commissionBps: 2_001 } },
    { rounding: 'up' }, { tiePays: 0 }, { tiePays: 8.5 }, { pairPays: '11' }, { dragonBonus: { natural: 1, by: [1, 2, 4, 6, 10] } }, { dragonBonus: { natural: 1, by: [30, 10, 6, 4, 2, 1], x: 1 } }])('refuses %j', (game) => expect(RulesSchema.safeParse(game).success).toBe(false));
  it('the bounds that come with the platform accept all bets, and refuse a banker without commission or reduction', () => {
    for (const decks of [6, 8]) for (const banker of [{ rule: 'commission' }, { rule: 'no-commission' }]) expect(checkRtp(baccarat, configOf({ ...ALL, decks, banker })), `${decks}`).toMatchObject({ ok: true, minBps: 8_500, maxBps: 9_900 });
    expect(checkRtp(baccarat, configOf({ banker: { rule: 'commission', commissionBps: 0 } })).betTypes.filter((b) => !b.ok).map((b) => b.betType)).toEqual(['banker']);
  });
  it('stakes that are rounded down count as what they return, at the worst stake that the limits allow', () => {
    const down = (min: string, max = '100000', over: object = {}) => checkRtp(baccarat, configOf({ rounding: 'down' }, { currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '1', max: '100' }, banker: { min, max } } }, EUR: { exposureCap: '1000000', limits: { default: { min: '100', max: '1000' } } } }, ...over }));
    const wrong = (r: ReturnType<typeof down>) => r.betTypes.filter((b) => !b.ok);
    // One unit on the banker gets one unit back when it wins.
    expect(wrong(down('1'))).toMatchObject([{ betType: 'banker', lowest: { currency: 'USD', stake: '1' } }]);
    expect(Number(wrong(down('1'))[0]!.lowest!.returned) / Number(wrong(down('1'))[0]!.lowest!.staked)).toBeCloseTo(0.5537, 3);
    // 20 is paid exactly, 21 is not.
    const strict = { rtpBounds: { minBps: 9_750, maxBps: 9_900 } };
    const only = (min: string, max: string) => checkRtp(baccarat, configOf({ rounding: 'down' }, { currencies: { USD: { exposureCap: '1000000', limits: { banker: { min, max } } } }, ...strict })).betTypes.find((b) => b.betType === 'banker')!;
    expect(only('20', '20').ok).toBe(true);
    expect(only('20', '21')).toMatchObject({ ok: false, lowest: { stake: '21' } });
    expect(only('40', '100000')).toMatchObject({ ok: true });
    expect(down('20').ok).toBe(true);
    expect(checkRtp(baccarat, configOf({})).betTypes.every((b) => b.lowest === undefined), 'nothing is rounded').toBe(true);
    // A bet that no currency offers has no stake that could be rounded.
    expect(checkRtp(baccarat, configOf({ rounding: 'down' }, { currencies: { USD: { exposureCap: '1000', limits: { player: { min: '1', max: '10' } } } } })).ok).toBe(true);
  });
  it('the value of a card', () => expect(['AS', '2H', '9D', 'TC', 'JS', 'QS', 'KS'].map(pointsOf)).toEqual([1, 2, 9, 0, 0, 0, 0]));
});
