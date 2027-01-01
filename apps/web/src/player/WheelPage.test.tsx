// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EXAMPLE_WHEEL, wheelRtp } from '@gp/game-money-wheel';
import { Server, pass } from '../../test/page';
import { WheelPage } from './WheelPage';
import type { LiveOptions } from './live';
import { WHEEL_TITLE, type Bonus, type Kind, type Result, type Spin } from './wheelModel';

let server: Server;
vi.mock('./live', () => ({ Live: class { constructor(private readonly o: LiveOptions) {} start() { server.live.push(this.o); this.o.onState('live'); return this; } stop() {} } }));
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const soon = (ms = 20_000) => new Date(Date.now() + ms).toISOString();
const answer = (sequence = 1, o: object = {}) => ({ roundId: `r${sequence}`, sequence, state: 'OPEN', closesAt: soon(), serverTime: soon(0), results: null, configKey: 'w', configVersion: 1, ...o });
const rulesOf = (configVersion = 1, more: object = {}) => ({
  configKey: 'w', configVersion, rules: EXAMPLE_WHEEL, limits: { DEMO: Object.fromEntries(wheelRtp(EXAMPLE_WHEEL).map((e) => [e.betType, { min: '10', max: '10000' }])) },
  rtp: wheelRtp(EXAMPLE_WHEEL).map((e) => ({ betType: e.betType, returned: String(e.returned), staked: String(e.staked) })), maxWin: { DEMO: '50000000' }, lowest: [{ currency: 'DEMO', betType: 'grand_wheel', stake: '10000', returned: '946', staked: '1000' }], ...more,
});
let history: object[];
const table = (round: object, o: Record<string, unknown> = {}) => {
  history = [];
  return new Server({
    'GET /v1/tables/w/round': () => ({ round }), 'GET /v1/tables/w/results': { results: [] }, 'GET /v1/tables/w/rules': rulesOf(), 'GET /v1/history': () => ({ items: history }), 'GET /v1/play-session': { session: null }, 'POST /v1/play-session': {},
    'POST /v1/rounds/r1/bets': () => ({ betId: 'b', realityCheckDue: false }), ...o,
  });
};
const spin = (segment: Kind, slot: Spin['topSlot'] = { segment: null, multiplier: 3 }): Spin => ({ topSlot: slot, wheel: { index: EXAMPLE_WHEEL.wheel.indexOf(segment), segment }, topSlotHit: slot?.segment === segment });
const result = (s: Spin, bonus: Bonus | null, multiplier: number): Result => ({ ...s, bonus, multiplier, limited: false });
const spot = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
/** Every word and name that the page holds, seen or not. */
const said = () => [document.body.textContent, ...[...document.querySelectorAll('*')].flatMap((e) => [...e.attributes].filter((a) => /^(aria-|data-|title|value|href|class)/.test(a.name)).map((a) => `${a.name}=${a.value}`))].join(' ');
/** In steps, so that what one picture leads to has its time too. */
const watch = async (ms: number) => { for (let i = 0; i < ms; i += 100) await pass(100); };
const open = async (round: object = answer(), o: Record<string, unknown> = {}) => { server = table(round, o); await server.open(<WheelPage tableId="w" />); };

it('shows the wheel, all eight bets, their returns and the most that can be won, before anybody bets', async () => {
  await open();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(WHEEL_TITLE);
  expect(screen.getByRole('group', { name: 'Places for bets' }).querySelectorAll('button')).toHaveLength(8);
  expect(document.querySelectorAll('.wheel .segment')).toHaveLength(54);
  expect(screen.getByTestId('returns').textContent).toMatch(/Coin Flip2 to 100 to 140\.10 to 10095\.20 %95\.20 %/);
  expect(screen.getByTestId('returns').textContent).toContain('94.87 %94.60 %');
  expect(screen.getByTestId('max-win').textContent).toContain('500,000.00 DEMO');
  expect(said()).toContain('Nothing that you choose in a bonus changes its result.');
});

