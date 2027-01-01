// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Server, pass } from '../../test/page';
import { ApiError } from '../shared/api';
import { BlackjackPage } from './BlackjackPage';
import type { LiveOptions } from './live';

let server: Server;
vi.mock('./live', () => ({ Live: class { constructor(private readonly o: LiveOptions) {} start() { server.live.push(this.o); this.o.onState('live'); return this; } stop() {} } }));
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gp-skip-animation', 'on'); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const C = 'c'.repeat(64);
const soon = (ms = 600_000) => new Date(Date.now() + ms).toISOString();
const answer = (o: object = {}, play: object = {}) => ({ roundId: 'r2', sequence: 2, state: 'OPEN', closesAt: soon(), serverTime: soon(0), commitment: null, clientSeed: null, serverSeed: null, play: { seats: 5, taken: [], hand: null, ...play }, ...o });
const nothing = () => { throw new ApiError(404, 'NOT_FOUND', 'you have no seat in this round'); };
const table = (round: object, more: Record<string, unknown> = {}) => new Server({
  'GET /v1/tables/bj/round': { round }, 'POST /v1/instant-rounds': round, 'GET /v1/rounds/r2/hand': nothing, 'GET /v1/rounds/r3/hand': nothing,
  'GET /v1/play-session': { session: null }, 'POST /v1/play-session': { session: {} }, ...more,
});
const seats = () => screen.getAllByTestId(/^seat-\d$/).length;

it('a round of a new version is looked at when it opens, for it can have other seats', async () => {
  server = table(answer());
  await server.open(<BlackjackPage tableId="bj" solo={false} />);
  expect(seats()).toBe(5);
  server.answers['GET /v1/tables/bj/round'] = { round: answer({ roundId: 'r3', sequence: 3 }, { seats: 3 }) };
  await server.tell('table:bj', 'round.opened', { roundId: 'r3', sequence: 3, closesAt: soon(), configKey: 'bj', configVersion: 2 });
  await pass(1);
  expect(seats()).toBe(3);
});

it('after a reload it shows the seed that was played, not a new one', async () => {
  const over = answer({ state: 'SETTLED', commitment: C, clientSeed: 'the-one-i-chose', serverSeed: 'd'.repeat(64) }, { seats: 1 });
  server = table(over);
  await server.open(<BlackjackPage tableId="bj" solo />);
  expect(screen.getByTestId('client-seed').textContent).toBe('the-one-i-chose');
});
it('the seed in the field is the one that is sent, and the one that is shown then', async () => {
  const before = answer({ commitment: C }, { seats: 1 });
  let sent: string | null = null;
  server = table(before, {
    'POST /v1/rounds/r2/bets': {}, 'POST /v1/rounds/r2/play': (_path: string, body: { clientSeed: string }) => { sent = body.clientSeed; return {}; },
    'GET /v1/rounds/r2/hand': () => (sent === null ? nothing() : { round: { ...before, state: 'SETTLED', clientSeed: sent, serverSeed: 'd'.repeat(64) }, seats: [] }),
  });
  await server.open(<BlackjackPage tableId="bj" solo />);
  fireEvent.change(screen.getByLabelText('Your seed'), { target: { value: 'my own words' } });
  fireEvent.click(screen.getByRole('button', { name: /^Add 1\.00/ }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Deal/ })); await vi.advanceTimersByTimeAsync(5); });
  expect(sent).toBe('myownwords');
  expect(screen.getByTestId('client-seed').textContent).toBe('myownwords');
});

const due = { session: { id: 's1', playedMs: 3_600_000, realityCheckDue: true } };
const dialog = () => screen.queryByRole('heading', { name: 'Time for a check', hidden: true });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name, hidden: true })); await vi.advanceTimersByTimeAsync(5); });

