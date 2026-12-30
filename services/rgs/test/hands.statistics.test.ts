import { expect, it } from 'vitest';
import { simulate } from './hands.simulation';

/** The real generator with fixed seeds: the numbers are the same in every run. Checks for gross errors, no proof of fairness. */
it('200 000 hands with the real generator and the code that plays: the player of the model gets what the model says', async () => {
  const s = await simulate({ decks: 8 }, 5_000, 40, 'hands-1');
  console.log(`${s.hands} hands: ${(s.ev * 100).toFixed(3)} % +- ${(s.stdError * 100).toFixed(3)}, expected ${(s.expected.ev * 100).toFixed(3)} %`);
  expect(s.hands).toBe(200_000);
  expect(s.stdError).toBeLessThan(0.003);
  expect(Math.abs(s.ev - s.expected.ev)).toBeLessThan(4 * s.stdError);
  expect(Math.abs(s.staked - s.expected.staked!)).toBeLessThan(0.006);
  // Two of 8 * 52 cards: an ace and a ten.
  const natural = (2 * 32 * 128) / (416 * 415);
  expect(Math.abs(s.rounds.blackjacks / s.hands - natural)).toBeLessThan(4 * Math.sqrt((natural * (1 - natural)) / s.hands));
  expect(s.rounds.splits).toBeGreaterThan(3_000);
  expect(s.rounds.doubles).toBeGreaterThan(15_000);
}, 180_000);
