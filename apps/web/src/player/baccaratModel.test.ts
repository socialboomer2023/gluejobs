import { describe, expect, it } from 'vitest';
import { RulesSchema, BET_TYPES } from '@gp/game-baccarat';
import { BET_LABELS, betsOf, chipUnit, offered, outcomeText, applyEvent, newer, pays, resultText, returnText, roundOf, type Deal, type Round, type RoundAnswer, type TableRules } from './baccaratModel';

const deal: Deal = { player: { cards: ['2S', '4S'], total: 6 }, banker: { cards: ['KS', '7S'], total: 7 }, winner: 'banker', natural: false, playerPair: false, bankerPair: false, shoe: { start: 2, end: 6, last: false } };
const answer = (o: Partial<RoundAnswer> = {}): RoundAnswer => ({ configKey: 'bac', configVersion: 1, roundId: 'r2', sequence: 2, state: 'OPEN', closesAt: 'c', serverTime: 't', commitment: null, clientSeed: null, serverSeed: null, results: null, shoe: { roundId: 'r1', start: 2, commitment: 'c'.repeat(64), finished: false, preparing: false }, ...o });
const round = (o: Partial<Round> = {}): Round => ({ ...roundOf(answer()), ...o });
const rules = (game: object = {}, types: readonly string[] = BET_TYPES): TableRules => ({ configKey: 'bac', configVersion: 1, rules: RulesSchema.parse(game) as never, limits: { DEMO: Object.fromEntries(types.map((t) => [t, { min: '100', max: '5000' }])) }, rtp: [{ betType: 'banker', returned: '98942', staked: '100000' }] });

describe('a round', () => {
  it('has a deal when there is a result, and a burn card when the shoe is new', () => {
    expect(roundOf(answer())).toMatchObject({ deal: null, burn: null, shoe: { preparing: false } });
    expect(roundOf(answer({ state: 'SETTLED', results: deal }))).toMatchObject({ deal, burn: null });
    const burn = { card: '5H', count: 5 };
    expect(roundOf(answer({ results: { burn, shoe: { start: 0, end: 6, last: false } } }))).toMatchObject({ deal: null, burn });
    expect(roundOf(answer({ results: { ...deal, burn } }))).toMatchObject({ deal: { winner: 'banker' }, burn });
  });
  it('never goes back, whatever comes late or twice', () => {
    const old = round({ state: 'RESOLVED', deal });
    expect(newer(old, round())).toMatchObject({ state: 'RESOLVED', deal });
    expect(newer(old, round({ state: 'SETTLED' }))).toMatchObject({ state: 'SETTLED', deal });
    expect(newer(old, round({ roundId: 'r1', sequence: 1 }))).toBe(old);
    expect(newer(old, round({ roundId: 'r3', sequence: 3 }))).toMatchObject({ roundId: 'r3', deal: null });
  });
  it('says by which version it is played, from an answer and from an event, and forgets it only with the round', () => {
    expect(round().config).toBe('bac@1');
    const opened = { roundId: 'r3', sequence: 3, closesAt: 'd', configKey: 'bac', configVersion: 2 };
    expect(applyEvent(round(), 'round.opened', opened)!.config).toBe('bac@2');
    expect(applyEvent(applyEvent(round(), 'round.opened', opened), 'round.locked', { roundId: 'r3' })!.config).toBe('bac@2');
    const { configKey: _k, ...old } = opened;
    expect(applyEvent(round(), 'round.opened', old)!.config, 'a gateway of before does not say').toBeNull();
    expect(newer(round(), round({ config: null })).config).toBe('bac@1');
  });
  it('follows the events of its table', () => {
    const shoe = { roundId: 'r3', start: 0, commitment: null, preparing: true };
    const shuffle = applyEvent(round(), 'round.opened', { roundId: 'r3', sequence: 3, closesAt: 'd', shoe });
    expect(shuffle).toMatchObject({ roundId: 'r3', state: 'OPEN', shoe, deal: null });
    const locked = applyEvent(round(), 'round.locked', { roundId: 'r2' });
    expect(locked!.state).toBe('LOCKED');
    expect(applyEvent(locked, 'round.resolved', { roundId: 'r2', results: deal })).toMatchObject({ state: 'RESOLVED', deal });
    expect(applyEvent(locked, 'round.resolved', { roundId: 'other', results: deal })).toBe(locked);
    expect(applyEvent(locked, 'bet.settled', { roundId: 'r2' })).toBe(locked);
    expect(applyEvent(round(), 'round.opened', { roundId: 'x', sequence: 9, tableId: 'elsewhere', closesAt: 'd' }), 'an own round for one player').toMatchObject({ roundId: 'r2' });
  });
});

