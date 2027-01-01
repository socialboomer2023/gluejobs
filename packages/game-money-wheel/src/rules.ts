import { z } from 'zod';
import { MAX_WAIT_MS } from '@gp/game-sdk';

/** What the wheel can stop at, which is also what can be bet on. */
export const NUMBERS = { number_1: 1, number_2: 2, number_5: 5, number_10: 10 } as const;
export const BONUSES = ['coin_flip', 'target_hunt', 'pachinko', 'grand_wheel'] as const;
export type NumberKind = keyof typeof NUMBERS;
export type BonusKind = (typeof BONUSES)[number];
export type Kind = NumberKind | BonusKind;
export const KINDS = [...(Object.keys(NUMBERS) as NumberKind[]), ...BONUSES] as const satisfies readonly Kind[];
export const isBonus = (kind: Kind): kind is BonusKind => (BONUSES as readonly string[]).includes(kind);

const value = z.number().int().min(1).max(10_000);
const weight = z.number().int().min(1).max(1_000_000);
const different = (list: { value: number }[]) => new Set(list.map((m) => m.value)).size === list.length;
const weighted = z.array(z.object({ value, weight }).strict()).min(1).max(50).refine(different, 'a multiplier is named twice');
const duration = z.number().int().min(0).max(MAX_WAIT_MS);
const perKind = <T extends z.ZodTypeAny>(kinds: readonly Kind[], of: T) => z.object(Object.fromEntries(kinds.map((k) => [k, of])) as Record<Kind, T>).strict();
const payingPlaces = (list: readonly (number | string)[]) => list.filter((v) => typeof v === 'number').length >= 2;

/** Everything that decides what a round can give and how often. Whole multipliers only: a payout is never rounded. */
export const WheelSchema = z
  .object({
    /** The segments in the order in which they are on the wheel. Each is as likely as any other. */
    wheel: z.array(z.enum(KINDS as unknown as [Kind, ...Kind[]])).min(8).max(120).refine((w) => KINDS.every((k) => w.includes(k)), 'every kind needs a segment'),
    /** Null: there is none. `segments`: how likely each kind is to be named, `none`: that no kind is. */
    topSlot: z.object({ segments: perKind(KINDS, weight), none: weight, multipliers: weighted }).strict().nullable(),
    coinFlip: z.object({ /** One for each side, independent of each other. */ multipliers: weighted }).strict(),
    targetHunt: z.object({ multipliers: z.array(z.object({ value, /** In how many cells it is. */ count: z.number().int().min(1).max(200) }).strict()).min(1).max(50).refine(different, 'a multiplier is named twice') }).strict()
      .refine((h) => { const cells = h.multipliers.reduce((a, m) => a + m.count, 0); return cells >= 2 && cells <= 200; }, 'a grid has 2 to 200 cells'),
    /** `double`: every multiplier is doubled and the puck drops again. The last of `maxDrops` can only land in a slot that pays. */
    pachinko: z.object({ slots: z.array(z.union([value, z.literal('double')])).min(4).max(40).refine(payingPlaces, 'at least two slots have to pay'), maxDrops: z.number().int().min(1).max(10) }).strict(),
    /** `double` and `triple`: as above, for the spins of the grand wheel. */
    grandWheel: z.object({ segments: z.array(z.union([value, z.literal('double'), z.literal('triple')])).min(6).max(120).refine(payingPlaces, 'at least two segments have to pay'), maxSpins: z.number().int().min(1).max(10) }).strict(),
    /** No bet pays more than this to one, whatever was doubled and multiplied. */
    maxMultiplier: z.number().int().min(10).max(1_000_000),
    /** How long a table needs to show things, in ms. `spinMs`: the wheel; only then a bonus is drawn. `repeatMs`: each further drop or spin. */
    show: z.object({ spinMs: duration, bonusMs: perKind(BONUSES, duration) as unknown as z.ZodType<Record<BonusKind, number>>, repeatMs: duration }).strict(),
  })
  .strict();
export type Wheel = z.infer<typeof WheelSchema>;