it('asks how long to go on when the session says that it is time, as the other tables do', async () => {
  server = table(answer(), { 'GET /v1/play-session': due, 'POST /v1/play-session/s1/reality-check': {} });
  await server.open(<BlackjackPage tableId="bj" solo={false} />);
  expect(server.asked('POST', '/v1/play-session'), 'begun once').toHaveLength(1);
  expect(dialog()).not.toBeNull();
  expect(screen.getByText('1 h 0 min')).toBeDefined();
  await press('Go on playing');
  expect(server.asked('POST', '/v1/play-session/s1/reality-check')).toHaveLength(1);
  expect(dialog()).toBeNull();
});
it('can be told to stop', async () => {
  server = table(answer(), { 'GET /v1/play-session': due, 'POST /v1/play-session/s1/end': {} });
  await server.open(<BlackjackPage tableId="bj" solo={false} />);
  await press('Stop for now');
  expect(server.asked('POST', '/v1/play-session/s1/end')).toHaveLength(1);
  expect(location.hash).toBe('#/safer');
});
it('looks at the session when a bet says that it is time, and every minute', async () => {
  server = table(answer(), { 'POST /v1/rounds/r2/bets': { realityCheckDue: true } });
  await server.open(<BlackjackPage tableId="bj" solo={false} />);
  expect(dialog()).toBeNull();
  server.answers['GET /v1/play-session'] = due;
  fireEvent.click(screen.getByRole('button', { name: /^Add 1\.00/ }));
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /^Bet 1\.00/ })[0]!); await vi.advanceTimersByTimeAsync(5); });
  expect(dialog()).not.toBeNull();
  cleanup();
  server = table(answer());
  await server.open(<BlackjackPage tableId="bj" solo={false} />);
  server.answers['GET /v1/play-session'] = due;
  await pass(60_000);
  expect(dialog()).not.toBeNull();
});
it('alone it does not come between the stake and the cards', async () => {
  let play!: (v: object) => void;
  server = table(answer({}, { seats: 1 }), { 'POST /v1/rounds/r2/bets': { realityCheckDue: true }, 'POST /v1/rounds/r2/play': () => new Promise((ok) => { play = ok; }) });
  await server.open(<BlackjackPage tableId="bj" solo />);
  server.answers['GET /v1/play-session'] = due;
  fireEvent.click(screen.getByRole('button', { name: /^Add 1\.00/ }));
  await press('Deal: 1.00 DEMO');
  expect(server.asked('GET', '/v1/play-session').length).toBeGreaterThan(1);
  expect(dialog()).toBeNull();
  await act(async () => { play({}); await vi.advanceTimersByTimeAsync(5); });
  expect(dialog()).not.toBeNull();
});
it('does not stand in front of a hand that the player has to decide, whose time runs out', async () => {
  const seat = { cards: ['TH', '6S'], total: 16, soft: false, state: 'playing', doubled: false, result: null };
  const hand = { version: 0, phase: 'playing', commitment: C, dealer: { cards: ['9D'], hidden: 1, total: 9, soft: false, blackjack: false }, seats: [{ seat: 0, turn: 0, active: 0, insured: null, decideBy: soon(15_000), hands: [seat] }] };
  const own = (legal: object[]) => [{ seat: 0, currency: 'DEMO', stakes: [{ betId: 'b', betType: 'main', amount: '100', state: 'ACCEPTED', payout: null }], legal }];
  const playing = answer({ state: 'PLAYING' }, { taken: [0], hand });
  server = table(playing, {
    'GET /v1/play-session': due, 'GET /v1/rounds/r2/hand': { round: playing, seats: own([{ action: 'stand', hand: 0, stake: null }]) },
    'POST /v1/rounds/r2/actions': { round: answer({ state: 'DEALER' }, { taken: [0], hand: { ...hand, version: 1 } }), seats: own([]) },
  });
  await server.open(<BlackjackPage tableId="bj" solo={false} />);
  expect(dialog()).toBeNull();
  await press('Stand');
  expect(dialog(), 'but right after it').not.toBeNull();
});
