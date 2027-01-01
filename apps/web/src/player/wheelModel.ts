import { versionOf } from './baccaratModel';

/**
 * The name under which the demo is shown. It is the WORKING TITLE of the owner and the name of a product of somebody else: whoever opens this to
 * the public has to choose a name of their own, or have a licence. Nothing else here is taken from that product. See the runbook.
 */
export const WHEEL_TITLE = 'Crazy Time (demo)';

export const NUMBER_KINDS = ['number_1', 'number_2', 'number_5', 'number_10'] as const;
export const BONUS_KINDS = ['coin_flip', 'target_hunt', 'pachinko', 'grand_wheel'] as const;
export const WHEEL_KINDS = [...NUMBER_KINDS, ...BONUS_KINDS] as const;
export type BonusKind = (typeof BONUS_KINDS)[number];
export type Kind = (typeof WHEEL_KINDS)[number];
export const isBonusKind = (k: string): k is BonusKind => (BONUS_KINDS as readonly string[]).includes(k);
export const KIND_LABELS: Record<Kind, string> = { number_1: '1', number_2: '2', number_5: '5', number_10: '10', coin_flip: 'Coin Flip', target_hunt: 'Target Hunt', pachinko: 'Pachinko', grand_wheel: 'Grand Wheel' };
/** On a segment there is room for little. */
export const KIND_SHORT: Record<Kind, string> = { number_1: '1', number_2: '2', number_5: '5', number_10: '10', coin_flip: 'COIN', target_hunt: 'HUNT', pachinko: 'PUCK', grand_wheel: 'GRAND' };

export type Place = number | 'double' | 'triple';
export const FACTOR: Record<'double' | 'triple', number> = { double: 2, triple: 3 };

export type RoundState = 'OPEN' | 'LOCKED' | 'DRAWING' | 'BONUS' | 'RESOLVED' | 'SETTLING' | 'SETTLED' | 'VOIDED';
const ORDER: Record<RoundState, number> = { OPEN: 0, LOCKED: 1, DRAWING: 2, BONUS: 3, RESOLVED: 4, SETTLING: 5, SETTLED: 6, VOIDED: 6 };
/** What the wheel has shown. */
export interface Spin { topSlot: { segment: Kind | null; multiplier: number } | null; wheel: { index: number; segment: Kind }; topSlotHit: boolean }
export type Bonus = { multiplier: number } & (
  | { type: 'coin_flip'; red: number; blue: number; side: 'red' | 'blue' }
  | { type: 'target_hunt'; grid: number[]; target: number }
  | { type: 'pachinko'; slots: Place[]; drops: number[]; factor: number }
  | { type: 'grand_wheel'; flapper: number; spins: number[]; factor: number });
export interface Result extends Spin { bonus: Bonus | null; /** What a bet on the segment pays to one, at the end. */ multiplier: number; /** The limit of the rules for a multiplier was reached. */ limited: boolean }

export interface Round {
  roundId: string;
  sequence: number;
  state: RoundState;
  closesAt: string;
  /** The version of the rules that it is played and paid by. Null: not told. */
  config: string | null;
  /** From the moment that the wheel was drawn, if a bonus follows; else with the result. */
  spin: Spin | null;
  result: Result | null;
}
export interface RoundAnswer { roundId: string; sequence: number; state: RoundState; closesAt: string; serverTime: string; configKey: string; configVersion: number; results: Result | null; bonus?: { results: Spin } }
const spinOf = ({ topSlot, wheel, topSlotHit }: Spin): Spin => ({ topSlot, wheel, topSlotHit });
export const wheelRoundOf = (v: RoundAnswer): Round => ({ roundId: v.roundId, sequence: v.sequence, state: v.state, closesAt: v.closesAt, config: versionOf(v), spin: v.results ? spinOf(v.results) : v.bonus?.results ?? null, result: v.results });

/** Of two reports about a round the later one: a round never goes back. */
export function newerRound(old: Round | null, fresh: Round): Round {
  if (!old || old.sequence < fresh.sequence) return fresh;
  if (old.roundId !== fresh.roundId) return old;
  return { ...fresh, state: ORDER[fresh.state] >= ORDER[old.state] ? fresh.state : old.state, config: fresh.config ?? old.config, spin: fresh.spin ?? old.spin, result: fresh.result ?? old.result };
}
/** The round after an event of the live connection. Events can come late, twice, or after a newer answer. */
export function applyWheelEvent(round: Round | null, event: string, p: any): Round | null {
  if (event === 'round.opened') return newerRound(round, { roundId: p.roundId, sequence: p.sequence, state: 'OPEN', closesAt: p.closesAt, config: versionOf(p), spin: null, result: null });
  const to = ({ 'round.locked': 'LOCKED', 'round.bonus': 'BONUS', 'round.resolved': 'RESOLVED', 'round.settled': 'SETTLED', 'round.voided': 'VOIDED' } as Record<string, RoundState>)[event];
  if (!to || !round || round.roundId !== p.roundId) return round;
  return newerRound(round, { ...round, state: to, spin: p.results ? spinOf(p.results) : null, result: to === 'RESOLVED' ? p.results : null });
}

// ---- the rules of the table, as the server tells them ----

