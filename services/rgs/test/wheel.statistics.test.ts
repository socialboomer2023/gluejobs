import { expect, it } from 'vitest';
import { EXAMPLE_WHEEL, wheelRtp } from '@gp/game-money-wheel';
import { describeRun, simulate } from './wheel.simulation';

/** The real generator with fixed seeds: the numbers are the same in every run. Checks for gross errors, no proof of fairness. */
it('half a million rounds of the wheel: every bet returns what the model says, and wheel, top slot and the round before know nothing of each other', async () => {
  const s = await simulate(500_000, 'money wheel');
  console.log(describeRun('money wheel', s));
  for (const e of wheelRtp(EXAMPLE_WHEEL)) expect(s.bets[e.betType as 'number_1'].expected, e.betType).toBeCloseTo(Number(e.returned) / Number(e.staked), 10);
  for (const [t, b] of Object.entries(s.bets)) expect(Math.abs(b.rtp - b.expected), t).toBeLessThan(4 * b.stdError);
  expect(s.bets.number_1.stdError).toBeLessThan(0.004);
  for (const [what, p] of Object.entries(s.pValues)) expect(p, what).toBeGreaterThan(0.001);
}, 300_000);
