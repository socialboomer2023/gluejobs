import type { Chips } from './roulette';

export type RoundState = 'OPEN' | 'LOCKED' | 'DRAWING' | 'RESOLVED' | 'SETTLING' | 'SETTLED' | 'VOIDED';
const ORDER: Record<RoundState, number> = { OPEN: 0, LOCKED: 1, DRAWING: 2, RESOLVED: 3, SETTLING: 4, SETTLED: 5, VOIDED: 5 };
export type Side = 'player' | 'banker';
export type Winner = Side | 'tie';
export interface Burn { card: string; count: number }
/** What a round has come to. */
export interface Deal {
  player: { cards: string[]; total: number };
  banker: { cards: string[]; total: number };
  winner: Winner;
  natural: boolean;
  playerPair: boolean;
  bankerPair: boolean;
  shoe: { start: number; end: number; last: boolean };
}
/** As the server tells it: a deal, in a round for one player with the burn card, or only that of a new shoe. */
export type Results = Deal | (Deal & { burn: Burn }) | { burn: Burn; shoe: Deal['shoe'] };
export const dealOf = (r: Results | null | undefined): Deal | null => (r && 'winner' in r ? r : null);
export const burnOf = (r: Results | null | undefined): Burn | null => (r && 'burn' in r ? r.burn : null);

/** The shoe of a live table. `preparing`: it is being shuffled, in a round on which nobody can bet. */
export interface Shoe { roundId: string; start: number; commitment: string | null; preparing: boolean; finished?: boolean }
export interface Round {
  roundId: string;
  sequence: number;
  state: RoundState;
  closesAt: string;
  /** The version of the rules that it is played and paid by, see `versionOf`. Null: not told. */
  config: string | null;
  deal: Deal | null;
  burn: Burn | null;
  /** Null in a round for one player, which has a shoe of its own. */
  shoe: Shoe | null;
  /** SHA-256 of the seed of the server, in a round for one player. */
  commitment: string | null;
  /** That of the player, once the round is played. */
  clientSeed: string | null;
  serverSeed: string | null;
}
export const versionOf = (v: { configKey?: string; configVersion?: number }): string | null => (v.configKey === undefined || v.configVersion === undefined ? null : `${v.configKey}@${v.configVersion}`);
/** What the server answers, as far as this page uses it. */
export interface RoundAnswer { configKey: string; configVersion: number; roundId: string; sequence: number; state: RoundState; closesAt: string; serverTime: string; commitment: string | null; clientSeed: string | null; serverSeed: string | null; results: Results | null; shoe?: Shoe }
export const roundOf = (v: RoundAnswer): Round => ({ roundId: v.roundId, sequence: v.sequence, state: v.state, closesAt: v.closesAt, config: versionOf(v), deal: dealOf(v.results), burn: burnOf(v.results), shoe: v.shoe ?? null, commitment: v.commitment, clientSeed: v.clientSeed, serverSeed: v.serverSeed });

/** Of two reports about a round the later one: a round never goes back. */
export function newer(old: Round | null, fresh: Round): Round {
  if (!old || old.sequence < fresh.sequence) return fresh;
  if (old.roundId !== fresh.roundId) return old;
  return { ...fresh, state: ORDER[fresh.state] >= ORDER[old.state] ? fresh.state : old.state, config: fresh.config ?? old.config, deal: fresh.deal ?? old.deal, burn: fresh.burn ?? old.burn, clientSeed: fresh.clientSeed ?? old.clientSeed, serverSeed: fresh.serverSeed ?? old.serverSeed };
}

/** The round after an event of the live connection. Events can come late, twice, or after a newer answer. */
export function applyEvent(round: Round | null, event: string, p: any): Round | null {
  // One that names its table is a round for one player: this page has opened it itself and knows more, or it is at another table.
  if (event === 'round.opened' && p.tableId !== undefined) return round;
  if (event === 'round.opened') return newer(round, { roundId: p.roundId, sequence: p.sequence, state: 'OPEN', closesAt: p.closesAt, config: versionOf(p), deal: null, burn: null, shoe: p.shoe ?? null, commitment: null, clientSeed: null, serverSeed: null });
  const to = ({ 'round.locked': 'LOCKED', 'round.resolved': 'RESOLVED', 'round.settled': 'SETTLED', 'round.voided': 'VOIDED' } as Record<string, RoundState>)[event];
  if (!to || !round || round.roundId !== p.roundId) return round;
  return newer(round, { ...round, state: to, deal: dealOf(p.results), burn: burnOf(p.results) });
}

