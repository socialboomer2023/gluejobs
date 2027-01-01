import { describe, expect, it } from 'vitest';
import { countByValue, shoeByValue } from '../test/oracle';
import { RulesSchema, baccarat, outcomeClasses } from './index';

const model = (game: object = {}) => new Map(baccarat.rtpModel(RulesSchema.parse(game)).map((e) => [e.betType, e]));
/** The house edge in percent, rounded to so many decimals with whole numbers. */
const edge = (e: { returned: bigint; staked: bigint }, decimals = 4): string => {
  const unit = 10n ** BigInt(decimals);
  const scaled = (2n * (e.staked - e.returned) * 100n * unit + e.staked) / (2n * e.staked);
  return `${scaled / unit}.${String(scaled % unit).padStart(decimals, '0')}`;
};
const ALL = { eitherPairPays: 5, dragonBonus: { natural: 1, by: [1, 2, 4, 6, 10, 30] } };
const same = (e: { returned: bigint; staked: bigint }, returned: bigint, staked: bigint) => expect(e.returned * staked, `${e.returned}/${e.staked}`).toBe(returned * e.staked);

describe('the odds', () => {
  it('are the published counts for eight decks', () => {
    const sum = (test: (c: ReturnType<typeof outcomeClasses>[number]) => boolean) => outcomeClasses(8).filter(test).reduce((a, c) => a + BigInt(c.ways), 0n);
    expect(sum((c) => c.banker > c.player)).toBe(2_292_252_566_437_888n);
    expect(sum((c) => c.player > c.banker)).toBe(2_230_518_282_592_256n);
    expect(sum((c) => c.player === c.banker)).toBe(475_627_426_473_216n);
    expect(sum(() => true)).toBe(416n * 415n * 414n * 413n * 412n * 411n);
    expect(sum((c) => c.banker === 6 && c.player < 6)).toBe(269_232_304_455_680n);
  });
  it('fit in numbers without loss', () => {
    for (const decks of [6, 8]) for (const c of outcomeClasses(decks)) expect(Number.isSafeInteger(c.ways) && c.ways > 0).toBe(true);
    expect(416n * 415n * 414n * 413n * 412n * 411n).toBeLessThan(BigInt(Number.MAX_SAFE_INTEGER));
  });
  it.each([6, 8])('agree with a count by values, in fractions, for %i decks: every pair of totals', (decks) => {
    const { ways, all } = countByValue(shoeByValue(decks));
    const mine = new Map<string, bigint>();
    for (const c of outcomeClasses(decks)) { const k = `${c.player}-${c.banker}${c.natural ? 'n' : ''}`; mine.set(k, (mine.get(k) ?? 0n) + BigInt(c.ways)); }
    expect(mine).toEqual(ways);
    expect([...ways.values()].reduce((a, b) => a + b, 0n)).toBe(all);
  });

  /** From the count by values and, for pairs, from a formula: nothing of the code under test. */
  it.each([6, 8])('and the return of every bet follows, for %i decks', (decks) => {
    const { ways, all } = countByValue(shoeByValue(decks));
    const over = (value: (p: number, b: number, natural: boolean) => bigint) => [...ways].reduce((a, [k, n]) => { const [, p, b, x] = /^(\d)-(\d)(n?)$/.exec(k)!; return a + n * value(Number(p), Number(b), x === 'n'); }, 0n);
    const m = model({ ...ALL, decks });
    same(m.get('player')!, over((p, b) => (p > b ? 2n : p === b ? 1n : 0n)), all);
    same(m.get('banker')!, over((p, b) => (b > p ? 195n : p === b ? 100n : 0n)), all * 100n);
    same(model({ decks, banker: { rule: 'no-commission' } }).get('banker')!, over((p, b) => (b > p ? (b === 6 ? 15n : 20n) : p === b ? 10n : 0n)), all * 10n);
    same(m.get('tie')!, over((p, b) => (p === b ? 9n : 0n)), all);
    const by = [0n, 0n, 0n, 0n, 2n, 3n, 5n, 7n, 11n, 31n];
    const dragon = (mine: number, other: number, natural: boolean) => (natural ? (mine > other ? 2n : mine === other ? 1n : 0n) : mine > other ? by[mine - other]! : 0n);
    same(m.get('player_dragon')!, over((p, b, n) => dragon(p, b, n)), all);
    same(m.get('banker_dragon')!, over((p, b, n) => dragon(b, p, n)), all);
    const [r, n] = [BigInt(4 * decks), BigInt(52 * decks)];
    for (const t of ['player_pair', 'banker_pair']) same(m.get(t)!, 12n * (r - 1n), n - 1n);
    const four = n * (n - 1n) * (n - 2n) * (n - 3n);
    const one = 13n * r * (r - 1n) * (n - 2n) * (n - 3n);
    const both = 13n * r * (r - 1n) * (r - 2n) * (r - 3n) + 13n * 12n * (r * (r - 1n)) ** 2n;
    same(m.get('either_pair')!, 6n * (2n * one - both), four);
  });

  it('in percent: the numbers that are known for this game', () => {
    const at = (game: object, type: string) => edge(model(game).get(type)!);
    expect({ banker: at({}, 'banker'), player: at({}, 'player'), tie: at({}, 'tie') }).toEqual({ banker: '1.0579', player: '1.2351', tie: '14.3596' });
    // 1 - 12 x 31/415. Mostly quoted as 10.36.
    expect(at({}, 'player_pair')).toBe('10.3614');
    expect(at({ banker: { rule: 'no-commission' } }, 'banker')).toBe('1.4581');
    expect({ banker: at({ decks: 6 }, 'banker'), player: at({ decks: 6 }, 'player'), tie: at({ decks: 6 }, 'tie'), pair: at({ decks: 6 }, 'banker_pair'), free: at({ decks: 6, banker: { rule: 'no-commission' } }, 'banker') })
      .toEqual({ banker: '1.0558', player: '1.2374', tie: '14.4382', pair: '11.2540', free: '1.4548' });
    expect([at(ALL, 'player_dragon'), at(ALL, 'banker_dragon'), at(ALL, 'either_pair')].map((x) => Number(x).toFixed(2))).toEqual(['2.65', '9.37', '13.71']);
  });

  /** The counts are the published ones, and every stake is tried, far beyond where the remainders begin again. */
  it.each<[string, object, (stake: bigint, six: boolean) => bigint]>([
    ['5 %', {}, (s) => (s * 195n) / 100n], ['4 %', { banker: { rule: 'commission', commissionBps: 400 } }, (s) => (s * 196n) / 100n],
    ['1.23 %', { banker: { rule: 'commission', commissionBps: 123 } }, (s) => (s * 19_877n) / 10_000n],
    ['without commission', { banker: { rule: 'no-commission' } }, (s, six) => (six ? (s * 3n) / 2n : 2n * s)],
  ])('the lowest return of a stake that is rounded down, %s', (_what, game, back) => {
    const [six, wins, ties] = [269_232_304_455_680n, 2_292_252_566_437_888n, 475_627_426_473_216n];
    const all = 416n * 415n * 414n * 413n * 412n * 411n;
    const returned = (s: bigint) => six * back(s, true) + (wins - six) * back(s, false) + ties * s;
    const r = RulesSchema.parse({ ...game, rounding: 'down' });
    for (const [min, max] of [[1n, 30_000n], [7n, 30_000n], [20n, 30_000n], [20n, 20n], [21n, 21n], [60n, 70n], [999n, 30_000n]] as const) {
      let worst = min;
      for (let s = min; s <= max; s++) if (returned(s) * worst < returned(worst) * s) worst = s;
      const found = baccarat.lowestReturn!('banker', { min, max }, r)!;
      expect(found.stake, `${min} to ${max}`).toBe(worst);
      same(found, returned(worst), all * worst);
    }
  });
  it('nothing else is ever rounded', () => {
    for (const rounding of ['refuse', 'down']) for (const type of ['player', 'tie', 'player_pair', 'either_pair', 'player_dragon']) expect(baccarat.lowestReturn!(type, { min: 1n, max: 100n }, RulesSchema.parse({ ...ALL, rounding }))).toBeNull();
    expect(baccarat.lowestReturn!('banker', { min: 1n, max: 100n }, RulesSchema.parse({}))).toBeNull();
    expect(baccarat.lowestReturn!('banker', { min: 1n, max: 100n }, RulesSchema.parse({ rounding: 'down', banker: { rule: 'commission', commissionBps: 0 } }))).toBeNull();
  });

  it('burning cards changes nothing: whatever the first card is, on average the next round has the same odds', () => {
    const shoe = shoeByValue(8);
    const whole = countByValue(shoe);
    const after = new Map<string, bigint>();
    // The cards that are laid aside are not seen, so they are like cards further back. Only the first one is known.
    for (let v = 0; v < 10; v++) for (const [k, n] of countByValue(shoe.map((c, i) => (i === v ? c - 1 : c))).ways) after.set(k, (after.get(k) ?? 0n) + BigInt(shoe[v]!) * n);
    expect(after.size).toBe(whole.ways.size);
    // All orders of seven cards: each way for six counts once for every card that can lie in front.
    for (const [k, n] of whole.ways) expect(after.get(k), k).toBe(n * (416n - 6n));
  });
});
