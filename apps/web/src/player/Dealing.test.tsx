// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandView } from '@gp/contracts';
import { HandTable } from './Blackjack';
import { cardText, type Round } from './blackjackModel';
import { sumOf } from './tableShow';
import { TableSwitches, useSwitches, useTableShow } from './useTableShow';

const hand = (cards: string[], result: 'win' | 'lose' | null = null) => ({ cards, ...sumOf(cards), state: 'stood' as const, doubled: false, result });
const base = { commitment: 'c'.repeat(64) };
const seat = (n: number, h: ReturnType<typeof hand>) => ({ seat: n, turn: 0, active: null, insured: null, decideBy: null, hands: [h] });
const DEALT: HandView = { ...base, version: 0, phase: 'playing', dealer: { cards: ['TD'], hidden: 1, ...sumOf(['TD']), blackjack: false }, seats: [seat(0, hand(['8S', '9H'])), seat(2, hand(['QC', 'KH']))] };
const DONE: HandView = { ...base, version: 1, phase: 'done', dealer: { cards: ['TD', '7C'], hidden: 0, ...sumOf(['TD', '7C']), blackjack: false }, seats: [seat(0, hand(['8S', '9H'], 'lose')), seat(2, hand(['QC', 'KH'], 'win'))] };
const round = (o: Partial<Round> = {}): Round => ({ roundId: 'r', sequence: 1, state: 'OPEN', closesAt: 'x', seats: 3, taken: [0, 2], hand: null, commitment: null, clientSeed: null, serverSeed: null, ...o });
const NONE: number[] = [];

function Table({ round: r }: { round: Round }) {
  const switches = useSwitches();
  const { beat, moving, caughtUp } = useTableShow(r, { solo: false, own: NONE, urgent: false, ...switches });
  return <><HandTable seats={3} hand={r.hand} beat={beat} moving={moving} taken={r.taken} own={[]} exponent={2} left={() => 0} onSit={null} stake="1" /><TableSwitches {...switches} /><output>{String(caughtUp)}</output></>;
}
const names = () => screen.queryAllByRole('img').map((c) => c.getAttribute('aria-label'));
const reduced = (on: boolean) => vi.stubGlobal('matchMedia', () => ({ matches: on, addEventListener() {}, removeEventListener() {} }));

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

/** Everything of a card by which somebody could tell it. */
const traces = (card: string) => { const { rank, sign, name } = cardText(card); return [name, `${rank}${sign}`, `>${rank}</span><span aria-hidden="true">${sign}<`, `"${card}"`]; };
function noneOf(card: string, html: string) { for (const t of traces(card)) expect(html.includes(t), `${t} is in the page`).toBe(false); }

describe('a card that lies face down', () => {
  it('is nowhere in the page before it is turned, at any moment of a round', () => {
    const { rerender, container } = render(<Table round={round()} />);
    const order = ['8S', 'QC', 'TD', '9H', 'KH', '7C'];
    const seen = new Set<string>();
    const watch = () => {
      const faces = names();
      for (const c of order) if (!faces.includes(cardText(c).name)) noneOf(c, container.innerHTML); else seen.add(c);
      for (const back of container.querySelectorAll('.playing-card.back')) expect(back.outerHTML).toBe('<li class="playing-card back" role="img" aria-label="a card face down"></li>');
    };
    let downs = 0;
    const run = () => { for (let i = 0; i < 200; i++) { act(() => { vi.advanceTimersByTime(50); }); watch(); downs += names().filter((n) => n === 'a card face down').length; } };
    rerender(<Table round={round({ state: 'PLAYING', hand: DEALT })} />);
    watch();
    expect(names()).toEqual([]);
    run();
    expect([...seen]).toEqual(['8S', 'QC', 'TD', '9H', 'KH']);
    expect(downs).toBeGreaterThan(0);
    rerender(<Table round={round({ state: 'SETTLED', hand: DONE })} />);
    watch();
    run();
    expect([...seen]).toEqual(order);
    expect(names()).not.toContain('a card face down');
  });
});

describe('the dealer', () => {
  const figure = () => screen.getByTestId('dealer-figure');
  it('shuffles, closes the bets, deals, waits, plays and pays, and says so', () => {
    const { rerender } = render(<Table round={round()} />);
    const poses: string[] = [];
    const run = () => { for (let i = 0; i < 200; i++) { const p = figure().getAttribute('data-pose')!; if (poses.at(-1) !== p) poses.push(p); act(() => { vi.advanceTimersByTime(50); }); } };
    run();
    rerender(<Table round={round({ state: 'PLAYING', hand: DEALT })} />);
    run();
    expect(screen.getByRole('status', { name: 'The dealer says' }).textContent).toBe('Dealer shows 10');
    rerender(<Table round={round({ state: 'SETTLED', hand: DONE })} />);
    expect(screen.getByTestId('seat-2').textContent).not.toContain('Wins');
    run();
    expect(poses).toEqual(['shuffling', 'idle', 'no-more-bets', 'dealing', 'waiting', 'playing', 'paying']);
    expect(screen.getByRole('status', { name: 'The dealer says' }).textContent).toBe('Dealer has 17. Seat 3 wins');
    expect(screen.getByTestId('seat-0').querySelectorAll('.stack')).toHaveLength(0);
    expect(screen.getByTestId('seat-2').querySelectorAll('.stack')).toHaveLength(2);
  });
  it('is a picture only: screen readers get the words', () => { render(<Table round={round()} />); expect(figure().getAttribute('aria-hidden')).toBe('true'); });
});

describe('no motion', () => {
  const all = ['ten of diamonds', 'a card face down', '8 of spades', '9 of hearts', 'queen of clubs', 'king of hearts'];
  it('is what somebody gets whose system asks for it', () => {
    reduced(true);
    const { rerender } = render(<Table round={round()} />);
    expect(screen.getByTestId('dealer-figure').getAttribute('data-pose')).toBe('idle');
    rerender(<Table round={round({ state: 'PLAYING', hand: DEALT })} />);
    expect(names()).toEqual(all);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('is what the switch does, at once and for the next visit too', () => {
    reduced(false);
    const { rerender, unmount } = render(<Table round={round()} />);
    rerender(<Table round={round({ state: 'PLAYING', hand: DEALT })} />);
    expect(names()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation', pressed: false }));
    expect(names()).toEqual(all);
    expect(document.querySelector('output')!.textContent).toBe('true');
    unmount();
    render(<Table round={round()} />);
    expect(screen.getByRole('button', { name: 'Skip animation' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('dealer-figure').getAttribute('data-pose')).toBe('idle');
  });
  it('is no reason to fail when the browser keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    render(<Table round={round()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(screen.getByRole('button', { name: 'Skip animation' }).getAttribute('aria-pressed')).toBe('true');
    vi.restoreAllMocks();
  });
  it('and sound is off until somebody wants it', () => {
    const made = vi.fn();
    vi.stubGlobal('AudioContext', class { constructor() { made(); } });
    render(<Table round={round()} />);
    expect(screen.getByRole('button', { name: 'Sound' }).getAttribute('aria-pressed')).toBe('false');
    expect(made).not.toHaveBeenCalled();
  });
});
