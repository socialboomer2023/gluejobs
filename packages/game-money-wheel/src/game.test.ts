import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { DrawValue } from '@gp/contracts';
import { GameContractError, parseGameConfig, planOf, resolveChecked, secondStage, showTime, worstCase, type PaidBet, type PlanDraw } from '@gp/game-sdk';
import { ORACLE_KINDS, chains } from '../test/oracle';
import { BONUS_GAMES, EXAMPLE_WHEEL, KINDS, moneyWheel, type Kind, type Wheel } from './index';
import { scriptedWheel } from './testing';

const configOf = (game: object = EXAMPLE_WHEEL, maxWin?: string) => parseGameConfig(moneyWheel, { currencies: { USD: { exposureCap: '100000000000', ...(maxWin ? { maxWin } : {}), limits: { default: { min: '1', max: '100000' } } } }, game });
const config = configOf();
const w = EXAMPLE_WHEEL;
const STAKES: Record<string, bigint> = { number_1: 100n, number_2: 101n, number_5: 103n, number_10: 107n, coin_flip: 109n, target_hunt: 113n, pachinko: 127n, grand_wheel: 131n };
const bets: PaidBet[] = KINDS.map((k) => ({ betId: k, betType: k, amount: STAKES[k]!, selection: { type: k }, payee: { player: 'p', currency: 'USD' } }));
const NONE = KINDS.length;
const spin = (segment: Kind | number, slot: number = NONE, times = 0): PlanDraw[] => [
  { purpose: 'top_slot_segment', drawSeq: 0, value: slot }, { purpose: 'top_slot_multiplier', drawSeq: 0, value: times }, { purpose: 'wheel', drawSeq: 0, value: typeof segment === 'number' ? segment : w.wheel.indexOf(segment) },
];
/** The draws of a bonus, in the order of its plan. What is missing at the end is drawn as 0 and must not matter. */
const further = (kind: keyof typeof BONUS_GAMES, values: DrawValue[], rules: Wheel = w): PlanDraw[] => {
  const seen = new Map<string, number>();
  return BONUS_GAMES[kind].plan(rules).map(({ purpose }, i) => { const drawSeq = seen.get(purpose) ?? 0; seen.set(purpose, drawSeq + 1); return { purpose, drawSeq, value: values[i] ?? 0 }; });
};
const plan = planOf(moneyWheel, 'r', config);
const play = (draws: PlanDraw[], b = bets, c = config) => resolveChecked(moneyWheel, { roundId: 'r', config: c, bets: b }, plan, draws);
const payouts = (r: ReturnType<typeof play>) => Object.fromEntries(r.payouts.map((p) => [p.betId, p.payout]));
/** By hand: the stake and N times it for the kind that has come out, nothing for all others. */
const expected = (kind: string, n: number) => Object.fromEntries(ORACLE_KINDS.map((k) => [k, k === kind ? STAKES[k]! + STAKES[k]! * BigInt(n) : 0n]));
const identity = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('the rules', () => {
  it('has a wheel of 54: 21, 13, 7 and 4 numbers, and 4, 2, 2 and 1 bonuses, none of which is next to another', () => {
    expect(KINDS.map((k) => w.wheel.filter((s) => s === k).length)).toEqual([21, 13, 7, 4, 4, 2, 2, 1]);
    expect(w.wheel).toHaveLength(54);
    const at = w.wheel.flatMap((k, i) => (k.startsWith('number') ? [] : [i]));
    at.forEach((i, n) => expect((at[(n + 1) % at.length]! - i + 54) % 54).toBeGreaterThanOrEqual(5));
  });
  it('draws the top slot, then the wheel, and nothing else before the wheel has stopped', () => {
    expect(plan.map((p) => [p.spec.kind, p.spec.purpose])).toEqual([['weighted', 'top_slot_segment'], ['weighted', 'top_slot_multiplier'], ['int', 'wheel']]);
    expect(plan[0]!.spec).toMatchObject({ weights: [120, 126, 72, 50, 70, 70, 60, 60, 372] });
    expect(planOf(moneyWheel, 'r', configOf({ ...w, topSlot: null })).map((p) => p.spec)).toEqual([{ kind: 'int', purpose: 'wheel', min: 0, max: 53 }]);
  });
  it.each<[string, object]>([
    ['a wheel without a kind', { wheel: w.wheel.map((k) => (k === 'grand_wheel' ? 'number_1' : k)) }], ['an unknown segment', { wheel: [...w.wheel, 'x'] }], ['a wheel that is too small', { wheel: [...KINDS].slice(1) }], ['no weight', { topSlot: { ...w.topSlot, none: 0 } }],
    ['a top slot without a kind', { topSlot: { ...w.topSlot, segments: { number_1: 1 } } }], ['half a multiplier', { coinFlip: { multipliers: [{ value: 2.5, weight: 1 }] } }], ['a multiplier twice', { coinFlip: { multipliers: [{ value: 2, weight: 1 }, { value: 2, weight: 1 }] } }],
    ['one cell', { targetHunt: { multipliers: [{ value: 2, count: 1 }] } }], ['201 cells', { targetHunt: { multipliers: [{ value: 2, count: 200 }, { value: 3, count: 1 }] } }], ['slots that never pay', { pachinko: { slots: ['double', 'double', 'double', 3], maxDrops: 2 } }],
    ['a triple slot', { pachinko: { slots: [1, 2, 3, 'triple'], maxDrops: 2 } }], ['no drop', { pachinko: { ...w.pachinko, maxDrops: 0 } }], ['too many spins', { grandWheel: { ...w.grandWheel, maxSpins: 11 } }],
    ['a limit below the highest number', { maxMultiplier: 9 }], ['a time that is too long', { show: { ...w.show, spinMs: 120_001 } }], ['a bonus without a time', { show: { ...w.show, bonusMs: { coin_flip: 1 } } }], ['a field nobody knows', { hidden: 1 }],
  ])('refuses %s', (_what, change) => { expect(() => configOf({ ...w, ...change })).toThrow('invalid game configuration'); });
});

