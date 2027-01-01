import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GameContractError, parseGameConfig, planOf, resolveChecked, resolveShoe, type GameDefinition, type PlacedBet, type PlanDraw, type SharedShoe } from './index';

interface Config { shared: boolean }
const cards = (draws: readonly PlanDraw[]): number[] => draws[0]!.value as number[];
const pay = (bets: readonly PlacedBet<unknown>[], card: number) => bets.map((b) => ({ betId: b.betId, payout: card % 2 === 0 ? b.amount * 2n : 0n }));
const shoe: SharedShoe<Config, unknown> = {
  serves: (c) => c.shared,
  commitment: (draws) => String(cards(draws)[0]).padStart(64, 'a'),
  prepare: (_r, draws) => ({ results: { first: cards(draws)[0]! }, display: {}, end: 2 }),
  resolve: ({ bets, start }, draws) => ({ results: { card: cards(draws)[start]! }, display: {}, payouts: pay(bets, cards(draws)[start]!), end: start + 1, finished: start + 1 >= 9 }),
};
/** One card a round: even pays double. */
const evenCard: GameDefinition<Config, unknown> = {
  id: 'even-card', version: '1.0.0', rulesVersion: 'test', kind: 'shared-round', testOnly: true,
  configSchema: z.object({ shared: z.boolean() }).strict(),
  validateBet: () => ({ ok: true, betType: 'even', position: 'even', selection: {} }),
  plan: () => [{ kind: 'shuffle', purpose: 'cards', n: 12 }],
  resolve: ({ bets }, draws) => ({ results: { card: cards(draws)[0]! }, display: {}, payouts: pay(bets, cards(draws)[0]!) }),
  maxExposure: (bets) => bets.reduce((a, b) => a + b.amount * 2n, 0n),
  rtpModel: () => [{ betType: 'even', returned: 9n, staked: 10n }],
  shoe,
};
const configOf = (game: GameDefinition<Config, unknown>, shared = true) => parseGameConfig(game, { currencies: { USD: { exposureCap: '1000', limits: { default: { min: '1', max: '100' } } } }, game: { shared } });
const config = configOf(evenCard);
const plan = planOf(evenCard, 'r', config);
const draws: PlanDraw[] = [{ purpose: 'cards', drawSeq: 0, value: [3, 4, 5, 1, 0, 2, 6, 7, 8, 9, 10, 11] }];
const bets: PlacedBet<unknown>[] = [{ betId: 'a', betType: 'even', amount: 10n, selection: {} }];
const at = (start: number | null, game = evenCard, o: { bets?: PlacedBet<unknown>[]; config?: typeof config } = {}, d = draws) => resolveShoe(game, { roundId: 'r', config, bets: start === null ? [] : bets, start, ...o }, plan, d);
const broken = (change: Partial<SharedShoe<Config, unknown>>): GameDefinition<Config, unknown> => ({ ...evenCard, shoe: { ...shoe, ...change } });

describe('a game whose rounds share a shoe', () => {
  it('has a round that prepares it, and rounds that go on where the last one ended', () => {
    expect(at(null)).toEqual({ results: { first: 3 }, display: {}, payouts: [], end: 2, finished: false });
    expect(at(4)).toEqual({ results: { card: 0 }, display: {}, payouts: [{ betId: 'a', payout: 20n }], end: 5, finished: false });
    expect(at(8)).toMatchObject({ finished: true });
  });
  it('is not resolved like one with draws of its own, and the other way round', () => {
    expect(() => resolveChecked(evenCard, { roundId: 'r', config, bets }, plan, draws)).toThrow(GameContractError);
    const own = configOf(evenCard, false);
    expect(resolveChecked(evenCard, { roundId: 'r', config: own, bets }, plan, draws).payouts).toEqual([{ betId: 'a', payout: 0n }]);
    expect(() => at(4, evenCard, { config: own })).toThrow('do not share');
    const { shoe: _none, ...without } = evenCard;
    expect(() => at(4, without)).toThrow('do not share');
  });
  let calls = 0;
  it.each<[string, () => unknown, string]>([
    ['bets on the round that prepares the shoe', () => at(null, evenCard, { bets }), 'nobody can bet'],
    ['draws that are not those of the plan', () => at(4, evenCard, {}, [{ ...draws[0]!, value: [1, 2] }]), 'not those of the plan'],
    ['a round that uses no card', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), end: 4 }) })), 'uses no card'],
    ['a new shoe of which no card is used', () => at(null, broken({ prepare: (r, d) => ({ ...shoe.prepare(r, d), end: 0 }) })), 'uses no card'],
    ['an end that is no number', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), end: 4.5 }) })), 'uses no card'],
    ['a shoe of which nobody knows whether it is finished', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), finished: undefined as never }) })), 'malformed'],
    ['a bet that is not paid', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), payouts: [] }) })), 'do not match'],
    ['a payout above the worst case', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), payouts: [{ betId: 'a', payout: 21n }] }) })), 'worst case'],
    ['amounts in results', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), results: { x: 1n as never } }) })), 'malformed'],
    ['another answer when asked again', () => at(4, broken({ resolve: (r, d) => ({ ...shoe.resolve(r, d), results: { n: calls++ } }) })), 'differs'],
    ['another answer about the new shoe', () => at(null, broken({ prepare: (r, d) => ({ ...shoe.prepare(r, d), results: { n: calls++ } }) })), 'differs'],
  ])('refuses %s', (_what, run, message) => {
    expect(run).toThrow(GameContractError);
    expect(run).toThrow(message);
  });
});
