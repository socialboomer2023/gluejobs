import { expect, it } from 'vitest';
import { everyBoundary, useStories } from './hands.story';

useStories('rgs_hcrash');

it('an engine that dies during a hand, at any boundary, leaves nothing that its successor cannot finish', async () => {
  expect(await everyBoundary('live', true)).toBeGreaterThan(120);
}, 180_000);