describe('a bet', () => {
  it('is on a kind of segment, and on nothing else', () => {
    for (const type of KINDS) expect(moneyWheel.validateBet({ selection: { type }, amount: 1n }, w)).toEqual({ ok: true, betType: type, position: type, selection: { type } });
    for (const bad of [null, 'pachinko', {}, { type: 'number_3' }, { type: 'constructor' }, [], { type: ['number_1'] }]) expect(moneyWheel.validateBet({ selection: bad, amount: 1n }, w), JSON.stringify(bad)).toMatchObject({ ok: false });
  });
  it('cannot carry a choice for the bonus: there is nothing that a player could decide', () => {
    for (const choice of [{ pick: 3 }, { target: 3 }, { flapper: 'green' }, { side: 'red' }, { slot: 1 }]) expect(moneyWheel.validateBet({ selection: { type: 'target_hunt', ...choice }, amount: 1n }, w)).toMatchObject({ ok: false });
  });
});

describe('what a round pays', () => {
  it('each of the 54 segments, with each name and each multiplier of the top slot', () => {
    let n = 0;
    for (const [index, kind] of w.wheel.entries()) {
      if (!kind.startsWith('number')) continue;
      for (let slot = 0; slot <= NONE; slot++) for (const [t, { value }] of w.topSlot!.multipliers.entries()) {
        const r = play(spin(index, slot, t));
        const pays = Number(kind.slice(7)) * (ORACLE_KINDS[slot] === kind ? value : 1);
        expect(payouts(r)).toEqual(expected(kind, pays));
        expect(r.results).toEqual({ topSlot: { segment: ORACLE_KINDS[slot] ?? null, multiplier: value }, wheel: { index, segment: kind }, topSlotHit: ORACLE_KINDS[slot] === kind, bonus: null, multiplier: pays, limited: false });
        n++;
      }
    }
    expect(n).toBe(45 * 9 * 10);
  });
  /** A top slot that names the kind, one that names another, and none; with every multiplier. */
  const slots = (kind: Kind) => w.topSlot!.multipliers.flatMap(({ value }, t) => [[KINDS.indexOf(kind), t, value], [(KINDS.indexOf(kind) + 1) % NONE, t, 1], [NONE, t, 1]] as const);
  it('coin flip: every multiplier on red and blue, and both sides', () => {
    const m = w.coinFlip.multipliers;
    for (const [red, r] of m.entries()) for (const [blue, b] of m.entries()) for (const side of [0, 1]) {
      const [slot, t, times] = slots('coin_flip')[(red * 7 + blue * 3 + side) % 30]!;
      const o = play([...spin('coin_flip', slot, t), ...further('coin_flip', [red, blue, side])]);
      const value = side === 0 ? r.value : b.value;
      expect(payouts(o)).toEqual(expected('coin_flip', value * times));
      expect(o.results.bonus).toEqual({ type: 'coin_flip', multiplier: value, red: r.value, blue: b.value, side: side === 0 ? 'red' : 'blue' });
    }
  });
  it('target hunt: every cell of a shuffled grid, with every multiplier of the top slot', () => {
    const cells = w.targetHunt.multipliers.flatMap((m) => Array.from({ length: m.count }, () => m.value));
    const order = identity(48).map((i) => (i * 29 + 5) % 48);
    for (let target = 0; target < 48; target++) for (const [slot, t, times] of slots('target_hunt')) {
      const o = play([...spin('target_hunt', slot, t), ...further('target_hunt', [order, target])]);
      expect(payouts(o)).toEqual(expected('target_hunt', cells[order[target]!]! * times));
      expect(o.results.bonus).toMatchObject({ multiplier: cells[order[target]!], target, grid: order.map((i) => cells[i]) });
    }
  });
  const walk = (kind: 'pachinko' | 'grand_wheel', rules: Wheel, head: DrawValue) => {
    const [places, most] = kind === 'pachinko' ? [rules.pachinko.slots, rules.pachinko.maxDrops] : [rules.grandWheel.segments, rules.grandWheel.maxSpins];
    const paying = places.flatMap((p, i) => (typeof p === 'number' ? [i] : []));
    const c = configOf(rules);
    const all = chains(places, most);
    for (const [i, { path, value }] of all.entries()) {
      const [slot, t, times] = slots(kind)[i % 30]!;
      // The last try is a number among the places that pay.
      const drawn = path.map((at, n) => (n === most - 1 ? paying.indexOf(at) : at));
      const draws = [...spin(kind, slot, t), ...further(kind, [head, ...drawn], rules)];
      const o = resolveChecked(moneyWheel, { roundId: 'r', config: c, bets }, planOf(moneyWheel, 'r', c), draws);
      const pays = Math.min(value * times, rules.maxMultiplier);
      if (o.results.multiplier !== pays || o.payouts.some((p) => p.payout !== expected(kind, pays)[p.betId])) throw new Error(`${kind} ${path.join()} with ${times}: ${JSON.stringify(o.results)}`);
      expect(o.results).toMatchObject({ limited: value * times > rules.maxMultiplier, bonus: { multiplier: value, [kind === 'pachinko' ? 'drops' : 'spins']: path } });
    }
    return all.length;
  };
  it('pachinko: every way through the doubles', () => { expect(walk('pachinko', w, identity(16))).toBe(14 * 63); });
  it('grand wheel: every way through doubles and triples, up to three, and up to the limit', () => {
    expect(walk('grand_wheel', { ...w, grandWheel: { ...w.grandWheel, maxSpins: 4 } }, 1)).toBe(58 * (1 + 6 + 36 + 216));
    const deep = { ...w, grandWheel: { segments: [10, 200, 'double', 'triple', 'triple', 7] as Wheel['grandWheel']['segments'], maxSpins: 7 } };
    expect(walk('grand_wheel', deep, 2)).toBe(3 * (3 ** 7 - 1) / 2);
  });
  it('the limit for a multiplier is exact', () => {
    const at = (maxMultiplier: number) => resolveChecked(moneyWheel, { roundId: 'r', config: configOf({ ...w, maxMultiplier }), bets }, plan, spin('number_10', 3, 9)).results;
    expect([at(500), at(499), at(501)]).toMatchObject([{ multiplier: 500, limited: false }, { multiplier: 499, limited: true }, { multiplier: 500, limited: false }]);
  });
  it('tries after the one that pays decide nothing', () => {
    const a = play([...spin('pachinko'), ...further('pachinko', [identity(16), 14, 3, 1, 2, 3, 4])]);
    const b = play([...spin('pachinko'), ...further('pachinko', [identity(16), 14, 3, 14, 15, 0, 13])]);
    expect(a).toEqual(b);
    expect(a.results.bonus).toMatchObject({ drops: [14, 3], factor: 2, multiplier: 10 });
  });
  it('which flapper counts makes no difference to what it pays', () => {
    const [a, b, c] = [0, 1, 2].map((f) => play([...spin('grand_wheel'), ...further('grand_wheel', [f, 9, 17, 0])]));
    expect([a!.payouts, c!.payouts]).toEqual([b!.payouts, b!.payouts]);
    expect(a!.results.multiplier).toBe(200 * 2 * 3);
  });
});

