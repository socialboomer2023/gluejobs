import { expect, it } from 'vitest';
import { BONUSES } from '@gp/game-money-wheel';
import { bonusDraws } from './wheel.simulation';

/** As wheel.statistics.test.ts, in a file of its own to run next to it. */
it.each(BONUSES)('100 000 times %s: each of its draws is as it should be, and says nothing about the next one', async (kind) => {
  const p = await bonusDraws(kind, 100_000, `bonus ${kind}`);
  console.log(kind, JSON.stringify(p));
  for (const [what, value] of Object.entries(p)) expect(value, what).toBeGreaterThan(0.001);
}, 300_000);
