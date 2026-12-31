import type { HandResult, HandState, HandView } from '@gp/contracts';
import { totalText, type Round } from './blackjackModel';

/**
 * What is seen at the table, one beat after the other: the difference between two public views of the server as a dealer would play it.
 * It only ever lags behind what the server has told and never runs ahead, and nothing waits for it: decisions go by the round itself.
 */
export type Pose = 'idle' | 'shuffling' | 'no-more-bets' | 'dealing' | 'waiting' | 'playing' | 'paying';
/** Null: face down. Nothing here knows what it is. */
export type ShownCard = string | null;
/** Counted from the cards that lie face up, and 0 without any. */
export interface ShownHand { cards: ShownCard[]; total: number; soft: boolean; state: HandState; doubled: boolean; result: HandResult | null }
export interface ShownTable { dealer: { cards: ShownCard[]; total: number; soft: boolean; blackjack: boolean }; seats: { seat: number; insured: boolean | null; hands: ShownHand[] }[] }
export interface Flight { seat: number | 'dealer'; hand: number; index: number }
export interface Beat {
  pose: Pose;
  say: string;
  /** How long it is seen, if something comes after it. */
  ms: number;
  table: ShownTable | null;
  /** The card that comes from the shoe now. */
  flying?: Flight;
  /** Chips go to the winners and to the dealer now. */
  paying?: true;
}
export interface Show { round: Round | null; now: Beat; queue: Beat[] }
export interface Options {
  /** No motion: always the table as it is. */
  instant: boolean;
  /** One player who deals when they like: nobody has to be told that bets are closed. */
  solo: boolean;
  own: readonly number[];
  /** Within how many milliseconds the show has caught up. */
  limit?: number;
}

export const CARD_MS = 320;
export const LIMIT_MS = 4_000;
/** While this player has a decision to make. */
export const URGENT_MS = 2_000;
const SHUFFLE_MS = 2_600;
const GESTURE_MS = 700;
const SPLIT_MS = 350;
const FLIP_MS = 600;
const DRAW_MS = 480;
const PAY_MS = 1_200;

export function sumOf(cards: readonly ShownCard[]): { total: number; soft: boolean } {
  const values = cards.flatMap((c) => (c === null ? [] : [c[0] === 'A' ? 1 : /[TJQK]/.test(c[0]!) ? 10 : Number(c[0])]));
  const total = values.reduce((a, b) => a + b, 0);
  return values.includes(1) && total <= 11 ? { total: total + 10, soft: true } : { total, soft: false };
}

/** Everything that a view shows, at once. */
export const tableOf = (v: HandView): ShownTable => ({
  dealer: { cards: [...v.dealer.cards, ...Array<null>(v.dealer.hidden).fill(null)], total: v.dealer.total, soft: v.dealer.soft, blackjack: v.dealer.blackjack },
  seats: v.seats.map((s) => ({ seat: s.seat, insured: s.insured, hands: s.hands.map((h) => ({ cards: [...h.cards], total: h.total, soft: h.soft, state: h.state, doubled: h.doubled, result: h.result })) })),
});

// ---- words ----