// ---- what can be bet on ----

export const BET_LABELS: Record<string, string> = { player: 'Player', banker: 'Banker', tie: 'Tie', player_pair: 'Player pair', banker_pair: 'Banker pair', either_pair: 'Either pair', player_dragon: 'Player dragon bonus', banker_dragon: 'Banker dragon bonus' };
/** As they lie on the table. */
const LAYOUT = ['player_pair', 'tie', 'banker_pair', 'player', 'banker', 'player_dragon', 'either_pair', 'banker_dragon'];
/** The rules of the table, as the server tells them. */
export interface Rules {
  banker: { rule: 'commission'; commissionBps: number } | { rule: 'no-commission' };
  rounding: 'refuse' | 'down';
  tiePays: number;
  pairPays: number;
  eitherPairPays: number | null;
  dragonBonus: { natural: number; by: number[] } | null;
}
export interface TableRules { configKey: string; configVersion: number; rules: Rules; limits: Record<string, Record<string, { min: string; max: string }>>; rtp: { betType: string; returned: string; staked: string }[] }
export const offered = (t: TableRules, currency: string): string[] => LAYOUT.filter((b) => t.limits[currency]?.[b] !== undefined);

/** The odds of a bet, for a label. */
export function pays(betType: string, r: Rules): string {
  switch (betType) {
    case 'banker':
      if (r.banker.rule === 'no-commission') return '1 to 1, 1 to 2 with six';
      return r.banker.commissionBps === 0 ? '1 to 1' : `1 to 1, less ${r.banker.commissionBps / 100} %`;
    case 'tie': return `${r.tiePays} to 1`;
    case 'player_pair': case 'banker_pair': return `${r.pairPays} to 1`;
    case 'either_pair': return `${r.eitherPairPays} to 1`;
    case 'player_dragon': case 'banker_dragon': return `up to ${Math.max(r.dragonBonus?.natural ?? 0, ...(r.dragonBonus?.by ?? []))} to 1`;
    default: return '1 to 1';
  }
}
/** The theoretical return to players, or null. */
export function returnText(t: TableRules, betType: string): string | null {
  const e = t.rtp.find((x) => x.betType === betType);
  return e ? `${(Number(e.returned) / Number(e.staked) * 100).toFixed(2)} %` : null;
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
/** The value of the smallest chip: one of the currency, or the least above it on which no commission has to be rounded. */
export function chipUnit(exponent: number, r: Rules): bigint {
  const one = 10n ** BigInt(exponent);
  const step = r.rounding === 'down' ? 1n : r.banker.rule === 'no-commission' ? 2n : 10_000n / gcd(10_000n, BigInt(r.banker.commissionBps));
  return (one * step) / gcd(one, step);
}
/** One bet for each place, however many chips lie there. */
export const betsOf = (chips: Chips): { type: string; amount: bigint }[] => [...new Set(chips.map((c) => c.spot))].map((type) => ({ type, amount: chips.filter((c) => c.spot === type).reduce((a, c) => a + c.amount, 0n) }));

// ---- words ----

const score = (d: Deal): string => `${Math.max(d.player.total, d.banker.total)} to ${Math.min(d.player.total, d.banker.total)}`;
export const outcomeText = (d: Deal): string => (d.winner === 'tie' ? `Tie, ${score(d)}` : `${BET_LABELS[d.winner]} wins${d.natural ? ' with a natural' : ''}, ${score(d)}`);
/** For a list. */
export const resultText = (d: Pick<Deal, 'winner' | 'player' | 'banker'>): string => `${BET_LABELS[d.winner]} ${score(d as Deal)}`;
