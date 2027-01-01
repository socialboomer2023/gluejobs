import { cardOf } from '@gp/game-sdk';

export { cardOf };
const RANKS = 'A23456789TJQK';
/** 1 for an ace, 0 for ten and pictures. */
export function pointsOf(card: string): number { const n = RANKS.indexOf(card[0]!) + 1; return n >= 10 ? 0 : n; }
/** The last digit of the sum. */
export const totalOf = (cards: readonly string[]): number => cards.reduce((a, c) => a + pointsOf(c), 0) % 10;
/** Of the first two cards: the same rank. King and queen are none. */
export const isPair = (cards: readonly string[]): boolean => cards[0]![0] === cards[1]![0];
/** How many cards are laid aside when this is the first one of a new shoe. */
export const burnCount = (card: string): number => pointsOf(card) || 10;
