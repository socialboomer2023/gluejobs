import { z } from 'zod';
import { isIsoInstant } from './time';

/** Rank and suit, such as `TH` for the ten of hearts. */
export const CARD_RE = /^[A2-9TJQK][SHDC]$/;
/** What a game calls a decision, such as `hit`. */
export const ACTION_RE = /^[a-z][a-z_]{0,19}$/;
export const HAND_PHASES = ['insurance', 'playing', 'done'] as const;
export const HAND_STATES = ['playing', 'stood', 'bust', 'blackjack', 'surrendered', 'charlie'] as const;
export const HAND_RESULTS = ['win', 'lose', 'push', 'blackjack', 'bust', 'surrender', 'charlie'] as const;

const card = z.string().regex(CARD_RE);
const total = z.number().int().min(0).max(40);
const small = z.number().int().min(0).max(1_000);

const HandSchema = z
  .object({ cards: z.array(card).min(1).max(30), total, soft: z.boolean(), state: z.enum(HAND_STATES), doubled: z.boolean(), result: z.enum(HAND_RESULTS).nullable() })
  .strict();
const SeatSchema = z
  .object({
    seat: z.number().int().min(0).max(20),
    /** How many actions the seat has made. The next one has to name it. */
    turn: small,
    /** The hand that is played now. Null: nothing to decide, or insurance is the question. */
    active: small.nullable(),
    /** Null: not asked, or not answered. */
    insured: z.boolean().nullable(),
    /** Until when the seat has to decide, or null. */
    decideBy: z.string().refine(isIsoInstant, 'invalid instant').nullable(),
    hands: z.array(HandSchema).min(1).max(8),
  })
  .strict();

/**
 * What everybody may see of a hand of cards. It says who has which cards, not who sits where nor for how much. Strict at every level, and
 * a second card of the dealer is refused while there is a decision left: whatever goes wrong elsewhere, a hidden card cannot leave in it.
 */
export const HandViewSchema = z
  .object({
    /** Grows with every action. A view with a lower number is an older one. */
    version: small,
    phase: z.enum(HAND_PHASES),
    /** SHA-256 of the salted order of the shoe. */
    commitment: z.string().regex(/^[0-9a-f]{64}$/),
    dealer: z.object({ cards: z.array(card).max(30), /** Cards that lie face down. */ hidden: z.number().int().min(0).max(1), total, soft: z.boolean(), blackjack: z.boolean() }).strict(),
    seats: z.array(SeatSchema).min(1).max(20),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v?.phase === 'done' || !Array.isArray(v?.dealer?.cards) || !Array.isArray(v?.seats)) return;
    if (v.dealer.cards.length > 1 || v.dealer.blackjack) ctx.addIssue({ code: 'custom', path: ['dealer'], message: 'the dealer shows one card until all have decided' });
    if (v.seats.some((s) => s?.hands?.some?.((h) => h?.result !== null))) ctx.addIssue({ code: 'custom', path: ['seats'], message: 'a result before the end' });
  });
export type HandView = z.infer<typeof HandViewSchema>;
export type HandResult = (typeof HAND_RESULTS)[number];
export type HandState = (typeof HAND_STATES)[number];
