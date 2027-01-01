import { describe, expect, it } from 'vitest';
import { EXAMPLE_WHEEL } from '@gp/game-money-wheel';
import { next } from './beats';
import type { Bonus, Kind, Result, Round, Show as Times, Spin, WheelRules } from './wheelModel';
import { START, bonusTime, follow, rest, type Beat, type Show } from './wheelShow';

const times = EXAMPLE_WHEEL.show as Times;
const rules = EXAMPLE_WHEEL as WheelRules;
const spinAt = (segment: Kind, slot: Spin['topSlot'] = { segment: 'number_5', multiplier: 7 }): Spin => ({ topSlot: slot, wheel: { index: EXAMPLE_WHEEL.wheel.indexOf(segment), segment }, topSlotHit: slot?.segment === segment });
const resultOf = (s: Spin, bonus: Bonus | null, multiplier = 5): Result => ({ ...s, bonus, multiplier, limited: false });
const open: Round = { roundId: 'r', sequence: 1, state: 'OPEN', closesAt: 'x', config: 'w@1', spin: null, result: null };
const play = (...rounds: Round[]): { beats: Beat[]; show: Show; perRound: Beat[][] } => {
  let show = START;
  const beats: Beat[] = [];
  const perRound: Beat[][] = [];
  for (const r of rounds) {
    show = follow(show, r, { instant: false, rules });
    const own: Beat[] = [];
    for (; show.queue.length > 0; show = next(show)) own.push(show.now);
    perRound.push(own);
    beats.push(...own, show.now);
  }
  return { beats, show, perRound };
};
const length = (beats: Beat[]) => beats.reduce((a, b) => a + b.ms, 0);
const BONUSES: Record<string, Bonus> = {
  coin_flip: { type: 'coin_flip', red: 91, blue: 92, side: 'blue', multiplier: 92 },
  target_hunt: { type: 'target_hunt', grid: Array.from({ length: 48 }, (_, i) => 1_000 + i), target: 7, multiplier: 1_007 },
  pachinko: { type: 'pachinko', slots: [93, 'double', 94, 95], drops: [1, 1, 2], factor: 4, multiplier: 376 },
  grand_wheel: { type: 'grand_wheel', flapper: 2, spins: [9, 17, 0], factor: 6, multiplier: 1_200 },
};

describe('a number', () => {
  const s = spinAt('number_5');
  const { beats, perRound } = play(open, { ...open, state: 'LOCKED' }, { ...open, state: 'RESOLVED', spin: s, result: resultOf(s, null, 35) });
  it('comes after the last bet, the top slot, and the stop of the wheel, in this order', () => {
    expect(beats.map((b) => b.say)).toEqual(['Place your bets', 'No more bets', 'No more bets', 'The wheel turns, and so does the top slot', 'Top slot: 7 times on 5', 'Where will it stop?', '5 pays 35 to 1, with 7 times from the top slot', '5 pays 35 to 1, with 7 times from the top slot']);
  });
  it('is told to the page no sooner than it is shown', () => {
    const spinning = perRound[2]!;
    expect(spinning.map((b) => b.scene.topSlot)).toEqual(['turning', s.topSlot, s.topSlot, s.topSlot]);
    expect(spinning.map((b) => [b.scene.wheel.motion, b.scene.wheel.index, b.scene.wheel.stopped])).toEqual([['free', null, false], ['free', null, false], ['slowing', s.wheel.index, false], [null, s.wheel.index, true]]);
    expect(spinning.slice(0, 3).every((b) => b.scene.result === null)).toBe(true);
  });
  it('takes no longer than the table waits, whatever that is', () => {
    for (const spinMs of [9_000, 3_000, 400]) {
      let show = follow(START, open, { instant: false, rules: { ...rules, show: { ...times, spinMs } } });
      show = follow(show, { ...open, state: 'RESOLVED', spin: s, result: resultOf(s, null) }, { instant: false, rules: { ...rules, show: { ...times, spinMs } } });
      expect(length([show.now, ...show.queue])).toBeLessThanOrEqual(spinMs);
    }
  });
});

