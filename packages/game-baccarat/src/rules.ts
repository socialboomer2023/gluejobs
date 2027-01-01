import { z } from 'zod';
import { DECK } from '@gp/game-sdk';

export const BET_TYPES = ['player', 'banker', 'tie', 'player_pair', 'banker_pair', 'either_pair', 'player_dragon', 'banker_dragon'] as const;
export type BaccaratBetType = (typeof BET_TYPES)[number];

/** A round uses at most so many cards. */
export const MOST_CARDS = 6;
/** The first card of a shoe and the ten that it can have laid aside. */
export const MOST_BURNED = 11;
export const shoeSize = (r: { decks: number }): number => r.decks * DECK;
/** Hundredths of a percent in a whole. */
export const BPS = 10_000;

const to1 = z.number().int().min(1).max(1_000);
/** What a table pays and when it changes its shoe. The tableau is not among it: it is the same everywhere. */
export const RulesSchema = z
  .object({
    decks: z.union([z.literal(6), z.literal(8)]).default(8),
    /** Cards before the cut card, the burned ones included: a shoe serves rounds until one has ended there. Null: a shoe for each round. */
    cutCard: z.number().int().min(MOST_BURNED + 1).nullable().default(null),
    banker: z
      .discriminatedUnion('rule', [
        z.object({ rule: z.literal('commission'), /** Kept from a win of the banker. */ commissionBps: z.number().int().min(0).max(2_000).default(500) }).strict(),
        /** 1:1, and 1:2 when the banker wins with six. */
        z.object({ rule: z.literal('no-commission') }).strict(),
      ])
      .default({ rule: 'commission' }),
    /** `refuse`: no stake is taken on which a payout could have a fraction. `down`: the fraction stays with the house. */
    rounding: z.enum(['refuse', 'down']).default('refuse'),
    tiePays: to1.default(8),
    /** Player pair and banker pair. */
    pairPays: to1.default(11),
    /** Null: not offered, here and below. */
    eitherPairPays: to1.nullable().default(null),
    /** Pays by the margin, `by` for 4, 5, 6, 7, 8 and 9. With a natural `natural`, and a tie of naturals pushes. */
    dragonBonus: z.object({ natural: to1, by: z.array(to1).length(6) }).strict().nullable().default(null),
  })
  .strict()
  .superRefine((r, ctx) => {
    // The last round that can begin does so one card before the cut card.
    if (r.cutCard !== null && r.cutCard - 1 + MOST_CARDS > shoeSize(r)) ctx.addIssue({ code: 'custom', path: ['cutCard'], message: `${MOST_CARDS - 1} cards are needed behind the cut card` });
  });
export type Rules = z.infer<typeof RulesSchema>;

export function offers(r: Rules, betType: BaccaratBetType): boolean {
  if (betType === 'either_pair') return r.eitherPairPays !== null;
  return betType === 'player_dragon' || betType === 'banker_dragon' ? r.dragonBonus !== null : true;
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
/** Stakes are multiples of this, so that no payout has to be rounded. */
export function stakeUnit(r: Rules, betType: BaccaratBetType): bigint {
  if (betType !== 'banker' || r.rounding === 'down') return 1n;
  return r.banker.rule === 'no-commission' ? 2n : BigInt(BPS) / gcd(BigInt(BPS), BigInt(r.banker.commissionBps));
}