describe('the second stage', () => {
  const after = (kind: Kind, c = config) => secondStage(moneyWheel, 'r', c, plan, spin(kind, 4, 2));
  it('comes only with a bonus, when the wheel has stopped, and tells nothing of what is to come', () => {
    for (const k of KINDS.slice(0, 4)) expect(after(k)).toBeNull();
    for (const k of KINDS.slice(4)) expect(after(k)).toMatchObject({ waitMs: 9_000, results: { topSlot: { segment: 'coin_flip', multiplier: 4 }, wheel: { segment: k }, topSlotHit: k === 'coin_flip' } });
    expect(Object.keys(after('pachinko')!.results)).toEqual(['topSlot', 'wheel', 'topSlotHit']);
  });
  it('has for each bonus its own draws in their order', () => {
    const names = (k: Kind) => after(k)!.plan.map((p) => `${p.spec.purpose} ${p.drawSeq}`);
    expect(names('coin_flip')).toEqual(['coin_red 0', 'coin_blue 0', 'coin_side 0']);
    expect(names('target_hunt')).toEqual(['hunt_grid 0', 'hunt_target 0']);
    expect(names('pachinko')).toEqual(['pachinko_slots 0', ...[0, 1, 2, 3, 4, 5].map((n) => `pachinko_drop ${n}`)]);
    expect(names('grand_wheel')).toEqual(['grand_flapper 0', ...[0, 1, 2, 3, 4, 5].map((n) => `grand_spin ${n}`)]);
    const range = (k: Kind) => after(k)!.plan.slice(1).map((p) => (p.spec as { max: number }).max);
    expect(range('pachinko'), 'the last one only on slots that pay').toEqual([15, 15, 15, 15, 15, 13]);
    expect(range('grand_wheel')).toEqual([63, 63, 63, 63, 63, 57]);
  });
  it('without its draws, or with those of another bonus, there is no result', () => {
    for (const draws of [spin('pachinko'), [...spin('pachinko'), ...further('coin_flip', [])], [...spin('number_1'), ...further('coin_flip', [])], [...spin('coin_flip'), ...further('coin_flip', [0, 0, 2])], [...spin('coin_flip'), ...further('coin_flip', []).reverse()]]) expect(() => play(draws)).toThrow(GameContractError);
  });
  it('takes longer to be shown with every further drop', () => {
    const time = (draws: PlanDraw[]) => showTime(moneyWheel, config, play(draws).results);
    expect([time(spin('number_1')), time([...spin('coin_flip'), ...further('coin_flip', [])]), time([...spin('pachinko'), ...further('pachinko', [identity(16), 0])]), time([...spin('pachinko'), ...further('pachinko', [identity(16), 14, 15, 0])]), time([...spin('grand_wheel'), ...further('grand_wheel', [0, 9, 0])])])
      .toEqual([9_000, 12_000, 13_000, 25_000, 20_000]);
  });
});

