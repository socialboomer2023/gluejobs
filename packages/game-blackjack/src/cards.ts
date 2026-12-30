const RANKS = 'A23456789TJQK';
const SUITS = 'SHDC';
export const DECK = 52;

/** The card with a number from 0 to 52 * decks - 1: ranks in order, suit by suit, deck by deck. */
export function cardOf(index: number): string {
  const n = index % DECK;
  return RANKS[n % 13]! + SUITS[Math.floor(n / 13)]!;
}
/** 1 for an ace, 10 for ten and pictures. */
export function valueOf(card: string): number { return Math.min(10, RANKS.indexOf(card[0]!) + 1); }

/** The best total. `soft`: an ace counts 11 in it. */
export function totalOf(cards: readonly string[]): { total: number; soft: boolean } {
  let total = 0;
  let ace = false;
  for (const c of cards) { const v = valueOf(c); total += v; ace ||= v === 1; }
  return ace && total <= 11 ? { total: total + 10, soft: true } : { total, soft: false };
}
/** Of the first two cards. Whether they are the first two of a seat, and not of a split hand, the caller knows. */
export const isNatural = (cards: readonly string[]): boolean => cards.length === 2 && totalOf(cards).total === 21;
