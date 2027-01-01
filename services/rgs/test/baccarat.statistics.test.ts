import { expect, it } from 'vitest';
import { chiSquare, chiSquarePValue } from '@gp/rng';
import { describeRun, simulate } from './baccarat.simulation';

/** The real generator with fixed seeds: the numbers are the same in every run. Checks for gross errors, no proof of fairness. */
it.each<[string, object, number]>([['commission', {}, 200_000], ['no commission, six decks', { decks: 6, banker: { rule: 'no-commission' } }, 100_000]])('rounds from shoes of the real generator, %s: every bet returns what the model says, and every pair of totals is as frequent', async (name, game, rounds) => {
  const s = await simulate(game, rounds, `baccarat ${name}`);
  console.log(describeRun(name, s));
  expect(s.rounds).toBeGreaterThanOrEqual(rounds);
  // A shoe of eight decks serves some eighty rounds.
  expect(s.rounds / s.shoes / ((game as { decks?: number }).decks ?? 8)).toBeCloseTo(9.9, 0);
  for (const [t, b] of Object.entries(s.bets)) expect(Math.abs(b.rtp - b.expected), t).toBeLessThan(4 * b.stdError);
  expect(s.bets.player.stdError).toBeLessThan(0.0035);
  expect(chiSquarePValue(chiSquare(s.outcomes.seen, s.outcomes.expected), s.outcomes.seen.length - 1)).toBeGreaterThan(0.001);
}, 180_000);
