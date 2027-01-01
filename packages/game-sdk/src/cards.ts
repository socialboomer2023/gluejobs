import { fingerprint } from '@gp/idempotency';

const RANKS = 'A23456789TJQK';
const SUITS = 'SHDC';
export const DECK = 52;

/** The card with a number from 0 to 52 * decks - 1: ranks in order, suit by suit, deck by deck. */
export function cardOf(index: number): string {
  const n = index % DECK;
  return RANKS[n % 13]! + SUITS[Math.floor(n / 13)]!;
}

/** SHA-256 over the canonical JSON of `{ order, protocol, salt }`. */
export const SHOE_PROTOCOL = 'gp-shoe-v1';
export const shoeCommitment = (order: readonly number[], salt: string): string => fingerprint({ protocol: SHOE_PROTOCOL, order, salt });