it('sends one bet for each place, and keeps what is refused with the reason', async () => {
  await open(answer(), { 'POST /v1/rounds/r1/bets': (_p: string, b: any) => { if (b.selection.type === 'pachinko') throw new Error('the stake is above the limit'); return { betId: 'b' }; } });
  fireEvent.click(spot(/^5, pays 5 to 1$/)); fireEvent.click(spot(/^5, pays/)); fireEvent.click(spot(/^Pachinko/));
  fireEvent.click(screen.getByRole('button', { name: 'Place bets: 3.00 DEMO' }));
  await pass(1);
  expect(server.asked('POST', '/v1/rounds/r1/bets').map((c) => [c.body.selection, c.body.amount])).toEqual([[{ type: 'number_5' }, '200'], [{ type: 'pachinko' }, '100']]);
  expect(screen.getByRole('alert').textContent).toContain('Pachinko: ');
  expect(spot(/^Pachinko.*1 to be placed$/)).toBeDefined();
});

it('tells the result of a number when the wheel has stopped, and not before: not in words, not in the balance, not in the list', async () => {
  await open();
  const s = spin('number_10', { segment: 'number_10', multiplier: 25 });
  history = [{ betId: 'b', roundId: 'r1', betType: 'number_10', amount: '100', state: 'SETTLED', payout: '25100', currency: 'DEMO' }];
  await server.tell('table:w', 'round.locked', { roundId: 'r1' });
  await server.tell('table:w', 'round.resolved', { roundId: 'r1', results: result(s, null, 250) });
  const asked = server.refreshes;
  await server.tell('me', 'bet.settled', {});
  await watch(1_500);
  const hidden = () => { expect(said()).not.toMatch(/250×|251\.00|pays 250|data-stopped|=strip/); expect(screen.getByTestId('outcome').textContent).toBe(''); expect(server.refreshes, 'the balance is not asked for').toBe(asked); };
  hidden();
  expect(screen.getByTestId('top-slot').textContent).toBe('??');
  await watch(1_500);
  expect(screen.getByTestId('top-slot').textContent).toBe('1025 ×');
  hidden();
  await watch(3_000);
  hidden();
  await watch(4_000);
  expect(screen.getByTestId('outcome').textContent).toBe('You get 251.00 DEMO');
  expect(server.refreshes).toBeGreaterThan(asked);
  expect(screen.getByTestId('wheel').dataset.stopped).toBe('number_10');
  expect(screen.getByTestId('strip').textContent).toBe('10250×');
  expect(spot(/^10, pays/).className).toContain('won');
});

