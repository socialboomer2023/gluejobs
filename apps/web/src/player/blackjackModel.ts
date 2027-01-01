import type { HandResult, HandView } from '@gp/contracts';

export type RoundState = 'OPEN' | 'LOCKED' | 'DEALING' | 'PLAYING' | 'DEALER' | 'RESOLVED' | 'SETTLING' | 'SETTLED' | 'VOIDED';
const ORDER: Record<RoundState, number> = { OPEN: 0, LOCKED: 1, DEALING: 2, PLAYING: 3, DEALER: 4, RESOLVED: 5, SETTLING: 6, SETTLED: 7, VOIDED: 7 };

export interface Round {
  roundId: string;
  sequence: number;
  state: RoundState;
  closesAt: string;
  /** How many there are at the table. Null: only known by an event so far. */
  seats: number | null;
  taken: number[];
  hand: HandView | null;
  /** SHA-256 of the seed of the server, in a round for one player. */
  commitment: string | null;
  /** That of the player, once the round is played. */
  clientSeed: string | null;
  serverSeed: string | null;
}
/** What the server answers, as far as this page uses it. */
export interface RoundAnswer { roundId: string; sequence: number; state: RoundState; closesAt: string; serverTime: string; commitment: string | null; clientSeed: string | null; serverSeed: string | null; play: { seats: number; taken: number[]; hand: HandView | null } }
export interface OwnSeat {
  seat: number;
  currency: string;
  stakes: { betId: string; betType: string; amount: string; state: string; payout: string | null }[];
  legal: { action: string; hand: number; stake: string | null }[];
}

export const roundOf = (v: RoundAnswer): Round => ({ roundId: v.roundId, sequence: v.sequence, state: v.state, closesAt: v.closesAt, seats: v.play.seats, taken: v.play.taken, hand: v.play.hand, commitment: v.commitment, clientSeed: v.clientSeed, serverSeed: v.serverSeed });

/** Of two reports about a round the later one: a round never goes back, and neither do its cards. */
export function newer(old: Round | null, fresh: Round): Round {
  if (!old || old.sequence < fresh.sequence) return fresh;
  if (old.roundId !== fresh.roundId) return old;
  const state = ORDER[fresh.state] >= ORDER[old.state] ? fresh.state : old.state;
  const hand = !old.hand || (fresh.hand && fresh.hand.version >= old.hand.version) ? fresh.hand : old.hand;
  return { ...fresh, state, hand, seats: fresh.seats ?? old.seats, taken: [...new Set([...old.taken, ...fresh.taken])].sort((a, b) => a - b), clientSeed: fresh.clientSeed ?? old.clientSeed, serverSeed: fresh.serverSeed ?? old.serverSeed };
}

/** The round after an event of the live connection. Events can come late, twice, or after a newer answer. */
export function applyEvent(round: Round | null, event: string, p: any): Round | null {
  // One that names its table is an own round for one player: this page has opened it itself and knows more, or it is at another table.
  if (event === 'round.opened' && p.tableId !== undefined) return round;
  if (event === 'round.opened') return newer(round, { roundId: p.roundId, sequence: p.sequence, state: 'OPEN', closesAt: p.closesAt, seats: round?.seats ?? null, taken: [], hand: null, commitment: null, clientSeed: null, serverSeed: null });
  if (!round || round.roundId !== p.roundId) return round;
  const to = ({ 'round.locked': 'LOCKED', 'hand.dealt': 'PLAYING', 'hand.action': 'PLAYING', 'round.resolved': 'RESOLVED', 'round.settled': 'SETTLED', 'round.voided': 'VOIDED' } as Record<string, RoundState>)[event];
  return to ? newer(round, { ...round, state: to, hand: p.hand ?? round.hand }) : round;
}

const RANKS: Record<string, string> = { A: 'ace', T: 'ten', J: 'jack', Q: 'queen', K: 'king' };
const SUITS: Record<string, { name: string; sign: string }> = { S: { name: 'spades', sign: '♠' }, H: { name: 'hearts', sign: '♥' }, D: { name: 'diamonds', sign: '♦' }, C: { name: 'clubs', sign: '♣' } };
/** `TH`: 10 ♥, ten of hearts. */
export function cardText(card: string): { rank: string; sign: string; name: string; red: boolean } {
  const [r, s] = [card[0]!, SUITS[card[1]!]!];
  return { rank: r === 'T' ? '10' : r, sign: s.sign, name: `${RANKS[r] ?? r} of ${s.name}`, red: s.name === 'hearts' || s.name === 'diamonds' };
}
export const totalText = (h: { total: number; soft: boolean }): string => (h.soft && h.total < 21 ? `soft ${h.total}` : String(h.total));

export const ACTIONS: Record<string, string> = { hit: 'Hit', stand: 'Stand', double: 'Double', split: 'Split', surrender: 'Surrender', insurance: 'Insurance', no_insurance: 'No insurance' };
export const RESULTS: Record<HandResult, string> = { win: 'Wins', lose: 'Loses', push: 'Push', blackjack: 'Blackjack', bust: 'Bust', surrender: 'Surrendered', charlie: 'Five cards win' };
export const BET_TYPES: Record<string, string> = { main: 'Blackjack', double: 'Double', split: 'Split', insurance: 'Insurance' };

/** What a player has staked on all seats, and what came back once that is known. */
export function sums(seats: readonly OwnSeat[]): { staked: bigint; paid: bigint | null } {
  const played = seats.flatMap((s) => s.stakes).filter((b) => b.state !== 'VOIDED');
  return { staked: played.reduce((a, b) => a + BigInt(b.amount), 0n), paid: played.length > 0 && played.every((b) => b.payout !== null) ? played.reduce((a, b) => a + BigInt(b.payout!), 0n) : null };
}

/** The own seat that has to be decided for next. */
export const deciding = (seats: readonly OwnSeat[]): OwnSeat | undefined => seats.find((s) => s.legal.length > 0);
/** Whole seconds until an instant of the server, by its clock. `now` is up to a quarter of a second old. */
export const secondsUntil = (instant: string | null | undefined, now: number, clock: number): number => (instant ? Math.max(0, Math.ceil((Date.parse(instant) - now - clock - 250) / 1000)) : 0);
