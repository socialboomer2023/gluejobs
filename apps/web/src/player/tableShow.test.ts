import { describe, expect, it } from 'vitest';
import type { HandView } from '@gp/contracts';
import { cardOf, totalOf } from '@gp/game-blackjack';
import type { Round } from './blackjackModel';
import { CARD_MS, LIMIT_MS, START, follow, next, rest, skip, sumOf, tableOf, type Beat, type Show, type ShownTable } from './tableShow';

type HandPart = Partial<HandView['seats'][number]['hands'][number]> & { cards: string[] };
const h = (o: HandPart): HandView['seats'][number]['hands'][number] => ({ ...sumOf(o.cards), state: 'playing', doubled: false, result: null, ...o });
const seat = (n: number, hands: HandPart[], o: Partial<HandView['seats'][number]> = {}): HandView['seats'][number] => ({ seat: n, turn: 0, active: 0, insured: null, decideBy: null, hands: hands.map(h), ...o });
const view = (version: number, dealer: string[], seats: HandView['seats'], done = false): HandView => ({
  version, phase: done ? 'done' : 'playing', commitment: 'c'.repeat(64), dealer: { cards: dealer, hidden: done ? 0 : 1, ...sumOf(dealer), blackjack: false }, seats,
});
const round = (o: Partial<Round> = {}): Round => ({ roundId: 'r1', sequence: 1, state: 'OPEN', closesAt: 'x', seats: 5, taken: [], hand: null, commitment: null, clientSeed: null, serverSeed: null, ...o });
const LIVE = { instant: false, solo: false, own: [] as number[] };

/** What is seen from here until nothing moves any more. */
function play(show: Show): Beat[] { const seen = [show.now]; while (show.queue.length > 0) { show = next(show); seen.push(show.now); } return seen; }
const opened = (): Show => skip(follow(START, round(), LIVE), LIVE);
const flights = (beats: Beat[]) => beats.flatMap((b) => (b.flying ? [`${b.flying.seat}.${b.flying.hand}.${b.flying.index}`] : []));
const faces = (t: ShownTable | null): string[] => (t ? [...t.dealer.cards, ...t.seats.flatMap((s) => s.hands.flatMap((x) => x.cards))].filter((c) => c !== null) : []);

const DEALT = view(0, ['TD'], [seat(1, [{ cards: ['8S', '8H'] }]), seat(3, [{ cards: ['TS', '9H'] }])]);
const FINAL = view(3, ['TD', '6C', '5H'], [seat(1, [{ cards: ['8S', '8H', '4C'], state: 'stood', result: 'lose' }], { active: null }), seat(3, [{ cards: ['TS', '9H'], state: 'stood', result: 'lose' }], { active: null })], true);