const GRID = Array.from({ length: 48 }, (_, i) => 7_000 + i);
it('a bonus: a pick stays in the browser, changes nothing, and what the targets hide is not in the page before they are opened', async () => {
  await open();
  const s = spin('target_hunt');
  await server.tell('table:w', 'round.locked', { roundId: 'r1' });
  await server.tell('table:w', 'round.bonus', { roundId: 'r1', results: s, bonusAt: soon(9_000) });
  await watch(9_000);
  expect(screen.getByTestId('round-state').textContent).toBe('The bonus is played');
  const calls = server.calls.length;
  fireEvent.click(spot(/^Target 5$/));
  expect(spot(/^Target 5$/).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText(/your choice changes nothing/)).toBeDefined();
  expect(server.calls.length, 'nothing is sent').toBe(calls);
  await server.tell('table:w', 'round.resolved', { roundId: 'r1', results: result(s, { type: 'target_hunt', grid: GRID, target: 11, multiplier: 7_011 }, 7_011) });
  await watch(8_500);
  expect(said()).not.toMatch(/7,?0\d\d/);
  await watch(1_700);
  expect(said()).toContain('Target 12, 7011, drawn');
  expect(screen.getByText(/You pointed at target 5\. One target counts for everybody/)).toBeDefined();
  expect(server.calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/v1/play-session']);
});

it.each<[Kind, Bonus, RegExp]>([
  ['coin_flip', { type: 'coin_flip', red: 7_001, blue: 7_002, side: 'blue', multiplier: 7_002 }, /7002 ×/],
  ['pachinko', { type: 'pachinko', slots: [...Array(14).fill(7_003), 'double', 'double'], drops: [14, 0], factor: 2, multiplier: 14_006 }, /14006/],
  ['grand_wheel', { type: 'grand_wheel', flapper: 1, spins: [9, 0], factor: 2, multiplier: 400 }, /It points at 400/],
])('%s is played to its end, and nothing of it is there when it begins', async (kind, bonus, end) => {
  await open();
  const s = spin(kind);
  await server.tell('table:w', 'round.bonus', { roundId: 'r1', results: s, bonusAt: soon(9_000) });
  await watch(9_000);
  expect(said()).not.toMatch(/70\d\d|14006|flapper counts/);
  await server.tell('table:w', 'round.resolved', { roundId: 'r1', results: result(s, bonus, bonus.multiplier) });
  await pass(1);
  expect(screen.getByTestId('outcome').textContent).toBe('');
  await watch(25_000);
  expect(said()).toMatch(end);
  expect(screen.getByTestId('round-state').textContent).toBe('The round is over');
});

it('says when the most that can be won has cut a payout, and by how much', async () => {
  localStorage.setItem('gp-skip-animation', 'on');
  await open();
  const s = spin('number_1');
  history = [{ betId: 'b', roundId: 'r1', betType: 'number_1', amount: '100', state: 'SETTLED', payout: '150', fullPayout: '200', currency: 'DEMO' }];
  await server.tell('table:w', 'round.resolved', { roundId: 'r1', results: result(s, null, 1) });
  await server.tell('me', 'bet.settled', {});
  await pass(200);
  expect(screen.getByTestId('outcome').textContent).toBe('You get 1.50 DEMO: the most that one player can win in a round. Without this limit it would have been 2.00 DEMO');
});

it('without motion everything that was told is there at once', async () => {
  localStorage.setItem('gp-skip-animation', 'on');
  await open();
  const s = spin('coin_flip');
  await server.tell('table:w', 'round.bonus', { roundId: 'r1', results: s, bonusAt: soon(9_000) });
  expect(screen.getByTestId('wheel').dataset.stopped).toBe('coin_flip');
  expect(screen.getByTestId('coin-red').textContent).toBe('Red?');
  await server.tell('table:w', 'round.resolved', { roundId: 'r1', results: result(s, { type: 'coin_flip', red: 2, blue: 100, side: 'red', multiplier: 2 }, 2) });
  expect(screen.getByTestId('coin-red').className).toContain('chosen');
  expect(screen.getByTestId('dealer-says').textContent).toBe('Coin Flip pays 2 to 1');
});

it('takes back chips and says so when a round has other rules, and takes no bet without the rules of the round', async () => {
  let version = 1;
  await open(answer(), { 'GET /v1/tables/w/rules': () => { if (version === 3) throw new Error('away'); return rulesOf(version, version === 1 ? {} : { maxWin: { DEMO: '100' } }); } });
  fireEvent.click(spot(/^Coin Flip/));
  version = 2;
  await server.tell('table:w', 'round.opened', { roundId: 'r2', sequence: 2, closesAt: soon(), configKey: 'w', configVersion: 2 });
  expect(spot(/^Coin Flip, pays 2 to 100 to 1$/).disabled).toBe(false);
  expect(screen.getByText(/have changed/)).toBeDefined();
  version = 3;
  await server.tell('table:w', 'round.opened', { roundId: 'r3', sequence: 3, closesAt: soon(), configKey: 'w', configVersion: 3 });
  expect(screen.queryByRole('button', { name: /^Coin Flip/ })).toBeNull();
});

it('the stakes of a round that was called off come back', async () => {
  await open();
  await server.tell('table:w', 'round.bonus', { roundId: 'r1', results: spin('coin_flip'), bonusAt: soon() });
  await server.tell('table:w', 'round.voided', { roundId: 'r1', reason: 'cannot_finish' });
  expect(screen.getByTestId('round-state').textContent).toBe('The round was called off, stakes are returned');
});
