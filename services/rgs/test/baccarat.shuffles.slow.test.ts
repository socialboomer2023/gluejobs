import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { evaluateSpec, fairByteSource } from '@gp/fair';
import { cardOf } from '@gp/game-baccarat';
import { DeterministicSeedSource, RngEngine, chiSquare, chiSquarePValue, uniformityTest } from '@gp/rng';

const SIZE = 416;
const SHUFFLES = 50_000;
const spec = { kind: 'shuffle', purpose: 'shoe', n: SIZE } as const;
const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource('baccarat-shoes') });

/** `npm run test:slow`: some four minutes each. For both tables: the generator of the live one, and the seeds of the one for single players. */
it.each<[string, (i: number) => Promise<number[]>]>([
  ['the generator', async () => (await engine.evaluate(spec)) as number[]],
  ['seeds of server and player', async (i) => evaluateSpec(spec, fairByteSource(createHash('sha256').update(`server ${i}`).digest(), `player ${i}`, `round-${i}`, 'shoe', 0)) as number[]],
])('50 000 shoes of eight decks from %s: every card is equally often in every place', async (_what, shuffle) => {
  const places = Array.from({ length: SIZE }, () => new Uint32Array(SIZE));
  const firstTwo = new Array<number>(52 * 52).fill(0);
  let fixed = 0;
  for (let i = 0; i < SHUFFLES; i++) {
    const order = await shuffle(i);
    for (let place = 0; place < SIZE; place++) { places[place]![order[place]!]!++; if (order[place] === place) fixed++; }
    firstTwo[(order[0]! % 52) * 52 + (order[1]! % 52)]!++;
  }
  const p = places.map((c) => uniformityTest([...c]).pValue);
  expect(Math.min(...p), 'the least of 416 p-values').toBeGreaterThan(0.001 / SIZE);
  // All places together. Rows and columns of the table are fixed: 415 x 415 degrees of freedom.
  const all = places.reduce((a, c) => a + chiSquare([...c], new Array<number>(SIZE).fill(SHUFFLES / SIZE)), 0);
  const overall = chiSquarePValue(all, (SIZE - 1) ** 2);
  expect(overall).toBeGreaterThan(0.001);
  expect(1 - overall, 'nor too even').toBeGreaterThan(0.0001);
  // The first two cards: the same one is rarer, for there are seven others of its kind instead of eight.
  const expected = firstTwo.map((_, i) => (SHUFFLES * 8 * (Math.floor(i / 52) === i % 52 ? 7 : 8)) / (SIZE * (SIZE - 1)));
  const pairs = chiSquarePValue(chiSquare(firstTwo, expected), 52 * 52 - 1);
  expect(pairs).toBeGreaterThan(0.001);
  expect(Math.abs(fixed / SHUFFLES - 1)).toBeLessThan(4 / Math.sqrt(SHUFFLES));
  console.log(`${SHUFFLES} shoes: least p of ${SIZE} places ${Math.min(...p).toExponential(2)}, all places ${overall.toFixed(3)}, first two ${pairs.toFixed(3)}, ${(fixed / SHUFFLES).toFixed(4)} cards in their own place`);
  expect(cardOf(0)).toBe('AS');
}, 3_600_000);