describe('the bets', () => {
  it('have a name for each that the game has', () => expect(Object.keys(BET_LABELS).sort()).toEqual([...BET_TYPES].sort()));
  it('are those that the table takes in this currency', () => {
    expect(offered(rules(), 'DEMO')).toEqual(['player_pair', 'tie', 'banker_pair', 'player', 'banker', 'player_dragon', 'either_pair', 'banker_dragon']);
    expect(offered(rules({}, ['banker', 'player']), 'DEMO')).toEqual(['player', 'banker']);
    expect(offered(rules(), 'FUN')).toEqual([]);
  });
  it('say what they pay, by the rules of the table', () => {
    const by = (game: object) => Object.fromEntries(BET_TYPES.map((t) => [t, pays(t, RulesSchema.parse(game) as never)]));
    expect(by({ eitherPairPays: 5, dragonBonus: { natural: 1, by: [1, 2, 4, 6, 10, 30] } })).toEqual({ player: '1 to 1', banker: '1 to 1, less 5 %', tie: '8 to 1', player_pair: '11 to 1', banker_pair: '11 to 1', either_pair: '5 to 1', player_dragon: 'up to 30 to 1', banker_dragon: 'up to 30 to 1' });
    expect(by({ banker: { rule: 'no-commission' }, tiePays: 9 })).toMatchObject({ banker: '1 to 1, 1 to 2 with six', tie: '9 to 1' });
    expect(by({ banker: { rule: 'commission', commissionBps: 250 } }).banker).toBe('1 to 1, less 2.5 %');
    expect(by({ banker: { rule: 'commission', commissionBps: 0 } }).banker).toBe('1 to 1');
  });
  it('and what they return on average', () => { expect(returnText(rules(), 'banker')).toBe('98.94 %'); expect(returnText(rules(), 'tie')).toBeNull(); });
  it('one for each place, however many chips lie there', () => {
    expect(betsOf([{ spot: 'tie', amount: 5n }, { spot: 'banker', amount: 1n }, { spot: 'tie', amount: 2n }])).toEqual([{ type: 'tie', amount: 7n }, { type: 'banker', amount: 1n }]);
  });
  it('a chip is always worth a stake that the table takes on the banker', () => {
    const unit = (exponent: number, game: object = {}) => chipUnit(exponent, RulesSchema.parse(game) as never);
    expect([unit(2), unit(0), unit(0, { rounding: 'down' }), unit(0, { banker: { rule: 'no-commission' } }), unit(2, { banker: { rule: 'commission', commissionBps: 250 } })]).toEqual([100n, 20n, 1n, 2n, 200n]);
  });
});

it('results in words', () => {
  expect([outcomeText(deal), resultText(deal)]).toEqual(['Banker wins, 7 to 6', 'Banker 7 to 6']);
  expect(outcomeText({ ...deal, winner: 'player', player: { cards: [], total: 8 }, natural: true })).toBe('Player wins with a natural, 8 to 7');
  expect(outcomeText({ ...deal, winner: 'tie', player: { cards: [], total: 7 } })).toBe('Tie, 7 to 7');
});