describe('a round at the table', () => {
  it('begins with a shuffle while bets are taken, and then waits for them', () => {
    const beats = play(follow(START, round(), LIVE));
    expect(beats.map((b) => [b.pose, b.say])).toEqual([['shuffling', 'Place your bets'], ['idle', 'Place your bets']]);
  });
  it('closes the bets with a gesture, but not for one player who deals when they like', () => {
    expect(play(follow(opened(), round({ state: 'LOCKED' }), LIVE))[0]).toMatchObject({ pose: 'no-more-bets', say: 'No more bets', table: null });
    expect(play(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), LIVE))[0]!.pose).toBe('no-more-bets');
    expect(play(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), { ...LIVE, solo: true }))[0]!.pose).toBe('dealing');
  });
  it('is dealt one card at a time: every seat, the dealer, every seat again, and the hole card, which stays face down', () => {
    const beats = play(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), LIVE));
    expect(flights(beats)).toEqual(['1.0.0', '3.0.0', 'dealer.0.0', '1.0.1', '3.0.1', 'dealer.0.1']);
    for (const b of beats.filter((x) => x.flying)) {
      const { seat: at, hand, index } = b.flying!;
      expect((at === 'dealer' ? b.table!.dealer : b.table!.seats.find((s) => s.seat === at)!.hands[hand]!).cards[index], 'a card in the air is face down').toBeNull();
    }
    expect(beats.at(-1)).toMatchObject({ pose: 'waiting', say: 'Dealer shows 10', table: { dealer: { cards: ['TD', null], total: 10 } } });
    expect(beats.at(-1)!.table).toEqual(tableOf(DEALT));
  });
  it('turns the hole card, draws, and only then says who has won', () => {
    const before = skip(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), LIVE), LIVE);
    const beats = play(follow(before, round({ state: 'RESOLVED', hand: FINAL }), LIVE));
    expect(flights(beats)).toEqual(['1.0.2', 'dealer.0.2']);
    const flip = beats.findIndex((b) => b.table!.dealer.cards[1] === '6C');
    expect(beats[flip]).toMatchObject({ pose: 'playing', say: 'Dealer has 16' });
    expect(beats.slice(0, flip).every((b) => b.table!.dealer.cards[1] === null)).toBe(true);
    const pay = beats.findIndex((b) => b.paying);
    expect(beats[pay]).toMatchObject({ pose: 'paying', say: 'Dealer has 21' });
    for (const b of beats.slice(0, pay)) expect(b.table!.seats.flatMap((s) => s.hands.map((x) => x.result))).toEqual([null, null]);
    expect(beats.at(-1)).toMatchObject({ say: 'Dealer has 21. Dealer wins' });
    expect(beats.at(-1)!.paying).toBeUndefined();
    expect(beats.at(-1)!.table).toEqual(tableOf(FINAL));
  });
  it('shows a hand that is over with the deal as a deal and a turned card', () => {
    const done = { ...view(0, ['AS', 'KD'], [seat(0, [{ cards: ['TS', '9H'], result: 'lose' }], { active: null })], true) };
    done.dealer.blackjack = true;
    const beats = play(follow(opened(), round({ state: 'RESOLVED', hand: done }), LIVE));
    expect(flights(beats)).toEqual(['0.0.0', 'dealer.0.0', '0.0.1', 'dealer.0.1']);
    expect(beats.at(-1)!.say).toBe('Dealer has blackjack. Dealer wins');
  });
  it('lays a split apart, also of two equal cards, and puts a second card on each', () => {
    const before = skip(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), LIVE), LIVE);
    const split = view(1, ['TD'], [seat(1, [{ cards: ['8S', '8S'] }, { cards: ['8H', '3C'] }], { turn: 1 }), DEALT.seats[1]!]);
    const beats = play(follow(before, round({ state: 'PLAYING', hand: split }), LIVE));
    expect(beats[0]!.table!.seats[0]!.hands.map((x) => x.cards)).toEqual([['8S'], ['8H']]);
    expect(flights(beats)).toEqual(['1.0.1', '1.1.1']);
  });
  it('shows the second stake of a double with the card that it buys', () => {
    const before = skip(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), LIVE), LIVE);
    const doubled = view(1, ['TD'], [seat(1, [{ cards: ['8S', '8H', '2C'], doubled: true, state: 'stood' }], { active: null }), DEALT.seats[1]!]);
    expect(play(follow(before, round({ state: 'PLAYING', hand: doubled }), LIVE))[0]).toMatchObject({ flying: { seat: 1, hand: 0, index: 2 }, table: { seats: [{ hands: [{ doubled: true, cards: ['8S', '8H', null], total: 16 }] }, {}] } });
  });
});

describe('the words of the dealer', () => {
  const say = (o: Partial<Round>, own: number[] = []) => rest(round(o), own).say;
  const results = (...r: ('win' | 'lose' | 'push' | 'blackjack' | 'bust')[]) => ({ state: 'SETTLED' as const, hand: view(9, ['TD', '7C'], r.map((result, i) => seat(i, [{ cards: ['TS', '9H'], result }], { active: null })), true) });
  it('name the winners', () => {
    expect(say(results('lose', 'win'))).toBe('Dealer has 17. Seat 2 wins');
    expect(say(results('blackjack', 'win', 'lose', 'win'))).toBe('Dealer has 17. Seats 1, 2 and 4 win');
    expect(say(results('win', 'win'), [1])).toBe('Dealer has 17. You and seat 1 win');
    expect(say(results('win', 'lose'), [0])).toBe('Dealer has 17. You win');
    expect(say(results('push', 'lose'))).toBe('Dealer has 17. Seat 1 pushes');
    expect(say(results('push', 'push'), [0])).toBe('Dealer has 17. You and seat 2 push');
  });
  it('are about what everybody sees', () => {
    expect(rest(null, [])).toMatchObject({ pose: 'idle', say: 'Welcome to the table' });
    expect(say({ state: 'VOIDED' })).toBe('No hand this round');
    expect(say({ state: 'LOCKED' })).toBe('No more bets');
    expect(say({ state: 'PLAYING', hand: view(0, ['AD'], DEALT.seats) })).toBe('Dealer shows an ace');
    expect(say({ state: 'PLAYING', hand: { ...view(0, ['AD'], DEALT.seats), phase: 'insurance' } })).toBe('Insurance?');
    expect(say({ state: 'SETTLED', hand: view(1, ['TD', '6C', 'KC'], DEALT.seats, true) })).toMatch(/^Dealer busts with 26/);
  });
});

