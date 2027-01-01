import { z } from 'zod';
import type { BetCheck, GameDefinition, JsonObject, PlanDraw } from '@gp/game-sdk';
import { BONUS_GAMES } from './bonus';
import { wheelCappedReturn, wheelOdds, wheelRtp } from './odds';
import { BONUSES, KINDS, NUMBERS, WheelSchema, isBonus, type Kind, type Wheel } from './rules';

export type WheelSelection = { type: Kind };
const LABELS: Record<Kind, string> = { number_1: '1', number_2: '2', number_5: '5', number_10: '10', coin_flip: 'Coin Flip', target_hunt: 'Target Hunt', pachinko: 'Pachinko', grand_wheel: 'Grand Wheel' };

const Selection = z.object({ type: z.enum(KINDS as unknown as [Kind, ...Kind[]]) }).strict();
function validateBet({ selection }: { selection: unknown }): BetCheck<WheelSelection> {
  const s = Selection.safeParse(selection);
  // Strict, so that nobody believes that a target or a flapper could be chosen with a bet.
  return s.success ? { ok: true, betType: s.data.type, position: s.data.type, selection: s.data } : { ok: false, reason: 'a selection is an object with the kind of segment and nothing else' };
}

interface Spin { topSlot: { segment: Kind | null; multiplier: number } | null; index: number; segment: Kind; /** By how much the top slot multiplies, 1 for not at all. */ times: number }
/** The first draws: the top slot, if there is one, and then the wheel. */
function spinOf(w: Wheel, draws: readonly PlanDraw[]): Spin {
  const drawn = (purpose: string) => draws.find((d) => d.purpose === purpose)!.value as number;
  const topSlot = w.topSlot && { segment: KINDS[drawn('top_slot_segment')] ?? null, multiplier: w.topSlot.multipliers[drawn('top_slot_multiplier')]!.value };
  const index = drawn('wheel');
  const segment = w.wheel[index]!;
  return { topSlot, index, segment, times: topSlot?.segment === segment ? topSlot.multiplier : 1 };
}
const told = (s: Spin): JsonObject => ({ topSlot: s.topSlot, wheel: { index: s.index, segment: s.segment }, topSlotHit: s.topSlot !== null && s.topSlot.segment === s.segment });

/**
 * A wheel for everybody. A bet on the kind of segment at which it stops pays what that says to one, and the stake back. At a bonus further
 * draws say how much that is. Nobody decides anything after the bet: a target or a flapper that a page lets people choose is never sent.
 */
export const moneyWheel: GameDefinition<Wheel, WheelSelection> = {
  id: 'money-wheel',
  version: '1.0.0',
  rulesVersion: 'money-wheel-rules-1',
  kind: 'shared-round',
  configSchema: WheelSchema as z.ZodType<Wheel, z.ZodTypeDef, unknown>,
  validateBet,
  plan: (_round, { topSlot: t, wheel }) => [
    ...(t === null ? [] : [
      { kind: 'weighted' as const, purpose: 'top_slot_segment', weights: [...KINDS.map((k) => t.segments[k]), t.none] },
      { kind: 'weighted' as const, purpose: 'top_slot_multiplier', weights: t.multipliers.map((m) => m.weight) },
    ]),
    { kind: 'int', purpose: 'wheel', min: 0, max: wheel.length - 1 },
  ],
  bonus: {
    after({ config }, draws) {
      const spin = spinOf(config, draws);
      if (!isBonus(spin.segment)) return null;
      return { results: told(spin), display: { title: LABELS[spin.segment], segment: spin.segment }, plan: BONUS_GAMES[spin.segment].plan(config), waitMs: config.show.spinMs };
    },
    maxWaitMs: ({ show }) => show.spinMs,
  },
  resolve({ bets, config }, draws) {
    const spin = spinOf(config, draws);
    const bonus = isBonus(spin.segment) ? BONUS_GAMES[spin.segment].play(config, draws) : null;
    const full = (bonus?.multiplier ?? NUMBERS[spin.segment as keyof typeof NUMBERS]) * spin.times;
    const multiplier = Math.min(full, config.maxMultiplier);
    return {
      results: { ...told(spin), bonus: bonus && { type: spin.segment, multiplier: bonus.multiplier, ...bonus.facts }, multiplier, limited: multiplier < full },
      display: { title: `${LABELS[spin.segment]} pays ${multiplier} to 1`, segment: spin.segment, multiplier },
      payouts: bets.map((b) => ({ betId: b.betId, payout: b.selection.type === spin.segment ? b.amount * BigInt(multiplier + 1) : 0n })),
    };
  },
  /** One kind wins. */
  maxExposure: (bets, config) => KINDS.reduce((worst, kind) => {
    const stakes = bets.reduce((a, b) => (b.selection.type === kind ? a + b.amount : a), 0n);
    const most = stakes * BigInt(wheelOdds(config).get(kind)!.most + 1);
    return most > worst ? most : worst;
  }, 0n),
  rtpModel: wheelRtp,
  cappedReturn: wheelCappedReturn,
  showMs(results, { show }) {
    const bonus = results.bonus as { type: (typeof BONUSES)[number]; drops?: number[]; spins?: number[] } | null;
    return bonus === null ? show.spinMs : show.bonusMs[bonus.type] + show.repeatMs * ((bonus.drops ?? bonus.spins ?? [0]).length - 1);
  },
};
