import { expect, it } from 'vitest';
import fc from 'fast-check';
import { everyBoundary, story, useStories } from './hands.story';

useStories('rgs_hcrash2');

it('an engine that dies during a hand of a single player, at any boundary', async () => { expect(await everyBoundary('instant', true)).toBeGreaterThan(40); }, 120_000);
it('an engine that dies, and players who do not come back', async () => { expect(await everyBoundary('live', false, 3)).toBeGreaterThan(120); }, 120_000);
it('engines that die again and again, at random', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('live' as const, 'instant' as const), fc.array(fc.nat(60), { minLength: 1, maxLength: 7 }), fc.boolean(), async (mode, deaths, retry) => { await story(mode, deaths, retry); }), { numRuns: 25, seed: 20261230 });
}, 120_000);
