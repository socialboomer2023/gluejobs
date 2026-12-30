import { describe, expect, it } from 'vitest';
import { GameRegistry, foldPlay, parseGameConfig, planOf, type PlayInput } from '@gp/game-sdk';
import { blackjack, cardOf } from './index';
import { scriptedBlackjack, stack } from './testing';

const raw = (game: object) => ({ rtpBounds: { minBps: 9000, maxBps: 9990 }, currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '2', max: '1000' } } } }, game });
const order = Array.from({ length: 52 }, (_, i) => 51 - i);

describe('the shoe for tests', () => {
  it('has the given cards on top and every card once', () => {
    const s = stack(order, ['8S', '6D', '8H']);
    expect(s.slice(0, 3).map(cardOf)).toEqual(['8S', '6D', '8H']);
    expect([...s].sort((a, b) => a - b)).toEqual([...order].reverse());
  });
  it('plays by the same rules', () => {
    const config = parseGameConfig(scriptedBlackjack, raw({ decks: 1, seats: 1, script: ['8S', '6D', '8H', 'TD'] }));
    const draws: PlayInput['draws'] = [{ purpose: 'shoe', drawSeq: 0, value: order }, { purpose: 'shoe-salt', drawSeq: 0, value: '00'.repeat(32) }];
    const play = foldPlay(scriptedBlackjack, { roundId: 'r', config, plan: planOf(scriptedBlackjack, 'r', config), draws, start: 0, bets: [{ betId: 'b', betType: 'main', amount: 100n, selection: { seat: 0 } }], extras: [], actions: [] });
    expect(scriptedBlackjack.publicView(play.context, play.state)).toMatchObject({ dealer: { cards: ['6D'] }, seats: [{ hands: [{ cards: ['8S', '8H'] }] }] });
  });
  it('is refused outside tests, and is not what the package offers', () => {
    expect(() => new GameRegistry([scriptedBlackjack])).toThrow('test game');
    const env = process.env.NODE_ENV;
    try { for (const e of ['production', 'staging', undefined]) { if (e === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = e; expect(() => new GameRegistry([scriptedBlackjack], { allowTestGames: true }), String(e)).toThrow('test game'); } } finally { process.env.NODE_ENV = env; }
    expect(() => parseGameConfig(blackjack, raw({ script: ['8S'] }))).toThrow();
  });
  it('refuses a script with more cards of a kind than there are', () => {
    for (const script of [['8S', '8S'], ['XX'], [1]]) expect(() => parseGameConfig(scriptedBlackjack, raw({ decks: 1, seats: 1, script })), JSON.stringify(script)).toThrow('invalid game configuration');
    expect(() => parseGameConfig(scriptedBlackjack, raw({ decks: 2, seats: 1, script: ['8S', '8S'] }))).not.toThrow();
  });
});