describe('the most that a round can cost', () => {
  it('is never exceeded, and is reached', () => {
    const most = (b: PaidBet[]) => moneyWheel.maxExposure(b as never, w);
    expect(KINDS.map((k) => most([bets.find((b) => b.betId === k)!]) / STAKES[k]!)).toEqual([51n, 101n, 251n, 501n, 5_001n, 12_501n, 20_001n, 20_001n]);
    expect(most(bets), 'only one kind can win').toBe(131n * 20_001n);
    expect(most([...bets, { ...bets[7]!, betId: 'again' }])).toBe(262n * 20_001n);
    expect(play([...spin('coin_flip', 4, 9), ...further('coin_flip', [10, 0, 0])]).payouts[4]!.payout).toBe(109n * 5_001n);
  });
  it('any bets, any draws: what is paid is what the kind pays, cut for each player to the unit', () => {
    const limited = configOf(w, '200000');
    const draw = fc.record({ index: fc.nat(53), slot: fc.nat(8), t: fc.nat(9), a: fc.nat(1000), b: fc.nat(1000), c: fc.nat(1000) });
    const bet = fc.record({ kind: fc.constantFrom(...KINDS), amount: fc.bigInt(1n, 30_000n), player: fc.constantFrom('p', 'q', 'r') });
    fc.assert(fc.property(draw, fc.array(bet, { maxLength: 12 }), ({ index, slot, t, a, b, c }, list) => {
      const own: PaidBet[] = list.map((x, i) => ({ betId: `b${i}`, betType: x.kind, amount: x.amount, selection: { type: x.kind }, payee: { player: x.player, currency: 'USD' } }));
      const kind = w.wheel[index]!;
      const head = spin(index, slot, t);
      const more = kind.startsWith('number') ? [] : secondStage(moneyWheel, 'r', limited, plan, head)!.plan.map((p, i) => ({ purpose: p.spec.purpose, drawSeq: p.drawSeq, value: p.spec.kind === 'shuffle' ? identity(p.spec.n) : ([a, b, c][i % 3]! % (p.spec.kind === 'weighted' ? p.spec.weights.length : (p.spec as { max: number }).max + 1)) }));
      const r = play([...head, ...more], own, limited);
      const n = BigInt(r.results.multiplier as number) + 1n;
      for (const player of ['p', 'q', 'r']) {
        const mine = r.payouts.filter((_, i) => list[i]!.player === player);
        const due = list.filter((x) => x.player === player && x.kind === kind).reduce((s, x) => s + x.amount * n, 0n);
        expect(mine.reduce((s, p) => s + p.payout, 0n)).toBe(due < 200_000n ? due : 200_000n);
      }
      r.payouts.forEach((p, i) => {
        const due = list[i]!.kind === kind ? list[i]!.amount * n : 0n;
        expect(p.full ?? p.payout).toBe(due);
        if (p.full !== undefined) expect(p.full > p.payout).toBe(true);
        expect(p.payout <= worstCase(moneyWheel, limited, own[i]!, 'USD')).toBe(true);
      });
    }), { numRuns: 2_000, seed: 20270102 });
  });
});

