import type { Kind, Wheel } from './rules';

const SHORT: Record<string, Kind> = { 1: 'number_1', 2: 'number_2', 5: 'number_5', 10: 'number_10', C: 'coin_flip', H: 'target_hunt', P: 'pachinko', G: 'grand_wheel' };

/**
 * A complete set of rules to try the game with. PLACEHOLDER: whoever operates a table decides on its own layout, multipliers, weights and
 * times, and has them approved. Every kind of bet returns 94.9 to 96.1 %.
 */
export const EXAMPLE_WHEEL: Wheel = {
  wheel: 'G 2 1 5 1 C 2 1 2 1 P 10 1 5 1 2 1 C 1 2 5 1 H 1 2 10 1 5 2 1 C 1 2 1 5 1 2 P 10 1 2 5 1 2 C 1 2 1 5 H 1 2 10 1'.split(' ').map((s) => SHORT[s]!),
  topSlot: {
    segments: { number_1: 120, number_2: 126, number_5: 72, number_10: 50, coin_flip: 70, target_hunt: 70, pachinko: 60, grand_wheel: 60 }, none: 372,
    multipliers: [{ value: 2, weight: 300 }, { value: 3, weight: 250 }, { value: 4, weight: 120 }, { value: 5, weight: 120 }, { value: 7, weight: 90 }, { value: 10, weight: 60 }, { value: 15, weight: 30 }, { value: 20, weight: 15 }, { value: 25, weight: 10 }, { value: 50, weight: 5 }],
  },
  coinFlip: { multipliers: [{ value: 2, weight: 110 }, { value: 3, weight: 165 }, { value: 4, weight: 130 }, { value: 5, weight: 142 }, { value: 7, weight: 130 }, { value: 10, weight: 120 }, { value: 15, weight: 80 }, { value: 20, weight: 50 }, { value: 25, weight: 42 }, { value: 50, weight: 22 }, { value: 100, weight: 9 }] },
  targetHunt: { multipliers: [{ value: 5, count: 10 }, { value: 7, count: 9 }, { value: 10, count: 11 }, { value: 15, count: 7 }, { value: 20, count: 4 }, { value: 25, count: 2 }, { value: 50, count: 3 }, { value: 75, count: 1 }, { value: 250, count: 1 }] },
  pachinko: { slots: [3, 4, 5, 5, 7, 7, 10, 10, 15, 15, 20, 25, 50, 65, 'double', 'double'], maxDrops: 6 },
  grandWheel: {
    segments: [
      200, 20, 50, 10, 15, 20, 25, 50, 100, 'double', 20, 15, 50, 10, 25, 20, 50, 'triple', 15, 20, 25, 100, 10, 50, 20, 'double', 15, 25, 20, 50, 15, 10,
      20, 25, 100, 50, 20, 15, 25, 'double', 10, 20, 50, 25, 15, 20, 100, 'triple', 50, 10, 25, 20, 15, 50, 20, 'double', 25, 50, 10, 100, 20, 15, 50, 25,
    ],
    maxSpins: 6,
  },
  maxMultiplier: 20_000,
  show: { spinMs: 9_000, bonusMs: { coin_flip: 12_000, target_hunt: 16_000, pachinko: 13_000, grand_wheel: 14_000 }, repeatMs: 6_000 },
};