export interface Show { spinMs: number; bonusMs: Record<BonusKind, number>; repeatMs: number }
export interface WheelRules {
  wheel: Kind[];
  topSlot: { segments: Record<Kind, number>; none: number; multipliers: { value: number; weight: number }[] } | null;
  coinFlip: { multipliers: { value: number; weight: number }[] };
  targetHunt: { multipliers: { value: number; count: number }[] };
  pachinko: { slots: Place[]; maxDrops: number };
  grandWheel: { segments: Place[]; maxSpins: number };
  maxMultiplier: number;
  show: Show;
}
interface Return { betType: string; returned: string; staked: string }
export interface WheelTableRules {
  configKey: string;
  configVersion: number;
  rules: WheelRules;
  limits: Record<string, Record<string, { min: string; max: string }>>;
  rtp: Return[];
  /** By currency: the most that one player gets from a round. */
  maxWin?: Record<string, string>;
  /** What that does to the return of the highest stake. */
  lowest?: (Return & { currency: string; stake: string })[];
}
export const offeredKinds = (t: WheelTableRules, currency: string): Kind[] => WHEEL_KINDS.filter((k) => t.limits[currency]?.[k] !== undefined);

const percent = (r: Return | undefined): string | null => (r ? `${(Number((BigInt(r.returned) * 1_000_000n) / BigInt(r.staked)) / 10_000).toFixed(2)} %` : null);
/** The theoretical return to players, and that of the highest stake where it is lower. */
export const returnOf = (t: WheelTableRules, kind: Kind): string | null => percent(t.rtp.find((r) => r.betType === kind));
export const lowestReturnOf = (t: WheelTableRules, kind: Kind, currency: string): string | null => percent(t.lowest?.find((r) => r.betType === kind && r.currency === currency));

const range = (values: number[], factor: number, most: number): string => `${Math.min(...values)} to ${Math.min(Math.max(...values) * factor, most)}`;
/** What a bet pays to one, without the top slot. */
export function paysText(kind: Kind, r: WheelRules): string {
  if (!isBonusKind(kind)) return `${Number(kind.slice(7))} to 1`;
  const numbers = (places: Place[]) => places.filter((p): p is number => typeof p === 'number');
  const factor = (places: Place[], tries: number) => Math.max(1, ...places.map((p) => (typeof p === 'number' ? 1 : FACTOR[p]))) ** (tries - 1);
  const values: Record<BonusKind, [number[], number]> = {
    coin_flip: [r.coinFlip.multipliers.map((m) => m.value), 1], target_hunt: [r.targetHunt.multipliers.map((m) => m.value), 1],
    pachinko: [numbers(r.pachinko.slots), factor(r.pachinko.slots, r.pachinko.maxDrops)], grand_wheel: [numbers(r.grandWheel.segments), factor(r.grandWheel.segments, r.grandWheel.maxSpins)],
  };
  return `${range(...values[kind], r.maxMultiplier)} to 1`;
}
export const segmentsOf = (r: WheelRules, kind: Kind): number => r.wheel.filter((k) => k === kind).length;
export const cellCount = (r: WheelRules): number => r.targetHunt.multipliers.reduce((a, m) => a + m.count, 0);

// ---- words ----

const times = (r: Spin): string => (r.topSlotHit && r.topSlot ? `, with ${r.topSlot.multiplier} times from the top slot` : '');
export const resultText = (r: Result): string => `${KIND_LABELS[r.wheel.segment]} pays ${r.multiplier} to 1${times(r)}`;
export const slotText = (s: Spin['topSlot']): string => (!s ? '' : s.segment === null ? 'Top slot: no match' : `Top slot: ${s.multiplier} times on ${KIND_LABELS[s.segment]}`);

/** What has come out, per kind, for the list under the wheel. */
export const countsOf = (results: readonly Result[]): Record<Kind, number> => Object.fromEntries(WHEEL_KINDS.map((k) => [k, results.filter((r) => r.wheel.segment === k).length])) as Record<Kind, number>;

// ---- geometry ----

/** By how much a wheel with the pointer above is turned when segment `index` lies under it. In degrees, clockwise. */
export const angleOf = (index: number, count: number): number => -((index + 0.5) * 360) / count;
/** A piece of a ring, in the middle of which 0 degrees are above. */
export function segmentPath(index: number, count: number, inner: number, outer: number): string {
  const at = (r: number, i: number) => { const a = (i / count) * 2 * Math.PI; return `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`; };
  return `M${at(inner, index)}L${at(outer, index)}A${outer} ${outer} 0 0 1 ${at(outer, index + 1)}L${at(inner, index + 1)}A${inner} ${inner} 0 0 0 ${at(inner, index)}Z`;
}
/**
 * A way for the puck from the top through `rows` rows of pegs into slot `target` of `slots`, as x in slots. Only a picture: where it lands was
 * decided before. Which way it takes follows from the round, so that everybody sees the same, and no chance is needed.
 */
export function puckPath(target: number, slots: number, rows: number, salt: number): number[] {
  const end = target + 0.5;
  let x = slots / 2;
  const way = [x];
  for (let i = 1; i < rows; i++) {
    const towards = (end - x) / (rows - i);
    const swing = (((salt * 31 + i * 17) % 7) / 7 - 0.43) * 1.6 * (1 - i / rows);
    x = Math.min(slots - 0.5, Math.max(0.5, x + towards + swing));
    way.push(x);
  }
  return [...way, end];
}
