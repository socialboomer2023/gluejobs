import { describe, expect, it } from 'vitest';
import type { HandView } from '@gp/contracts';
import { cardOf } from '@gp/game-blackjack';
import { applyEvent, cardText, deciding, newer, roundOf, secondsUntil, sums, totalText, type OwnSeat, type Round } from './blackjackModel';

const hand = (version: number, phase: HandView['phase'] = 'playing'): HandView => ({ version, phase, commitment: 'c'.repeat(64), dealer: { cards: ['9D'], hidden: 1, total: 9, soft: false, blackjack: false }, seats: [{ seat: 0, turn: version, active: 0, insured: null, decideBy: null, hands: [{ cards: ['TH', '6S'], total: 16, soft: false, state: 'playing', doubled: false, result: null }] }] });
const round = (o: Partial<Round> = {}): Round => ({ roundId: 'r2', sequence: 2, state: 'OPEN', closesAt: 'x', seats: 5, taken: [], hand: null, commitment: null, clientSeed: null, serverSeed: null, ...o });
const stake = (o: object = {}) => ({ betId: 'b', betType: 'main', amount: '100', state: 'SETTLED', payout: '200', ...o });

describe('a round', () => {
  it('never goes back, whatever arrives late', () => {
    const playing = round({ state: 'PLAYING', hand: hand(3), taken: [1] });
    expect(newer(playing, round({ state: 'LOCKED', taken: [2] }))).toMatchObject({ state: 'PLAYING', hand: { version: 3 }, taken: [1, 2] });
    expect(newer(playing, round({ state: 'PLAYING', hand: hand(2) })).hand!.version).toBe(3);
    expect(newer(playing, round({ state: 'PLAYING', hand: hand(4) })).hand!.version).toBe(4);
    expect(newer(playing, round({ roundId: 'r1', sequence: 1, state: 'SETTLED' }))).toBe(playing);
    expect(newer(playing, round({ roundId: 'r3', sequence: 3 }))).toMatchObject({ roundId: 'r3', hand: null });
    expect(newer(round({ state: 'SETTLED', clientSeed: 'c', serverSeed: 's' }), round({ state: 'SETTLED' }))).toMatchObject({ clientSeed: 'c', serverSeed: 's' });
    expect(newer(null, playing)).toBe(playing);
  });
  it('follows the events of the table, also the last version of the cards that comes twice', () => {
    let r = applyEvent(round({ roundId: 'r1', sequence: 1, state: 'SETTLED' }), 'round.opened', { roundId: 'r2', sequence: 2, closesAt: 'x' });
    expect(r).toMatchObject({ state: 'OPEN', seats: 5, hand: null });
    r = applyEvent(r, 'round.locked', { roundId: 'r2' });
    r = applyEvent(r, 'hand.dealt', { roundId: 'r2', hand: hand(0) });
    expect(r).toMatchObject({ state: 'PLAYING', hand: { version: 0 } });
    r = applyEvent(r, 'hand.action', { roundId: 'r2', hand: hand(2) });
    r = applyEvent(r, 'hand.action', { roundId: 'r2', hand: hand(1) });
    expect(r!.hand!.version).toBe(2);
    r = applyEvent(r, 'round.resolved', { roundId: 'r2' });
    expect(r).toMatchObject({ state: 'RESOLVED', hand: { version: 2 } });
    expect(applyEvent(r, 'hand.action', { roundId: 'r2', hand: hand(3) }), 'cards that come after the result are shown, the state stays').toMatchObject({ state: 'RESOLVED', hand: { version: 3 } });
    expect(applyEvent(r, 'round.voided', { roundId: 'other' })).toBe(r);
    expect(applyEvent(r, 'round.opened', { roundId: 'r9', tableId: 'alone', sequence: 9, closesAt: 'x' }), 'an own round at another table, or one that this page has opened itself').toBe(r);
    expect(applyEvent(r, 'bet.settled', { roundId: 'r2' })).toBe(r);
    expect(applyEvent(null, 'hand.dealt', { roundId: 'r2', hand: hand(0) })).toBeNull();
  });
  it('is read from the answer of the server', () => {
    expect(roundOf({ roundId: 'r', sequence: 3, state: 'OPEN', closesAt: 'c', serverTime: 't', commitment: null, clientSeed: null, serverSeed: null, play: { seats: 5, taken: [4], hand: null } })).toEqual(round({ roundId: 'r', sequence: 3, closesAt: 'c', taken: [4] }));
  });
});

describe('words for cards', () => {
  it('every card has its own name', () => {
    const all = Array.from({ length: 52 }, (_, i) => cardText(cardOf(i)));
    expect(new Set(all.map((c) => c.name)).size).toBe(52);
    expect(all.filter((c) => c.red)).toHaveLength(26);
    expect(cardText('TH')).toEqual({ rank: '10', sign: '♥', name: 'ten of hearts', red: true });
    expect(cardText('AS')).toEqual({ rank: 'A', sign: '♠', name: 'ace of spades', red: false });
  });
  it('totals', () => { expect([{ total: 17, soft: true }, { total: 21, soft: true }, { total: 16, soft: false }].map(totalText)).toEqual(['soft 17', '21', '16']); });
});

describe('the own seats', () => {
  const seat = (n: number, legal: OwnSeat['legal'], stakes: OwnSeat['stakes'] = [stake()]): OwnSeat => ({ seat: n, currency: 'DEMO', stakes, legal });
  it('add up when all is paid, also beyond 2^53', () => {
    expect(sums([])).toEqual({ staked: 0n, paid: null });
    expect(sums([seat(0, [], [stake(), stake({ betType: 'double', payout: null })])])).toEqual({ staked: 200n, paid: null });
    expect(sums([seat(0, [], [stake({ amount: '9007199254740993', payout: '18014398509481986' })]), seat(1, [], [stake({ payout: '0' })])])).toEqual({ staked: 9007199254741093n, paid: 18014398509481986n });
  });
  it('one after the other decides', () => {
    const legal = [{ action: 'stand', hand: 0, stake: null }];
    expect(deciding([seat(0, []), seat(3, legal), seat(4, legal)])?.seat).toBe(3);
    expect(deciding([seat(0, [])])).toBeUndefined();
  });
  it('the time left is that of the server', () => {
    const at = '2026-01-01T00:00:10.000Z';
    const now = Date.parse('2026-01-01T00:00:00.000Z');
    expect(secondsUntil(at, now, 0)).toBe(10);
    expect(secondsUntil(at, now, 3_000), 'its clock is ahead of ours').toBe(7);
    expect(secondsUntil(at, now + 60_000, 0)).toBe(0);
    expect(secondsUntil(null, now, 0)).toBe(0);
  });
});
