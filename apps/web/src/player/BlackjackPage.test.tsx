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