const dealerShows = (t: { total: number; soft: boolean }): string => (t.total === 0 ? 'Dealing' : `Dealer shows ${t.soft ? 'an ace' : t.total}`);
const dealerHas = (d: ShownTable['dealer']): string => (d.blackjack ? 'Dealer has blackjack' : d.total > 21 ? `Dealer busts with ${d.total}` : `Dealer has ${totalText(d)}`);
const list = (names: readonly string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
function outcomeOf(t: ShownTable, own: readonly number[]): string {
  const sentence = (results: readonly (HandResult | null)[], one: string, many: string): string | null => {
    const seats = t.seats.filter((s) => s.hands.some((h) => results.includes(h.result))).map((s) => s.seat);
    if (seats.length === 0) return null;
    const others = seats.filter((s) => !own.includes(s)).map((s) => s + 1);
    if (others.length < seats.length) return `${list(['You', ...others.map((n) => `seat ${n}`)])} ${many}`;
    return others.length === 1 ? `Seat ${others[0]} ${one}` : `Seats ${list(others.map(String))} ${many}`;
  };
  return sentence(['win', 'blackjack', 'charlie'], 'wins', 'win') ?? sentence(['push'], 'pushes', 'push') ?? 'Dealer wins';
}

// ---- beats ----

/** The table as the round has it, with nothing left to move. */
export function rest(round: Round | null, own: readonly number[]): Beat {
  const beat = (pose: Pose, say: string, table: ShownTable | null = null): Beat => ({ pose, say, ms: 0, table });
  if (!round) return beat('idle', 'Welcome to the table');
  if (round.hand) {
    const table = tableOf(round.hand);
    if (round.hand.phase === 'done') return beat('paying', `${dealerHas(table.dealer)}. ${outcomeOf(table, own)}`, table);
    return beat('waiting', round.hand.phase === 'insurance' ? 'Insurance?' : dealerShows(table.dealer), table);
  }
  if (round.state === 'OPEN') return beat('idle', 'Place your bets');
  return round.state === 'VOIDED' ? beat('idle', 'No hand this round') : beat('no-more-bets', 'No more bets');
}

/** From one view to a later one. Without an earlier one the hand is dealt from the beginning. */
function beatsTo(before: HandView | null, to: HandView): Beat[] {
  const beats: Beat[] = [];
  const goal = tableOf(to);
  const t: ShownTable = before ? tableOf(before) : { dealer: { cards: [], total: 0, soft: false, blackjack: false }, seats: goal.seats.map((s) => ({ ...s, hands: s.hands.map(() => blank([])) })) };
  const emit = (b: Omit<Beat, 'table'>) => { beats.push({ ...b, table: structuredClone(t) }); };
  /** In the air a card is face down. It is turned with the beat that comes next, so that the next one flies meanwhile. */
  const fly = (at: Flight, pose: Pose, ms: number, card: ShownCard) => {
    const h = at.seat === 'dealer' ? t.dealer : t.seats.find((s) => s.seat === at.seat)!.hands[at.hand]!;
    h.cards[at.index] = null;
    emit({ pose, ms, flying: at, say: pose === 'playing' ? dealerHas(t.dealer) : dealerShows(t.dealer) });
    h.cards[at.index] = card;
    Object.assign(h, sumOf(h.cards));
  };

  if (!before) {
    for (const row of [0, 1]) {
      for (const s of goal.seats) s.hands.forEach((h, hand) => { if (h.cards[row] !== undefined) fly({ seat: s.seat, hand, index: row }, 'dealing', CARD_MS, h.cards[row]!); });
      if (row < goal.dealer.cards.length) fly({ seat: 'dealer', hand: 0, index: row }, 'dealing', CARD_MS, row === 0 ? goal.dealer.cards[0]! : null);
    }
  }
  const dealt = beats.length;
  goal.seats.forEach((s, n) => {
    const now = t.seats[n]!;
    now.insured = s.insured;
    const split = before?.seats[n]?.active ?? null;
    if (split !== null && s.hands.length === now.hands.length + 1) {
      now.hands.splice(split, 1, ...now.hands[split]!.cards.map((c) => blank([c])));
      emit({ pose: 'dealing', ms: SPLIT_MS, say: dealerShows(t.dealer) });
    }
    // Several decisions at once, after the connection was away: which card came when is not known, so they just lie there.
    if (now.hands.length !== s.hands.length || now.hands.some((h, i) => h.cards.some((c, k) => c !== s.hands[i]!.cards[k]))) now.hands = s.hands.map((h) => ({ ...h, cards: [...h.cards], result: null }));
    s.hands.forEach((h, hand) => {
      const mine = now.hands[hand]!;
      mine.doubled = h.doubled;
      while (mine.cards.length < h.cards.length) fly({ seat: s.seat, hand, index: mine.cards.length }, 'dealing', CARD_MS, h.cards[mine.cards.length]!);
      mine.state = h.state;
    });
  });
  if (to.phase !== 'done' || before?.phase === 'done') return beats;

  // The last card of a player is seen before the dealer turns one.
  if (beats.length > dealt || !before) emit({ pose: 'waiting', ms: CARD_MS, say: dealerShows(t.dealer) });
  const { dealer } = goal;
  if (t.dealer.cards[1] === null && dealer.cards.length > 1) {
    t.dealer.cards[1] = dealer.cards[1]!;
    Object.assign(t.dealer, sumOf(t.dealer.cards), { blackjack: dealer.blackjack });
    emit({ pose: 'playing', ms: FLIP_MS, say: dealerHas(t.dealer) });
  }
  while (t.dealer.cards.length < dealer.cards.length) fly({ seat: 'dealer', hand: 0, index: t.dealer.cards.length }, 'playing', DRAW_MS, dealer.cards[t.dealer.cards.length]!);
  Object.assign(t, structuredClone(goal));
  emit({ pose: 'paying', ms: PAY_MS, say: dealerHas(t.dealer), paying: true });
  return beats;
}
const blank = (cards: ShownCard[]): ShownHand => ({ cards, ...sumOf(cards), state: 'playing', doubled: false, result: null });

// ---- the queue ----

export const START: Show = { round: null, now: rest(null, []), queue: [] };
export const next = (s: Show): Show => (s.queue.length === 0 ? s : { ...s, now: s.queue[0]!, queue: s.queue.slice(1) });
/** Straight to the end. */
export const skip = (s: Show, o: Pick<Options, 'own'> = { own: [] }): Show => ({ round: s.round, now: rest(s.round, o.own), queue: [] });

function within(limit: number, queue: Beat[]): Beat[] {
  const sum = queue.reduce((n, b) => n + b.ms, 0);
  return sum <= limit ? queue : queue.map((b) => ({ ...b, ms: Math.floor((b.ms * limit) / sum) }));
}

/** Takes a report about the round in: what it adds is put behind what has not been seen yet, and all of it is hurried when it gets long. */
export function follow(show: Show, round: Round | null, o: Options): Show {
  if (!round) return show;
  const known = show.round?.roundId === round.roundId ? show.round : null;
  const end = rest(round, o.own);
  // Whoever comes in the middle sees the table as it is.
  if (o.instant || (!show.round && round.state !== 'OPEN')) return { round, now: end, queue: [] };
  const fresh: Beat[] = [];
  if (!known && round.state === 'OPEN') fresh.push({ pose: 'shuffling', say: 'Place your bets', ms: SHUFFLE_MS, table: null });
  if (!o.solo && round.state !== 'OPEN' && round.state !== 'VOIDED' && (known?.state ?? 'OPEN') === 'OPEN') fresh.push({ pose: 'no-more-bets', say: 'No more bets', ms: GESTURE_MS, table: null });
  if (round.hand && round.hand.version > (known?.hand?.version ?? -1)) fresh.push(...beatsTo(known?.hand ?? null, round.hand));
  // The end of the queue is always the table as it is, by the latest report.
  const waiting = known ? show.queue.slice(0, -1) : [];
  if (fresh.length + waiting.length === 0) return known && show.queue.length > 0 ? { round, now: show.now, queue: [end] } : { round, now: end, queue: [] };
  const running: Show = { round, now: show.now, queue: within(o.limit ?? LIMIT_MS, [...waiting, ...fresh, end]) };
  const idle = !known || show.queue.length === 0 || (fresh.length > 0 && show.now.pose === 'shuffling');
  return idle ? next(running) : running;
}
