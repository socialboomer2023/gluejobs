import { describe, expect, it } from 'vitest';
import { HandViewSchema, type HandView } from './hand';

const hand = { cards: ['TH', '6S'], total: 16, soft: false, state: 'playing', doubled: false, result: null } as const;
export const VIEW: HandView = {
  version: 3, phase: 'playing', commitment: 'a'.repeat(64),
  dealer: { cards: ['9D'], hidden: 1, total: 9, soft: false, blackjack: false },
  seats: [{ seat: 2, turn: 1, active: 0, insured: null, decideBy: '2026-12-29T10:00:00.000Z', hands: [{ ...hand, cards: ['TH', '6S'] }] }],
};
const refused = (change: (v: any) => void) => { const v = structuredClone(VIEW); change(v); return !HandViewSchema.safeParse(v).success; };

describe('the public view of a hand', () => {
  it('is accepted as it is, and nothing is added or removed', () => { expect(HandViewSchema.parse(VIEW)).toEqual(VIEW); });
  it('has no room for anything that is not listed, at any depth', () => {
    for (const change of [(v: any) => { v.shoe = [1]; }, (v: any) => { v.dealer.hole = 'AS'; }, (v: any) => { v.seats[0].player = 'p1'; }, (v: any) => { v.seats[0].stake = '100'; }, (v: any) => { v.seats[0].hands[0].next = 'AS'; }]) expect(refused(change)).toBe(true);
  });
  it('cannot show a second card of the dealer, nor a blackjack, while somebody decides', () => {
    expect(refused((v) => { v.dealer.cards = ['9D', 'AS']; })).toBe(true);
    expect(refused((v) => { v.dealer.blackjack = true; })).toBe(true);
    expect(refused((v) => { v.seats[0].hands[0].result = 'win'; })).toBe(true);
    expect(refused((v) => { v.phase = 'done'; v.dealer.cards = ['9D', 'AS']; v.dealer.hidden = 0; v.dealer.total = 20; v.dealer.soft = true; })).toBe(false);
  });
  it('knows cards, seats and totals', () => {
    for (const card of ['1H', '10H', 'th', 'AX', '', 5]) expect(refused((v) => { v.dealer.cards = [card]; }), String(card)).toBe(true);
    expect(refused((v) => { v.seats[0].seat = -1; })).toBe(true);
    expect(refused((v) => { v.commitment = 'x'; })).toBe(true);
    expect(refused((v) => { v.version = -1; })).toBe(true);
  });
});
