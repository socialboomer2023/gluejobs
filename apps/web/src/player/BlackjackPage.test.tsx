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
