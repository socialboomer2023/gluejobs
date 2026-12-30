import { expect, it } from 'vitest';
import { cardOf } from '@gp/game-blackjack';
import { DeterministicSeedSource, RngEngine, chiSquare, chiSquarePValue, uniformityTest } from '@gp/rng';

/** The real generator with a fixed seed. A check for gross errors, no proof of fairness. In a file of its own, to run next to the others. */
it('50 000 shuffles with the real generator: every card is equally often in every place, and next to every other', async () => {
  const SHUFFLES = 50_000;
  const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource('shoes-1') });
  const places = Array.from({ length: 52 }, () => new Array<number>(52).fill(0));
  const pairs = new Array<number>(52 * 52).fill(0);
  let cycles = 0;
  for (let i = 0; i < SHUFFLES; i++) {
    const order = (await engine.evaluate({ kind: 'shuffle', purpose: 'shoe', n: 52 })) as number[];
    for (let place = 0; place < 52; place++) { places[place]![order[place]!]!++; if (order[place] === place) cycles++; }
    pairs[order[0]! * 52 + order[1]!]!++;
  }
  // Each place on its own; 52 tests at once, so that one alone may be a little unusual.
  const p = places.map((counts) => uniformityTest(counts).pValue);
  expect(Math.min(...p), 'the least of 52 p-values').toBeGreaterThan(0.001 / 52);
  expect(uniformityTest(places[0]!).pass, 'the first card').toBe(true);
  // All places together. The rows and columns of the table are fixed, so it has 51 * 51 degrees of freedom.
  const all = places.reduce((a, counts) => a + chiSquare(counts, new Array<number>(52).fill(SHUFFLES / 52)), 0);
  expect(chiSquarePValue(all, 51 * 51)).toBeGreaterThan(0.001);
  // The first two cards: every pair of different cards.
  const seen = pairs.filter((_, i) => Math.floor(i / 52) !== i % 52);
  expect(pairs.filter((n, i) => Math.floor(i / 52) === i % 52 && n > 0)).toEqual([]);
  expect(uniformityTest(seen).pass, 'the first two').toBe(true);
  // One card in its own place per shuffle, on average.
  expect(Math.abs(cycles / SHUFFLES - 1)).toBeLessThan(4 / Math.sqrt(SHUFFLES));
  const ranks = new Map<string, number>();
  places[0]!.forEach((n, card) => ranks.set(cardOf(card)[0]!, (ranks.get(cardOf(card)[0]!) ?? 0) + n));
  expect(uniformityTest([...ranks.values()]).pass, 'ranks of the first card').toBe(true);
}, 180_000);
