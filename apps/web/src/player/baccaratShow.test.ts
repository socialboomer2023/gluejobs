import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { baccarat, cardOf, totalOf } from '@gp/game-baccarat';
import { LIMIT_MS, next } from './beats';
import type { Deal, Round } from './baccaratModel';
import { START, follow, rest, shownOf, type Beat, type Show } from './baccaratShow';

const SIX: Deal = { player: { cards: ['2S', '3S', '6H'], total: 1 }, banker: { cards: ['KS', '6S', '2D'], total: 8 }, winner: 'banker', natural: false, playerPair: false, bankerPair: false, shoe: { start: 2, end: 8, last: false } };
const FOUR: Deal = { player: { cards: ['9S', 'KS'], total: 9 }, banker: { cards: ['TS', 'JS'], total: 0 }, winner: 'player', natural: true, playerPair: false, bankerPair: false, shoe: { start: 2, end: 6, last: true } };
const shoe = { roundId: 's', start: 2, commitment: 'c'.repeat(64), preparing: false, finished: false };
const round = (o: Partial<Round> = {}): Round => ({ roundId: 'r', sequence: 2, state: 'OPEN', closesAt: 'x', config: null, deal: null, burn: null, shoe, commitment: null, clientSeed: null, serverSeed: null, ...o });
const play = (s: Show): Beat[] => { const seen = [s.now]; while (s.queue.length > 0) { s = next(s); seen.push(s.now); } return seen; };
const live = { instant: false, solo: false };
const open = follow(START, round(), live);
const words = (beats: Beat[]) => beats.map((b) => b.say).filter((w, i, a) => w !== a[i - 1]);

describe('a round at a live table', () => {
  it('no more bets, four cards in turn, third cards after the totals, chips', () => {
    const beats = play(follow(open, round({ state: 'RESOLVED', deal: SIX }), { ...live, limit: 60_000 }));
    expect(beats.map((b) => b.pose).filter((p, i, a) => p !== a[i - 1])).toEqual(['no-more-bets', 'dealing', 'waiting', 'playing', 'paying']);
    expect(beats.flatMap((b) => (b.flying ? [`${b.flying.side} ${b.flying.index}`] : []))).toEqual(['player 0', 'banker 0', 'player 1', 'banker 1', 'player 2', 'banker 2']);
    expect(words(beats)).toEqual(['No more bets', 'Dealing', 'Player has 5, banker 6', 'Player draws a third card', 'Banker draws a third card', 'Banker wins, 8 to 1']);
    expect(beats.at(-1)!.table!.result).toBe(SIX);
  });
  it('a natural ends it after four cards', () => {
    const beats = play(follow(open, round({ state: 'RESOLVED', deal: FOUR }), live));
    expect(beats.filter((b) => b.flying)).toHaveLength(4);
    expect(words(beats)).toEqual(['No more bets', 'Dealing', 'Player has 9, banker 0: a natural', 'Player wins with a natural, 9 to 0. That was the last round of this shoe']);
  });
  it('shows a card only when it has arrived, and a total only of cards that lie face up', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 1, max: 1e9 }), (start, seed) => {
      const order = Array.from({ length: 416 }, (_, i) => (i * 181 + seed) % 416);
      const deal = baccarat.shoe!.resolve({ roundId: 'r', config: baccarat.configSchema.parse({ cutCard: 402 }), bets: [], start }, [{ purpose: 'shoe', drawSeq: 0, value: order }]).results as unknown as Deal;
      const beats = play(follow(open, round({ state: 'RESOLVED', deal }), live));
      const sequence = order.slice(start, deal.shoe.end).map(cardOf);
      let seen = 0;
      for (const b of beats) {
        if (!b.table) continue;
        const up = [...b.table.player.cards, ...b.table.banker.cards].filter((c) => c !== null);
        expect([...up].sort()).toEqual(sequence.slice(0, up.length).sort());
        expect(up.length).toBeGreaterThanOrEqual(seen);
        seen = up.length;
        for (const side of ['player', 'banker'] as const) expect(b.table[side].total).toBe(b.table[side].cards.every((c) => c === null) ? null : totalOf(b.table[side].cards.filter((c) => c !== null)));
        if (!b.paying && b !== beats.at(-1)) expect(b.table.result).toBeNull();
      }
      expect(seen).toBe(sequence.length);
    }), { numRuns: 300, seed: 3 });
  });
  it('catches up within its limit, and a new round drops what is left', () => {
    const show = follow(open, round({ state: 'RESOLVED', deal: SIX }), live);
    expect(play(show).slice(0, -1).reduce((a, b) => a + b.ms, 0)).toBeLessThanOrEqual(LIMIT_MS);
    expect(follow(next(show), round({ roundId: 'q', sequence: 3 }), live)).toMatchObject({ queue: [], now: { pose: 'idle', say: 'Place your bets', table: null } });
  });
  it('whoever comes in the middle, or wants no motion, sees the table as it is', () => {
    for (const s of [follow(START, round({ state: 'RESOLVED', deal: SIX }), live), follow(open, round({ state: 'RESOLVED', deal: SIX }), { ...live, instant: true })]) expect(s).toMatchObject({ queue: [], now: { pose: 'paying', table: shownOf(SIX) } });
  });
  it('a report that says the same again changes nothing', () => {
    const show = follow(open, round({ state: 'RESOLVED', deal: SIX }), live);
    const again = follow(show, round({ state: 'SETTLED', deal: SIX }), live);
    expect(again.now).toBe(show.now);
    expect(again.queue.length).toBe(show.queue.length);
  });
});

