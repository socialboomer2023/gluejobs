import { expect, it } from 'vitest';
import { GameRegistry, parseGameConfig, planOf, resolveChecked } from '@gp/game-sdk';
import { baccarat } from './index';
import { scriptedBaccarat } from './testing';

const raw = (game: object) => ({ currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '20', max: '1000' } } } }, game });
const order = Array.from({ length: 416 }, (_, i) => 415 - i);

it('deals the cards of the script, by the same rules', () => {
  const config = parseGameConfig(scriptedBaccarat, raw({ script: ['AS', '5C', '9H', 'TD', 'KS', '3C'] }));
  const r = resolveChecked(scriptedBaccarat, { roundId: 'r', config, bets: [{ betId: 'b', betType: 'player', amount: 100n, selection: { type: 'player' } }] }, planOf(scriptedBaccarat, 'r', config), [{ purpose: 'shoe', drawSeq: 0, value: order }]);
  expect(r).toMatchObject({ results: { burn: { card: 'AS', count: 1 }, player: { cards: ['9H', 'KS'], total: 9 }, banker: { cards: ['TD', '3C'] } }, payouts: [{ payout: 200n }] });
});
it('is refused outside tests, and is not what the package offers', () => {
  expect(() => new GameRegistry([scriptedBaccarat])).toThrow('test game');
  const env = process.env.NODE_ENV;
  try { process.env.NODE_ENV = 'production'; expect(() => new GameRegistry([scriptedBaccarat], { allowTestGames: true })).toThrow('test game'); } finally { process.env.NODE_ENV = env; }
  expect(() => parseGameConfig(baccarat, raw({ script: ['8S'] }))).toThrow();
});
it('refuses a script that cannot be dealt, or a shoe for many rounds', () => {
  for (const game of [{ script: Array(9).fill('8S') }, { script: ['XX'] }, { script: [], cutCard: 300 }, { script: [], decks: 5 }, {}]) expect(() => parseGameConfig(scriptedBaccarat, raw(game)), JSON.stringify(game)).toThrow('invalid game configuration');
});