describe('the wheel for tests', () => {
  const raw = (script: object) => ({ currencies: { USD: { exposureCap: '100000000000', limits: { default: { min: '1', max: '100' } } } }, game: { ...w, script } });
  it('replaces the draws that are named, in both stages, and survives storage', () => {
    const c = parseGameConfig(scriptedWheel, raw({ wheel: [w.wheel.indexOf('pachinko')], top_slot_segment: [6], top_slot_multiplier: [0], pachinko_drop: [14, 0] }));
    expect(parseGameConfig(scriptedWheel, JSON.parse(JSON.stringify(c.json))).json).toEqual(c.json);
    const p = planOf(scriptedWheel, 'r', c);
    expect(secondStage(scriptedWheel, 'r', c, p, spin('number_1'))).toMatchObject({ results: { wheel: { segment: 'pachinko' }, topSlotHit: true } });
    const r = resolveChecked(scriptedWheel, { roundId: 'r', config: c, bets }, p, [...spin('number_1'), ...further('pachinko', [identity(16), 1, 1, 1, 1, 1, 1])]);
    expect(r.results).toMatchObject({ multiplier: 3 * 2 * 2, bonus: { drops: [14, 0] } });
  });
  it('refuses values that no draw can have', () => {
    for (const script of [{ wheel: [54] }, { wheel: [0, 0] }, { coin_side: [2] }, { unknown: [0] }, { hunt_grid: [[0, 0]] }, { pachinko_drop: [0, 0, 0, 0, 0, 14] }]) expect(() => parseGameConfig(scriptedWheel, raw(script)), JSON.stringify(script)).toThrow('invalid game configuration');
    expect(() => parseGameConfig(moneyWheel, raw({}))).toThrow();
  });
});