describe('a new shoe', () => {
  const fresh = { roundId: 'n', start: 0, commitment: null, preparing: true, finished: false };
  const shuffle = round({ roundId: 'n', sequence: 3, shoe: fresh });
  it('is shuffled before everybody\'s eyes, and its first card says how many are burned', () => {
    const began = follow(open, shuffle, live);
    expect(began.now).toMatchObject({ pose: 'shuffling', say: 'Shuffling a new shoe', table: null });
    const beats = play(follow(began, { ...shuffle, state: 'SETTLED', burn: { card: '5H', count: 5 } }, live));
    expect(beats.some((b) => b.flying?.side === 'burn' && b.table!.burn!.card === null)).toBe(true);
    expect(beats.at(-1)).toMatchObject({ say: 'The first card is a 5: 5 cards are burned', table: { burn: { card: '5H', count: 5 } } });
    expect(rest({ ...shuffle, state: 'LOCKED' }).say, 'betting was never open').toBe('Shuffling a new shoe');
    expect(rest({ ...shuffle, state: 'SETTLED', burn: { card: 'AH', count: 1 } }).say).toBe('The first card is an ace: 1 card is burned');
    expect(rest({ ...shuffle, state: 'SETTLED', burn: { card: 'KH', count: 10 } }).say).toBe('The first card is a king: 10 cards are burned');
  });
  it('a single player has one for every round: shuffled first, burned after the bet', () => {
    const solo = { instant: false, solo: true };
    const r = round({ shoe: null });
    const began = follow(START, r, solo);
    expect(began.now).toMatchObject({ pose: 'shuffling', say: 'Place your bets' });
    const beats = play(follow({ ...began, queue: [], now: rest(r) }, { ...r, state: 'SETTLED', burn: { card: '2H', count: 2 }, deal: FOUR }, solo));
    expect(beats.map((b) => b.flying?.side).filter(Boolean)).toEqual(['burn', 'player', 'banker', 'player', 'banker']);
    expect(words(beats)).not.toContain('No more bets');
    expect(beats.at(-1)!.say, 'every round is the last one here').toBe('Player wins with a natural, 9 to 0');
  });
});
