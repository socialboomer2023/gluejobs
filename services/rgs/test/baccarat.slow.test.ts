import { expect, it } from 'vitest';
import { chiSquare, chiSquarePValue } from '@gp/rng';
import { describeRun, simulate } from './baccarat.simulation';

/** `npm run test:slow`: some minutes. */
it.each<[string, object, number]>([['eight decks, 5 % commission', {}, 4_000_000], ['eight decks, no commission', { banker: { rule: 'no-commission' } }, 2_000_000], ['six decks, tie 9 to 1', { decks: 6, tiePays: 9 }, 2_000_000]])('%s: every bet returns what the model says', async (name, game, rounds) => {
  const s = await simulate(game, rounds, name);
  console.log(describeRun(name, s));
  expect(s.rounds).toBeGreaterThanOrEqual(rounds);
  for (const [t, b] of Object.entries(s.bets)) expect(Math.abs(b.rtp - b.expected), t).toBeLessThan(4 * b.stdError);
  expect(chiSquarePValue(chiSquare(s.outcomes.seen, s.outcomes.expected), s.outcomes.seen.length - 1)).toBeGreaterThan(0.001);
}, 3_600_000);
