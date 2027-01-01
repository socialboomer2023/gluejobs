import type { DrawSpec } from '@gp/contracts';
import type { JsonObject, PlanDraw } from '@gp/game-sdk';
import type { BonusKind, Wheel } from './rules';

/** What a multiplier is at the end, before the top slot, and how it came about. */
export interface BonusResult { multiplier: number; facts: JsonObject }

const int = (purpose: string, max: number): DrawSpec => ({ kind: 'int', purpose, min: 0, max });
const weights = (purpose: string, list: readonly { weight: number }[]): DrawSpec => ({ kind: 'weighted', purpose, weights: list.map((m) => m.weight) });
export const FACTORS = { double: 2, triple: 3 } as const;
type Place = number | keyof typeof FACTORS;

/** The cells of the grid before they are shuffled. */
export const cellsOf = (w: Wheel): number[] => w.targetHunt.multipliers.flatMap((m) => new Array<number>(m.count).fill(m.value));
/** Where the places that pay are, from the left or around the wheel. */
export const payingIndexes = (places: readonly Place[]): number[] => places.flatMap((p, i) => (typeof p === 'number' ? [i] : []));

/** `times` tries on places of which some multiply and try again: any of them each time, and in the last one only those that pay. */
const tries = (purpose: string, places: readonly Place[], times: number): DrawSpec[] => Array.from({ length: times }, (_, i) => int(purpose, (i === times - 1 ? payingIndexes(places) : places).length - 1));
function runTries(places: readonly Place[], drawn: readonly number[]): { stops: number[]; factor: number; value: number } {
  const stops: number[] = [];
  let factor = 1;
  for (const [i, n] of drawn.entries()) {
    const at = i === drawn.length - 1 ? payingIndexes(places)[n]! : n;
    const place = places[at]!;
    stops.push(at);
    if (typeof place === 'number') return { stops, factor, value: place };
    factor *= FACTORS[place];
  }
  throw new Error('the last try pays'); // places that only multiply are not there any more
}

const valuesOf = (draws: readonly PlanDraw[], purpose: string) => draws.filter((d) => d.purpose === purpose).map((d) => d.value);
const one = (draws: readonly PlanDraw[], purpose: string): number => valuesOf(draws, purpose)[0] as number;
const order = (draws: readonly PlanDraw[], purpose: string): number[] => valuesOf(draws, purpose)[0] as number[];

/** Each bonus: the draws that it needs, in their order, and what they mean. Nothing that a player does is among them. */
export const BONUS_GAMES: Record<BonusKind, { plan(w: Wheel): DrawSpec[]; play(w: Wheel, draws: readonly PlanDraw[]): BonusResult }> = {
  /** Both sides get a multiplier, and the coin says which one counts. */
  coin_flip: {
    plan: ({ coinFlip: c }) => [weights('coin_red', c.multipliers), weights('coin_blue', c.multipliers), int('coin_side', 1)],
    play({ coinFlip: { multipliers: m } }, draws) {
      const sides = { red: m[one(draws, 'coin_red')]!.value, blue: m[one(draws, 'coin_blue')]!.value };
      const side = one(draws, 'coin_side') === 0 ? 'red' : 'blue';
      return { multiplier: sides[side], facts: { ...sides, side } };
    },
  },
  /** The cells are shuffled, and one of them is the target, for everybody. */
  target_hunt: {
    plan: (w) => { const n = cellsOf(w).length; return [{ kind: 'shuffle', purpose: 'hunt_grid', n }, int('hunt_target', n - 1)]; },
    play(w, draws) {
      const cells = cellsOf(w);
      const grid = order(draws, 'hunt_grid').map((i) => cells[i]!);
      const target = one(draws, 'hunt_target');
      return { multiplier: grid[target]!, facts: { grid, target } };
    },
  },
  /** The slots are shuffled, and the puck lands in any of them. */
  pachinko: {
    plan: ({ pachinko: p }) => [{ kind: 'shuffle', purpose: 'pachinko_slots', n: p.slots.length }, ...tries('pachinko_drop', p.slots, p.maxDrops)],
    play({ pachinko: p }, draws) {
      const slots = order(draws, 'pachinko_slots').map((i) => p.slots[i]!);
      const { stops, factor, value } = runTries(slots, valuesOf(draws, 'pachinko_drop') as number[]);
      return { multiplier: factor * value, facts: { slots, drops: stops, factor } };
    },
  },
  /** One of three flappers counts. What is drawn is the segment that it points at, so that it makes no difference which one it is. */
  grand_wheel: {
    plan: ({ grandWheel: g }) => [int('grand_flapper', 2), ...tries('grand_spin', g.segments, g.maxSpins)],
    play({ grandWheel: g }, draws) {
      const { stops, factor, value } = runTries(g.segments, valuesOf(draws, 'grand_spin') as number[]);
      return { multiplier: factor * value, facts: { flapper: one(draws, 'grand_flapper'), spins: stops, factor } };
    },
  },
};