describe('a bonus', () => {
  const story = (kind: string) => {
    const s = spinAt(kind as Kind);
    return play(open, { ...open, state: 'LOCKED' }, { ...open, state: 'BONUS', spin: s }, { ...open, state: 'RESOLVED', spin: s, result: resultOf(s, BONUSES[kind]!, BONUSES[kind]!.multiplier) });
  };
  it.each(Object.keys(BONUSES))('%s: the page waits at the stopped wheel, and has nothing of the bonus until the server tells it', (kind) => {
    const { beats, show } = story(kind);
    const waiting = beats.find((b) => b.say.endsWith('The bonus begins'))!;
    expect(waiting.scene).toMatchObject({ wheel: { stopped: true }, result: null, bonus: { type: kind } });
    expect(JSON.stringify(waiting.scene)).not.toMatch(/9[1-5]|10\d\d/);
    expect(show.now.scene.result!.bonus).toEqual(BONUSES[kind]);
  });
  it.each(Object.keys(BONUSES))('%s: is over when the table goes on', (kind) => {
    const { perRound } = story(kind);
    expect(length(perRound[3]!)).toBeLessThanOrEqual(bonusTime(BONUSES[kind]!, times));
    expect(length(perRound[3]!), 'and has time to be looked at').toBeGreaterThan(8_000);
    const hasty = { ...rules, show: { ...times, bonusMs: { coin_flip: 900, target_hunt: 900, pachinko: 900, grand_wheel: 900 }, repeatMs: 100 } };
    const s = spinAt(kind as Kind);
    let show = follow(START, { ...open, state: 'BONUS', spin: s }, { instant: false, rules: hasty });
    show = follow(show, { ...open, state: 'RESOLVED', spin: s, result: resultOf(s, BONUSES[kind]!) }, { instant: false, rules: hasty });
    expect(length([show.now, ...show.queue]), 'whatever that is').toBeLessThanOrEqual(1_100);
  });
  it('has more time with every further drop or spin, as the server has it', () => {
    expect(Object.values(BONUSES).map((b) => bonusTime(b, times))).toEqual([12_000, 16_000, 13_000 + 2 * 6_000, 14_000 + 2 * 6_000]);
  });
  const scenes = (kind: string) => story(kind).perRound[3]!.map((b) => b.scene.bonus as any);
  it('coin flip: red, blue, the coin in the air, and only then the side', () => {
    expect(scenes('coin_flip').map((s) => [s.red, s.blue, s.turning, s.side])).toEqual([[null, null, false, null], [91, null, false, null], [91, 92, false, null], [91, 92, true, null], [91, 92, false, 'blue'], [91, 92, false, 'blue']]);
  });
  it('target hunt: the target before what it hides', () => {
    const all = scenes('target_hunt');
    expect(all.map((s) => [s.picking, s.target, s.grid !== null])).toEqual([[true, null, false], [false, null, false], [false, 7, false], [false, 7, true], [false, 7, true]]);
  });
  it('pachinko: every drop by itself, and the doubled slots only with the next one', () => {
    expect(scenes('pachinko').map((s) => [s.falling, s.landed, s.factor])).toEqual([[null, null, 1], [1, null, 1], [null, 1, 1], [1, null, 2], [null, 1, 2], [2, null, 4], [null, 2, 4], [null, 2, 4]]);
  });
  it('grand wheel: it turns freely before it slows down to its place', () => {
    expect(scenes('grand_wheel').map((s) => [s.motion, s.at, s.factor]).slice(0, 7)).toEqual([[null, null, 1], ['free', null, 1], ['slowing', 9, 1], [null, 9, 1], ['free', null, 2], ['slowing', 17, 2], [null, 17, 2]]);
  });
});

describe('whoever does not see it from the beginning', () => {
  const s = spinAt('coin_flip');
  const done: Round = { ...open, state: 'RESOLVED', spin: s, result: resultOf(s, BONUSES.coin_flip!, 92) };
  it('sees at once what was told last: without motion, when coming late, or without the rules', () => {
    for (const o of [{ instant: true, rules }, { instant: false, rules: null }]) { const show = follow(follow(START, open, o), done, o); expect([show.queue, show.now]).toEqual([[], rest(done)]); }
    expect(follow(START, done, { instant: false, rules })).toMatchObject({ queue: [], now: { scene: { result: { multiplier: 92 } } } });
  });
  it('who comes during the bonus still sees the bonus', () => {
    const bonus: Round = { ...open, state: 'BONUS', spin: s };
    const show = follow(follow(START, bonus, { instant: false, rules }), done, { instant: false, rules });
    expect(show.now.say).toBe('Coin Flip: each side gets a multiplier');
  });
  it('a round that was called off shows nothing of it', () => {
    expect(rest({ ...open, state: 'VOIDED', spin: s })).toMatchObject({ say: 'This round was called off', scene: { bonus: null, result: null, wheel: { index: null } } });
  });
  it('a new round drops what is left of the old one', () => {
    let show = follow(follow(START, open, { instant: false, rules }), done, { instant: false, rules });
    expect(show.queue.length).toBeGreaterThan(3);
    show = follow(show, { ...open, roundId: 'r2', sequence: 2 }, { instant: false, rules });
    expect([show.queue, show.now.say]).toEqual([[], 'Place your bets']);
  });
});
