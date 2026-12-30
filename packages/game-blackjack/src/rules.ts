import { z } from 'zod';
import { DECK } from './cards';

/** With this many rows of cards every round begins. A seat gets one card per row. */
export const MIN_ROWS = 26;
/** One column for each seat, one for the dealer. */
export const strideOf = (r: { seats: number }): number => r.seats + 1;
export const shoeSize = (r: { decks: number }): number => r.decks * DECK;

/**
 * The rules of a table. What is fixed for all tables: cards of the same value may be split, 21 after a split is no blackjack, a hand of 21
 * stands by itself, equal totals push, insurance is half the stake and pays 2:1.
 */
export const RulesSchema = z
  .object({
    decks: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(6), z.literal(8)]).default(6),
    seats: z.number().int().min(1).max(7).default(7),
    maxSeatsPerPlayer: z.number().int().min(1).max(7).default(1),
    /** `every-round`: a shoe for each round. `cut-card`: the next round goes on with the shoe until one has ended at or after the cut card. */
    shuffle: z.enum(['every-round', 'cut-card']).default('every-round'),
    /** Cards before the cut card. */
    cutCard: z.number().int().min(1).nullable().default(null),
    dealerHitsSoft17: z.boolean().default(false),
    blackjackPays: z.enum(['3:2', '6:5', '1:1']).default('3:2'),
    /** The dealer looks for a blackjack before the players decide. Without it there is no hole card: the second card is dealt after them. */
    dealerPeek: z.boolean().default(true),
    /** What a blackjack of the dealer takes that is found only after the players have decided. */
    lostToDealerBlackjack: z.enum(['original-only', 'all']).default('original-only'),
    /** Two cards, and unless `any` a hard total. */
    double: z.enum(['any', '9-11', '10-11']).default('any'),
    doubleAfterSplit: z.boolean().default(true),
    /** Hands that one seat can have. 1: no splitting. */
    maxHands: z.number().int().min(1).max(4).default(4),
    resplitAces: z.boolean().default(false),
    /** Without it a split ace gets one card. */
    hitSplitAces: z.boolean().default(false),
    /** After the dealer has looked, on the first two cards, for half the stake. */
    surrender: z.enum(['none', 'late']).default('none'),
    insurance: z.boolean().default(true),
    /** Five cards that are not bust win 1:1, except against a blackjack of the dealer. */
    fiveCardCharlie: z.boolean().default(false),
  })
  .strict()
  .superRefine((r, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    const rows = (cards: number) => Math.floor(cards / strideOf(r));
    if (rows(shoeSize(r)) < MIN_ROWS) issue('seats', `too many seats for ${r.decks} decks: every round needs ${MIN_ROWS} rows of cards`);
    if ((r.shuffle === 'cut-card') !== (r.cutCard !== null)) issue('cutCard', 'needed with cut-card, and only there');
    // The last round that can begin on the shoe begins one card before the cut card.
    else if (r.cutCard !== null && rows(shoeSize(r) - (r.cutCard - 1)) < MIN_ROWS) issue('cutCard', `every round needs ${MIN_ROWS} rows of cards after the cut card`);
    if (r.dealerPeek && r.lostToDealerBlackjack === 'all') issue('lostToDealerBlackjack', 'has no meaning when the dealer looks first');
    if (!r.dealerPeek && r.surrender === 'late') issue('surrender', 'late surrender needs a dealer who has looked');
    if (r.resplitAces && r.maxHands < 3) issue('resplitAces', 'needs at least three hands');
    if (r.maxSeatsPerPlayer > r.seats) issue('maxSeatsPerPlayer', 'more than there are seats');
  });
export type Rules = z.infer<typeof RulesSchema>;

/** What a blackjack returns, stake included, as a fraction. */
export const BLACKJACK_RETURN = { '3:2': [5n, 2n], '6:5': [11n, 5n], '1:1': [2n, 1n] } as const;

/** Stakes are multiples of this, so that every payout is a whole number of minor units: nothing is ever rounded. */
export function stakeUnit(r: Rules): bigint {
  const halves = r.insurance || r.surrender !== 'none' || r.blackjackPays === '3:2';
  return (halves ? 2n : 1n) * (r.blackjackPays === '6:5' ? 5n : 1n);
}
