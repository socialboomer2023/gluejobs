import { describe, expect, it } from 'vitest';
import { allSelections, coveredNumbers, europeanRoulette, DEFAULT_PAYOUTS } from '@gp/game-roulette';
import { ALL_SPOTS, INSIDE_SPOTS, ODDS, applyEvent, betsOf, colorOf, roundOf, selectionText, spotKey, stakeOn, totalOf, type Chips, type Round } from './roulette';

const config = europeanRoulette.configSchema.parse({});

describe('the layout', () => {
  it('has a place for every bet that the server knows, and none for others', () => {
    const drawn = ALL_SPOTS.map((s) => s.key).sort();
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(drawn).toEqual(allSelections().map((s) => spotKey(s)).sort());
    for (const s of ALL_SPOTS) expect(europeanRoulette.validateBet({ selection: s.selection, amount: 1n }, config), s.key).toMatchObject({ ok: true });
  });
  it('puts each chip where it touches exactly its numbers', () => {
    const cell = (n: number) => (n === 0 ? { x0: 0, x1: 3, y0: -1, y1: 0 } : { x0: (n - 1) % 3, x1: ((n - 1) % 3) + 1, y0: Math.floor((n - 1) / 3), y1: Math.floor((n - 1) / 3) + 1 });
    for (const s of INSIDE_SPOTS) {
      const { x, y } = s.at!;
      const touches = Array.from({ length: 37 }, (_, n) => n).filter((n) => { const c = cell(n); return x >= c.x0 && x <= c.x1 && y >= c.y0 && y <= c.y1; });
      // At the edge, a chip stands for the whole rows beside it.
      const expected = x === 0 ? [...new Set(touches.flatMap((n) => (n === 0 ? [0] : [n, n + 1, n + 2])))].sort((a, b) => a - b) : touches;
      expect(s.selection.numbers, s.key).toEqual(expected);
    }
  });
  it('shows the odds that the server pays by default, and the colours of the wheel', () => {
    expect(ODDS).toEqual(DEFAULT_PAYOUTS);
    for (const s of ALL_SPOTS.filter((x) => x.key === 'red')) expect([...coveredNumbers(s.selection as never)].every((n) => colorOf(n) === 'red')).toBe(true);
    expect(Array.from({ length: 37 }, (_, n) => colorOf(n)).filter((c) => c === 'red')).toHaveLength(18);
    expect(selectionText({ type: 'split', numbers: [1, 2] })).toBe('Split 1, 2');
    expect(selectionText({ type: 'dozen', index: 2 })).toBe('2nd 12');
  });
});

it('chips on one spot become one bet', () => {
  const chips: Chips = [{ spot: 'red', amount: 100n }, { spot: 'straight:17', amount: 50n }, { spot: 'red', amount: 25n }];
  expect(betsOf(chips).map((b) => [b.spot.key, b.amount])).toEqual([['red', 125n], ['straight:17', 50n]]);
  expect([totalOf(chips), stakeOn(chips, 'red'), stakeOn(chips, 'black')]).toEqual([175n, 125n, 0n]);
});

describe('the round', () => {
  const open: Round = { roundId: 'a', sequence: 1, state: 'OPEN', closesAt: 'x', number: null };
  it('moves forward with the events, whatever their order', () => {
    const locked = applyEvent(open, 'round.locked', { roundId: 'a' })!;
    const resolved = applyEvent(locked, 'round.resolved', { roundId: 'a', results: { number: 0 } })!;
    expect(resolved).toMatchObject({ state: 'RESOLVED', number: 0 });
    expect(applyEvent(resolved, 'round.locked', { roundId: 'a' })).toBe(resolved);
    const settledFirst = applyEvent(locked, 'round.settled', { roundId: 'a' })!;
    expect(applyEvent(settledFirst, 'round.resolved', { roundId: 'a', results: { number: 5 } })).toMatchObject({ state: 'SETTLED', number: 5 });
  });
  it('a later round replaces it, an earlier or unknown one does not', () => {
    expect(applyEvent(open, 'round.opened', { roundId: 'b', sequence: 2, closesAt: 'y' })).toEqual({ roundId: 'b', sequence: 2, state: 'OPEN', closesAt: 'y', number: null });
    expect(applyEvent({ ...open, sequence: 3 }, 'round.opened', { roundId: 'b', sequence: 2, closesAt: 'y' })).toMatchObject({ roundId: 'a' });
    expect(applyEvent(open, 'round.resolved', { roundId: 'z', results: { number: 5 } })).toBe(open);
    expect(applyEvent(null, 'round.locked', { roundId: 'a' })).toBeNull();
    expect(roundOf({ roundId: 'a', sequence: 1, state: 'SETTLED', closesAt: 'x', results: { number: 0 } })).toMatchObject({ number: 0 });
  });
});
