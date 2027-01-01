// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Server, pass } from '../../test/page';
import { BaccaratPage } from './BaccaratPage';
import type { LiveOptions } from './live';

let server: Server;
vi.mock('./live', () => ({ Live: class { constructor(private readonly o: LiveOptions) {} start() { server.live.push(this.o); this.o.onState('live'); return this; } stop() {} } }));
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gp-skip-animation', 'on'); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const C = 'c'.repeat(64);
const soon = (ms = 20_000) => new Date(Date.now() + ms).toISOString();
const answer = (sequence: number, configVersion: number, o: object = {}) => ({
  roundId: `r${sequence}`, sequence, state: 'OPEN', closesAt: soon(), serverTime: soon(0), commitment: null, clientSeed: null, serverSeed: null, results: null, configKey: 'bac', configVersion,
  shoe: { roundId: 'r1', start: 2, commitment: C, finished: false, preparing: false }, ...o,
});
const rulesOf = (configVersion: number, tiePays: number, max = '5000') => ({
  configKey: 'bac', configVersion, rules: { banker: { rule: 'commission', commissionBps: 500 }, rounding: 'refuse', tiePays, pairPays: 11, eitherPairPays: null, dragonBonus: null },
  limits: { DEMO: { player: { min: '100', max }, tie: { min: '100', max } } }, rtp: [{ betType: 'tie', returned: String(856404 + (tiePays - 8) * 95156), staked: '1000000' }],
});
const VERSIONS: Record<number, object> = { 1: rulesOf(1, 8), 2: rulesOf(2, 9), 3: rulesOf(3, 9) };
/** A table whose rounds are played by the versions that are given, and that answers like the engine. */
const table = (round: ReturnType<typeof answer>, versions: Record<string, number>) => new Server({
  'GET /v1/tables/bac/round': { round }, 'GET /v1/tables/bac/results': { results: [] }, 'GET /v1/history': { items: [] },
  'GET /v1/play-session': { session: null }, 'POST /v1/play-session': { session: {} }, 'POST /v1/instant-rounds': round,
  'GET /v1/tables/bac/rules': (path: string) => VERSIONS[versions[new URLSearchParams(path.split('?')[1]).get('roundId') ?? 'now']!],
});
const opened = (sequence: number, configVersion: number, o: object = {}) => server.tell('table:bac', 'round.opened', { roundId: `r${sequence}`, sequence, closesAt: soon(), configKey: 'bac', configVersion, shoe: answer(sequence, configVersion).shoe, ...o });
const spot = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const returns = () => screen.getByTestId('returns').textContent;
const changed = () => screen.queryByText(/have changed/);

it('shows the payouts, limits and returns of the new version with the first round that is played by it', async () => {
  const versions: Record<string, number> = { now: 1, r2: 1, r3: 1, r4: 2, r5: 2 };
  server = table(answer(2, 1), versions);
  await server.open(<BaccaratPage tableId="bac" solo={false} />);
  fireEvent.click(spot(/^Tie, pays 8 to 1$/));
  expect(returns()).toContain('85.64 %');
  versions.now = 2; // created while the page is open
  await opened(3, 1);
  expect(spot(/^Tie, pays 8 to 1, 1 to be placed$/).disabled, 'this round still pays what the old version says').toBe(false);
  expect(changed()).toBeNull();
  await opened(4, 2);
  expect(spot(/^Tie, pays 9 to 1$/).disabled, 'chips that were put down for other odds are taken back').toBe(false);
  expect(returns()).toContain('95.16 %');
  expect(changed()).not.toBeNull();
  const asked = server.asked('GET', '/v1/tables/bac/rules').length;
  await opened(5, 2);
  expect(server.asked('GET', '/v1/tables/bac/rules'), 'nothing is asked for again').toHaveLength(asked);
});

it('takes no bet while it does not know what the round pays, and asks again with the next one', async () => {
  const versions: Record<string, number> = { now: 1, r2: 1, r3: 2, r4: 2 };
  server = table(answer(2, 1), versions);
  await server.open(<BaccaratPage tableId="bac" solo={false} />);
  const good = server.answers['GET /v1/tables/bac/rules'];
  server.answers['GET /v1/tables/bac/rules'] = () => { throw new Error('away'); };
  await opened(3, 2);
  expect(screen.queryByRole('button', { name: /^Tie/ }), 'no odds are better than wrong ones').toBeNull();
  expect(screen.getByRole('alert')).toBeDefined();
  server.answers['GET /v1/tables/bac/rules'] = good;
  await opened(4, 2);
  expect(spot(/^Tie, pays 9 to 1$/).disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('notices a new version also after the connection was lost, when no event tells of it', async () => {
  server = table(answer(2, 1), { now: 2, r2: 1, r7: 2 });
  await server.open(<BaccaratPage tableId="bac" solo={false} />);
  expect(spot(/^Tie, pays 8 to 1$/)).toBeDefined();
  server.answers['GET /v1/tables/bac/round'] = { round: answer(7, 2) };
  server.live.at(-1)!.onReload('table:bac');
  await pass(1);
  expect(spot(/^Tie, pays 9 to 1$/)).toBeDefined();
});

it('a version that changes nothing a player sees says nothing and leaves the chips where they are', async () => {
  server = table(answer(2, 2), { now: 2, r2: 2, r3: 3 });
  await server.open(<BaccaratPage tableId="bac" solo={false} />);
  fireEvent.click(spot(/^Tie, pays 9 to 1$/));
  await opened(3, 3);
  expect(spot(/^Tie, pays 9 to 1, 1 to be placed$/).disabled).toBe(false);
  expect(changed()).toBeNull();
});

it('a round for one player that was opened before the change shows what it pays', async () => {
  const { shoe: _none, ...alone } = answer(2, 1, { commitment: C, closesAt: soon(600_000) });
  server = table(alone as never, { now: 2, r2: 1 });
  await server.open(<BaccaratPage tableId="bac" solo />);
  expect(spot(/^Tie, pays 8 to 1$/).disabled).toBe(false);
  expect(changed()).toBeNull();
  expect(server.asked('GET', '/v1/tables/bac/rules').at(-1)!.path).toBe('/v1/tables/bac/rules?roundId=r2');
});
