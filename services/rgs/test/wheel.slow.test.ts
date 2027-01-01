import { expect, it } from 'vitest';
import { describeRun, simulate } from './wheel.simulation';

/** `npm run test:slow`: some minutes. */
it.each(['one', 'two', 'three'])('two million rounds of the wheel, seed %s: every bet returns what the model says', async (seed) => {
  const s = await simulate(2_000_000, `slow wheel ${seed}`);
  console.log(describeRun(seed, s));
  for (const [t, b] of Object.entries(s.bets)) expect(Math.abs(b.rtp - b.expected), t).toBeLessThan(4 * b.stdError);
  for (const [what, p] of Object.entries(s.pValues)) expect(p, what).toBeGreaterThan(0.001);
}, 3_600_000);
