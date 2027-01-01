import { describe, expect, it } from 'vitest';
import { EXAMPLE_WHEEL, KINDS, wheelRtp } from '@gp/game-money-wheel';
import {
  WHEEL_KINDS, angleOf, applyWheelEvent, cellCount, countsOf, lowestReturnOf, newerRound, offeredKinds, paysText, puckPath, resultText, returnOf, segmentPath, slotText, wheelRoundOf, type Result, type Round, type RoundAnswer, type WheelRules, type WheelTableRules,
} from './wheelModel';

const rules = EXAMPLE_WHEEL as WheelRules;
const spin = { topSlot: { segment: 'pachinko' as const, multiplier: 5 }, wheel: { index: 10, segment: 'pachinko' as const }, topSlotHit: true };
const result: Result = { ...spin, bonus: { type: 'pachinko', multiplier: 10, slots: [5, 'double', 7], drops: [1, 0], factor: 2 }, multiplier: 50, limited: false };
const answer = (o: Partial<RoundAnswer> = {}): RoundAnswer => ({ roundId: 'r1', sequence: 1, state: 'OPEN', closesAt: 'x', serverTime: 'x', configKey: 'w', configVersion: 1, results: null, ...o });

describe('a round at the wheel', () => {
  it('knows the same kinds as the game, in its order', () => { expect(WHEEL_KINDS).toEqual(KINDS); });
  it('goes from the bets to the stop of the wheel to the result, by answers or by events, and never back', () => {
    let r: Round | null = null;
    r = applyWheelEvent(r, 'round.opened', { roundId: 'r1', sequence: 1, closesAt: 'x', configKey: 'w', configVersion: 1 });
    expect(r).toEqual(wheelRoundOf(answer()));
    r = applyWheelEvent(r, 'round.locked', { roundId: 'r1' });
    r = applyWheelEvent(r, 'round.bonus', { roundId: 'r1', results: spin });
    expect(r).toMatchObject({ state: 'BONUS', spin, result: null });
    expect(wheelRoundOf(answer({ state: 'BONUS', bonus: { results: spin } }))).toEqual(r);
    r = applyWheelEvent(r, 'round.resolved', { roundId: 'r1', results: result });
    expect(r).toMatchObject({ state: 'RESOLVED', spin, result });
    expect(applyWheelEvent(r, 'round.bonus', { roundId: 'r1', results: spin }), 'late').toEqual(r);
    expect(newerRound(r, wheelRoundOf(answer({ state: 'BONUS', bonus: { results: spin } })))).toEqual(r);
    expect(applyWheelEvent(r, 'round.settled', { roundId: 'r0' }), 'of another round').toBe(r);
    expect(applyWheelEvent(r, 'round.opened', { roundId: 'r2', sequence: 2, closesAt: 'y' })).toMatchObject({ roundId: 'r2', state: 'OPEN', spin: null, result: null });
  });
});

describe('the rules in words', () => {
  it('says what a bet pays, from the configuration', () => {
    expect(WHEEL_KINDS.map((k) => paysText(k, rules))).toEqual(['1 to 1', '2 to 1', '5 to 1', '10 to 1', '2 to 100 to 1', '5 to 250 to 1', '3 to 2080 to 1', '10 to 20000 to 1']);
    expect(cellCount(rules)).toBe(48);
  });
  it('shows the returns that the server works out, and lower ones at the highest stake', () => {
    const t: WheelTableRules = {
      configKey: 'w', configVersion: 1, rules, limits: { DEMO: { coin_flip: { min: '1', max: '2' }, number_1: { min: '1', max: '2' } } },
      rtp: wheelRtp(EXAMPLE_WHEEL).map((e) => ({ betType: e.betType, returned: String(e.returned), staked: String(e.staked) })), lowest: [{ currency: 'DEMO', betType: 'coin_flip', stake: '2', returned: '90', staked: '100' }],
    };
    expect([returnOf(t, 'number_1'), returnOf(t, 'grand_wheel'), lowestReturnOf(t, 'coin_flip', 'DEMO'), lowestReturnOf(t, 'number_1', 'DEMO'), lowestReturnOf(t, 'coin_flip', 'FUN')]).toEqual(['96.02 %', '94.87 %', '90.00 %', null, null]);
    expect([offeredKinds(t, 'DEMO'), offeredKinds(t, 'FUN')]).toEqual([['number_1', 'coin_flip'], []]);
  });
  it('says what came out', () => {
    expect(resultText(result)).toBe('Pachinko pays 50 to 1, with 5 times from the top slot');
    expect([slotText(spin.topSlot), slotText({ segment: null, multiplier: 2 }), slotText(null)]).toEqual(['Top slot: 5 times on Pachinko', 'Top slot: no match', '']);
    expect(countsOf([result, result])).toMatchObject({ pachinko: 2, number_1: 0 });
  });
});

describe('the picture', () => {
  it('brings each segment under the pointer', () => {
    for (let i = 0; i < 54; i++) expect(((angleOf(i, 54) + ((i + 0.5) * 360) / 54) % 360) + 0).toBeCloseTo(0);
    expect(segmentPath(0, 4, 1, 2)).toBe('M0.00 -1.00L0.00 -2.00A2 2 0 0 1 2.00 -0.00L1.00 -0.00A1 1 0 0 0 0.00 -1.00Z');
  });
  it('lets the puck end in the slot that was drawn, whatever its way', () => {
    for (let target = 0; target < 16; target++) for (let salt = 0; salt < 7; salt++) {
      const way = puckPath(target, 16, 9, salt);
      expect(way.at(-1)).toBe(target + 0.5);
      expect(way.every((x) => x >= 0.5 && x <= 15.5)).toBe(true);
      expect(way).toHaveLength(10);
    }
  });
});
