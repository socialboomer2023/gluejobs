import { z } from 'zod';
import type { GameDefinition } from './definition';

type Side = 'heads' | 'tails';
type Selection = { type: 'single' | 'double'; side: Side };
const Selection = z.object({ type: z.enum(['single', 'double']), side: z.enum(['heads', 'tails']) }).strict();
interface Config { profitPercent: number }

const SIDES: readonly Side[] = ['heads', 'tails'];
/** What a winning bet pays per 10 000 staked: the factor once for a single, twice for a double. */
const factor = (type: Selection['type'], { profitPercent }: Config): bigint => {
  const one = 100n + BigInt(profitPercent);
  return type === 'single' ? one * 100n : one * one;
};

/**
 * TEST ONLY: shows that the engine knows nothing about roulette. Two flips; `single` bets on the first, `double` on both. Unlike
 * roulette it has several draws, fractional odds that are rounded down, and bet types with different returns.
 */
export const coinFlip: GameDefinition<Config, Selection> = {
  id: 'coin-flip',
  version: '1.0.0',
  rulesVersion: 'test',
  kind: 'shared-round',
  testOnly: true,
  configSchema: z.object({ profitPercent: z.number().int().min(0).max(1000) }).strict(),
  validateBet({ selection }) {
    const s = Selection.safeParse(selection);
    if (!s.success) return { ok: false, reason: 'not a side of the coin' };
    return { ok: true, betType: s.data.type, position: `${s.data.type}:${s.data.side}`, selection: s.data };
  },
  plan: () => [{ kind: 'int', purpose: 'flip', min: 0, max: 1 }, { kind: 'int', purpose: 'flip', min: 0, max: 1 }],
  resolve({ bets, config }, draws) {
    const flips = draws.map((d) => SIDES[d.value as number]!);
    return {
      results: { flips },
      display: { title: flips.join(', ') },
      payouts: bets.map(({ betId, amount, selection: { type, side } }) => {
        const won = flips[0] === side && (type === 'single' || flips[1] === side);
        return { betId, payout: won ? (amount * factor(type, config)) / 10_000n : 0n };
      }),
    };
  },
  maxExposure(bets, config) {
    const totals = SIDES.map((side) => bets.filter((b) => b.selection.side === side).reduce((a, b) => a + (b.amount * factor(b.selection.type, config)) / 10_000n, 0n));
    return totals[0]! > totals[1]! ? totals[0]! : totals[1]!;
  },
  rtpModel: (config) => [
    { betType: 'single', returned: factor('single', config) / 100n, staked: 200n },
    { betType: 'double', returned: factor('double', config), staked: 40_000n },
  ],
};

/** TEST ONLY. A configuration for `coinFlip`. */
export const COIN_CONFIG = {
  currencies: { USD: { exposureCap: '100000', limits: { default: { min: '1', max: '10000' } } } },
  game: { profitPercent: 95 },
};