describe('the queue', () => {
  it('never takes longer than its limit, however much has happened, and drops the shuffle', () => {
    const many = (v: number, done: boolean) => view(v, done ? ['2D', '2C', '2H', '2S', '3D', '3C', '4C'] : ['2D'], [0, 1, 2, 3, 4].map((n) => seat(n, [{ cards: done ? ['2S', '3H', '2C', '4D', '5S'] : ['2S', '3H'] }])), done);
    let show = follow(follow(START, round(), LIVE), round({ state: 'PLAYING', hand: many(0, false) }), LIVE);
    expect(show.now.pose).toBe('no-more-bets');
    show = follow(show, round({ state: 'RESOLVED', hand: many(20, true) }), LIVE);
    expect(show.queue.reduce((n, b) => n + b.ms, 0)).toBeLessThanOrEqual(LIMIT_MS);
    const urgent = follow(show, round({ state: 'RESOLVED', hand: many(20, true) }), { ...LIVE, limit: 500 });
    expect(urgent.queue).toHaveLength(show.queue.length);
    expect(urgent.queue.reduce((n, b) => n + b.ms, 0)).toBeLessThanOrEqual(500);
    expect(play(urgent).at(-1)!.table).toEqual(tableOf(many(20, true)));
  });
  it('is not slowed down or repeated by the same report twice', () => {
    const r = round({ state: 'PLAYING', hand: DEALT });
    const once = follow(opened(), r, LIVE);
    const twice = follow(once, { ...r }, LIVE);
    expect(twice.now).toBe(once.now);
    expect(twice.queue).toEqual(once.queue);
    expect(once.queue.find((b) => b.flying)!.ms).toBe(CARD_MS);
  });
  it('gives way to a new round at once: nothing of the old one stays on the table', () => {
    const show = follow(follow(opened(), round({ state: 'PLAYING', hand: DEALT }), LIVE), round({ roundId: 'r2', sequence: 2 }), LIVE);
    expect(play(show).map((b) => [b.pose, b.table])).toEqual([['shuffling', null], ['idle', null]]);
  });
  it('shows the table as it is to somebody who comes in the middle, or wants no motion', () => {
    for (const show of [follow(START, round({ state: 'PLAYING', hand: DEALT }), LIVE), follow(opened(), round({ state: 'PLAYING', hand: DEALT }), { ...LIVE, instant: true })]) {
      expect(show.queue).toEqual([]);
      expect(show.now).toEqual(rest(round({ state: 'PLAYING', hand: DEALT }), []));
    }
    expect(follow(START, round(), { ...LIVE, instant: true })).toMatchObject({ queue: [], now: { pose: 'idle' } });
  });
});

describe('nothing is shown that the server has not told', () => {
  it('in any beat, faces are a part of the last view, and those of the dealer come in their order', () => {
    const views = [DEALT, view(1, ['TD'], [seat(1, [{ cards: ['8S', '2S'] }, { cards: ['8H', '3C'] }], { turn: 1 }), DEALT.seats[1]!]), view(2, ['TD'], [seat(1, [{ cards: ['8S', '2S', 'KS'] }, { cards: ['8H', '3C'] }], { turn: 2 }), DEALT.seats[1]!])];
    let show = opened();
    for (const v of views) {
      show = follow(show, round({ state: 'PLAYING', hand: v }), LIVE);
      const known = faces(tableOf(v));
      for (const b of [show.now, ...show.queue]) {
        expect(faces(b.table).every((c) => known.includes(c))).toBe(true);
        expect(JSON.stringify(b)).not.toMatch(/6C|5H/);
      }
      show = next(show); // the next view comes long before the end
    }
    expect(play(show).at(-1)!.table).toEqual(tableOf(views.at(-1)!));
  });
  it('counts cards as the game does', () => {
    for (let i = 0; i < 52; i++) for (let j = 0; j < 52; j++) for (const k of [0, 9, 22]) { const c = [cardOf(i), cardOf(j), cardOf(k)]; expect(sumOf(c)).toEqual(totalOf(c)); }
  });
});
