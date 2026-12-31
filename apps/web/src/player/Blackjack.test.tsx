// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HandView } from '@gp/contracts';
import { Actions, HandTable, type TableProps } from './Blackjack';
import type { OwnSeat } from './blackjackModel';

afterEach(cleanup);
const card = { total: 16, soft: false, state: 'playing', doubled: false, result: null } as const;
const HAND: HandView = {
  version: 1, phase: 'playing', commitment: 'c'.repeat(64), dealer: { cards: ['9D'], hidden: 1, total: 9, soft: false, blackjack: false },
  seats: [{ seat: 0, turn: 0, active: null, insured: true, decideBy: null, hands: [{ ...card, cards: ['TS', 'KH'], total: 20, state: 'stood' }] }, { seat: 2, turn: 1, active: 1, insured: null, decideBy: 'later', hands: [{ ...card, cards: ['8S', 'TH'], total: 18, state: 'stood' }, { ...card, cards: ['8H', '8C'] }] }],
};
const MINE: OwnSeat = { seat: 2, currency: 'DEMO', stakes: [{ betId: 'a', betType: 'main', amount: '100', state: 'ACCEPTED', payout: null }, { betId: 'b', betType: 'split', amount: '100', state: 'ACCEPTED', payout: null }], legal: [{ action: 'hit', hand: 1, stake: null }, { action: 'stand', hand: 1, stake: null }, { action: 'double', hand: 1, stake: '100' }] };
const show = (p: Partial<TableProps> = {}) => render(<HandTable seats={4} hand={HAND} taken={[0, 2]} own={[MINE]} exponent={2} left={() => 12} onSit={null} stake="1.00 DEMO" {...p} />);

describe('the table', () => {
  it('reads every card out, and says of the hidden one only that it is there', () => {
    show();
    const dealer = within(screen.getByTestId('dealer'));
    expect(dealer.getAllByRole('img').map((c) => c.getAttribute('aria-label'))).toEqual(['9 of diamonds', 'a card face down']);
    expect(dealer.getByRole('heading').textContent).toBe('Dealer 9');
    const mine = within(screen.getByTestId('seat-2'));
    expect(mine.getByRole('heading').textContent).toBe('You 12 s');
    expect(within(mine.getByRole('list', { name: 'Cards of you, hand 2' })).getAllByRole('img').map((c) => c.getAttribute('aria-label'))).toEqual(['8 of hearts', '8 of clubs']);
    expect(mine.getByText('1.00 DEMO + 1.00 DEMO')).toBeDefined();
    expect(screen.getByTestId('seat-2').querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(screen.getByTestId('seat-0').textContent).toContain('Insured');
    expect(screen.getByTestId('seat-1').textContent).toContain('Empty');
  });
  it('for one player says "you" as soon as there are cards, before the stake is known here', () => {
    show({ seats: 1, own: [], alone: true });
    expect(screen.getByRole('list', { name: 'Cards of you' })).toBeDefined();
  });
  it('shows the results in words', () => {
    show({ hand: { ...HAND, phase: 'done', dealer: { cards: ['9D', 'TS'], hidden: 0, total: 19, soft: false, blackjack: false }, seats: [{ ...HAND.seats[0]!, hands: [{ ...HAND.seats[0]!.hands[0]!, result: 'win' }] }, { ...HAND.seats[1]!, decideBy: null, active: null, hands: [{ ...card, cards: ['8S', 'TH'], result: 'lose' }, { ...card, cards: ['8H', '8C', '9C'], total: 25, state: 'bust', doubled: true, result: 'bust' }] }] } });
    expect(screen.getByTestId('seat-0').textContent).toContain('Wins');
    expect(screen.getByTestId('seat-2').textContent).toMatch(/Loses.*25 doubled.*Bust/);
    expect(screen.queryByRole('img', { name: 'a card face down' })).toBeNull();
  });
  it('lets somebody sit only where nobody sits, and only while bets are taken', () => {
    const onSit = vi.fn();
    show({ hand: null, taken: [0], own: [], onSit });
    const free = screen.getAllByRole('button', { name: 'Bet 1.00 DEMO here' });
    expect(free).toHaveLength(3);
    fireEvent.click(free[0]!);
    expect(onSit.mock.calls).toEqual([[1]]);
    cleanup();
    show({ hand: null, taken: [0], own: [], onSit: null });
    for (const b of screen.getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the decision', () => {
  it('offers what the server allows, with its price, and nothing else', () => {
    const onAct = vi.fn();
    render(<Actions seat={MINE} several={false} exponent={2} seconds={9} busy={false} onAct={onAct} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Hit', 'Stand', 'Double: 1.00 DEMO']);
    fireEvent.click(screen.getByRole('button', { name: /^Double/ }));
    expect(onAct.mock.calls).toEqual([['double']]);
    expect(screen.getByTestId('time-left').textContent).toBe('9 s');
  });
  it('asks for insurance in words, and does nothing while an answer is awaited', () => {
    const onAct = vi.fn();
    render(<Actions seat={{ ...MINE, legal: [{ action: 'no_insurance', hand: 0, stake: null }, { action: 'insurance', hand: 0, stake: '50' }] }} several exponent={2} seconds={9} busy onAct={onAct} />);
    expect(screen.getByText('The dealer shows an ace. Insurance? (seat 3)')).toBeDefined();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['No insurance', 'Insurance: 0.50 DEMO']);
    for (const b of screen.getAllByRole('button')) fireEvent.click(b);
    expect(onAct).not.toHaveBeenCalled();
  });
});
