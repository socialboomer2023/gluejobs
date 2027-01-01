// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deal, Round } from './baccaratModel';
import { START, follow, rest, type Beat } from './baccaratShow';
import { BaccaratTable, type Area } from './BaccaratTable';
import { cardText } from './blackjackModel';
import { Scoreboard } from './Scoreboard';
import { TableSwitches, useShow, useSwitches } from './useTableShow';

const DEAL: Deal = { player: { cards: ['2S', '3S', '6H'], total: 1 }, banker: { cards: ['KD', '6C', '2D'], total: 8 }, winner: 'banker', natural: false, playerPair: false, bankerPair: false, shoe: { start: 2, end: 8, last: false } };
const ORDER = ['2S', 'KD', '3S', '6C', '6H', '2D'];
const shoe = { roundId: 's', start: 2, commitment: 'c'.repeat(64), preparing: false };
const round = (o: Partial<Round> = {}): Round => ({ roundId: 'r', sequence: 1, state: 'OPEN', closesAt: 'x', config: null, deal: null, burn: null, shoe, commitment: null, clientSeed: null, serverSeed: null, ...o });
const area = (type: string, o: Partial<Area> = {}): Area => ({ type, pays: '1 to 1', staged: null, placed: null, end: null, ...o });
const AREAS = [area('tie', { pays: '8 to 1' }), area('player', { placed: '5', end: 'lost' }), area('banker', { placed: '10', end: 'won' })];

function Table({ round: r, areas = AREAS, onBet = null }: { round: Round; areas?: Area[]; onBet?: ((t: string) => void) | null }) {
  const switches = useSwitches();
  const { beat, moving, caughtUp } = useShow<Round, Beat>(r, { start: START, follow: (s, x, o) => follow(s, x, { ...o, solo: false }), rest }, switches);
  return <><BaccaratTable beat={beat} moving={moving} caughtUp={caughtUp} areas={areas} onBet={onBet} /><TableSwitches {...switches} /></>;
}
const names = () => screen.queryAllByRole('img').map((c) => c.getAttribute('aria-label'));
const says = () => screen.getByTestId('dealer-says').textContent;
const spot = (name: RegExp) => screen.getByRole('button', { name });
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the table', () => {
  it('a card that lies face down is nowhere in the page before it is turned, at any moment', () => {
    const { rerender, container } = render(<Table round={round()} />);
    const seen: string[] = [];
    let downs = 0;
    const watch = () => {
      const faces = names();
      for (const c of ORDER) {
        const { name, rank, sign } = cardText(c);
        if (faces.includes(name)) { if (!seen.includes(c)) seen.push(c); } else for (const t of [name, `>${rank}</span><span aria-hidden="true">${sign}<`, `"${c}"`]) expect(container.innerHTML.includes(t), `${t} is in the page`).toBe(false);
      }
      for (const back of container.querySelectorAll('.playing-card.back')) { downs++; expect(back.outerHTML).toBe('<li class="playing-card back" role="img" aria-label="a card face down"></li>'); }
      if (seen.length < 6) expect(container.querySelector('.punto.won, .area.won, .stack.won'), 'nor is the result').toBeNull();
    };
    rerender(<Table round={round({ state: 'RESOLVED', deal: DEAL })} />);
    for (let i = 0; i < 200; i++) { watch(); act(() => { vi.advanceTimersByTime(40); }); }
    expect(seen).toEqual(ORDER);
    expect(downs).toBeGreaterThan(5);
    expect(says()).toBe('Banker wins, 8 to 1');
    expect(screen.getByTestId('hand-banker').textContent).toContain('Wins');
    expect([spot(/^Player,/), spot(/^Banker,/)].map((b) => b.querySelectorAll('.stack').length), 'the loser\'s chips are gone, the winner has more').toEqual([0, 2]);
  });
  it('without motion it is there at once', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const { rerender } = render(<Table round={round()} />);
    rerender(<Table round={round({ state: 'RESOLVED', deal: DEAL })} />);
    expect(names().sort()).toEqual(ORDER.map((c) => cardText(c).name).sort());
    expect(vi.getTimerCount()).toBe(0);
  });
  it('the switch does the same', () => {
    const { rerender } = render(<Table round={round()} />);
    rerender(<Table round={round({ state: 'RESOLVED', deal: DEAL })} />);
    expect(names().length).toBeLessThan(6);
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(names()).toHaveLength(6);
  });
  it('a new shoe is shuffled and burned', () => {
    const fresh = round({ shoe: { ...shoe, roundId: 'r', commitment: null, preparing: true } });
    const { rerender } = render(<Table round={fresh} />);
    expect(screen.getByTestId('dealer-figure').getAttribute('data-pose')).toBe('shuffling');
    rerender(<Table round={{ ...fresh, state: 'SETTLED', burn: { card: '4H', count: 4 } }} />);
    act(() => { vi.advanceTimersByTime(6_000); });
    act(() => { vi.advanceTimersByTime(6_000); });
    expect(within(screen.getByTestId('burn')).getByRole('img').getAttribute('aria-label')).toBe('4 of hearts');
    expect(says()).toBe('The first card is a 4: 4 cards are burned');
  });
});

describe('the places for bets', () => {
  it('say what they are, what they pay and what lies there', () => {
    const onBet = vi.fn();
    render(<Table round={round()} onBet={onBet} areas={[area('tie', { pays: '8 to 1', staged: '5', placed: '10' }), area('banker', { pays: '1 to 1, less 5 %' })]} />);
    fireEvent.click(spot(/^Banker, pays 1 to 1, less 5 %$/));
    fireEvent.click(spot(/^Tie, pays 8 to 1, 5 to be placed, 10 placed$/));
    expect(onBet.mock.calls).toEqual([['banker'], ['tie']]);
  });
  it('take nothing when betting is closed', () => {
    render(<Table round={round({ state: 'LOCKED' })} />);
    for (const b of within(screen.getByRole('group', { name: 'Places for bets' })).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
  });
  it('a stake that comes back stays where it is', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    render(<Table round={round({ state: 'SETTLED', deal: { ...DEAL, winner: 'tie' } })} areas={[area('player', { placed: '5', end: 'returned' }), area('tie', { placed: '5', end: 'won' })]} />);
    expect([spot(/^Player,/), spot(/^Tie,/)].map((b) => b.querySelectorAll('.stack').length)).toEqual([1, 2]);
  });
});

describe('the scoreboard', () => {
  const r = (winner: 'player' | 'banker' | 'tie', playerPair = false) => ({ winner, playerPair, bankerPair: false });
  it('shows both roads, in words too, and promises nothing', () => {
    render(<Scoreboard results={[r('player', true), r('tie'), r('banker'), r('banker')]} />);
    expect(screen.getByTestId('score').textContent).toBe('Player 1Banker 2Tie 1Pairs 1');
    expect(screen.getByRole('img', { name: 'Bead plate, oldest first: player with player pair, tie, banker, banker' }).querySelectorAll('.bead')).toHaveLength(4);
    const road = screen.getByRole('img', { name: 'Big road: 3 wins in 2 streaks' });
    expect([...road.querySelectorAll('.mark')].map((m) => m.textContent)).toEqual(['1', '', '']);
    expect(screen.getByText(/says nothing about what comes next/)).toBeDefined();
  });
  it('is there before the first result', () => { render(<Scoreboard results={[]} />); expect(screen.getByRole('img', { name: /no results yet/ })).toBeDefined(); });
});
