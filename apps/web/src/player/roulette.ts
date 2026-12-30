/** The betting layout as the page draws it. Whether a bet is legal, and what it pays, only the server decides. */
export type Selection = { type: string; numbers?: number[]; index?: number };
/** A place where a chip can lie. */
export interface Spot {
  key: string;
  selection: Selection;
  label: string;
  /** `inside` spots lie at a point of the field of numbers: x from 0 to 3 across the columns, y from 0 to 12 down the rows, zero above. */
  at?: { x: number; y: number };
}

const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export const colorOf = (n: number): 'green' | 'red' | 'black' => (n === 0 ? 'green' : RED.has(n) ? 'red' : 'black');

const NAMES: Record<string, string> = { straight: 'Number', split: 'Split', street: 'Street', corner: 'Corner', six_line: 'Six line' };
/** As it is usually paid. The server's configuration counts. */
export const ODDS: Record<string, number> = { straight: 35, split: 17, street: 11, corner: 8, six_line: 5, column: 2, dozen: 2, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1 };

const inside = (type: string, numbers: number[], x: number, y: number): Spot => ({
  key: `${type}:${numbers.join('-')}`, selection: { type, numbers }, at: { x, y }, label: `${NAMES[type]} ${numbers.join(', ')}, pays ${ODDS[type]} to 1`,
});

/** Every place for a chip in the field of numbers: on a number, on the lines between numbers, and where lines cross. */
export const INSIDE_SPOTS: readonly Spot[] = (() => {
  const spots: Spot[] = [inside('straight', [0], 1.5, -0.5)];
  for (let r = 0; r < 12; r++) {
    const first = r * 3 + 1;
    for (let c = 0; c < 3; c++) {
      const n = first + c;
      spots.push(inside('straight', [n], c + 0.5, r + 0.5));
      if (c < 2) spots.push(inside('split', [n, n + 1], c + 1, r + 0.5));
      if (r < 11) spots.push(inside('split', [n, n + 3], c + 0.5, r + 1));
      if (c < 2 && r < 11) spots.push(inside('corner', [n, n + 1, n + 3, n + 4], c + 1, r + 1));
    }
    spots.push(inside('street', [first, first + 1, first + 2], 0, r + 0.5));
    if (r < 11) spots.push(inside('six_line', Array.from({ length: 6 }, (_, i) => first + i), 0, r + 1));
  }
  for (let c = 0; c < 3; c++) spots.push(inside('split', [0, c + 1], c + 0.5, 0));
  spots.push(inside('street', [0, 1, 2], 1, 0), inside('street', [0, 2, 3], 2, 0), inside('corner', [0, 1, 2, 3], 0, 0));
  return spots;
})();

const outside = (type: string, label: string, index?: number): Spot => ({ key: index === undefined ? type : `${type}:${index}`, selection: { type, ...(index === undefined ? {} : { index }) }, label: `${label}, pays ${ODDS[type]} to 1` });
export const COLUMN_SPOTS: readonly Spot[] = [1, 2, 3].map((i) => outside('column', `Column ${i}`, i));
export const DOZEN_SPOTS: readonly Spot[] = ['1st 12', '2nd 12', '3rd 12'].map((l, i) => outside('dozen', l, i + 1));
export const EVEN_SPOTS: readonly Spot[] = [outside('low', '1 to 18'), outside('even', 'Even'), outside('red', 'Red'), outside('black', 'Black'), outside('odd', 'Odd'), outside('high', '19 to 36')];
export const ALL_SPOTS: readonly Spot[] = [...INSIDE_SPOTS, ...COLUMN_SPOTS, ...DOZEN_SPOTS, ...EVEN_SPOTS];

/** Same key as that of the spot on which the bet lies. */
export const spotKey = (s: Selection): string => (s.numbers ? `${s.type}:${s.numbers.join('-')}` : s.index === undefined ? s.type : `${s.type}:${s.index}`);
const LABELS = new Map(ALL_SPOTS.map((s) => [s.key, s.label.replace(/, pays .*/, '')]));
export const selectionText = (s: Selection): string => LABELS.get(spotKey(s)) ?? s.type;

// ---- chips that have not been sent yet ----

/** In the order in which they were put down, so that the last one can be taken back. */
export type Chips = readonly { spot: string; amount: bigint }[];
export const stakeOn = (chips: Chips, spot: string): bigint => chips.filter((c) => c.spot === spot).reduce((a, c) => a + c.amount, 0n);
export const totalOf = (chips: Chips): bigint => chips.reduce((a, c) => a + c.amount, 0n);
/** One bet per spot, however many chips lie there. */
export function betsOf(chips: Chips): { spot: Spot; amount: bigint }[] {
  const keys = [...new Set(chips.map((c) => c.spot))];
  return keys.map((k) => ({ spot: ALL_SPOTS.find((s) => s.key === k)!, amount: stakeOn(chips, k) }));
}

// ---- the round ----

export type RoundState = 'OPEN' | 'LOCKED' | 'DRAWING' | 'RESOLVED' | 'SETTLING' | 'SETTLED' | 'VOIDED';
export interface Round { roundId: string; sequence: number; state: RoundState; closesAt: string; number: number | null }
const ORDER: Record<RoundState, number> = { OPEN: 0, LOCKED: 1, DRAWING: 2, RESOLVED: 3, SETTLING: 4, SETTLED: 5, VOIDED: 5 };

/** What the server says about a round on request. */
export const roundOf = (v: { roundId: string; sequence: number; state: RoundState; closesAt: string; results: { number?: number } | null }): Round => ({ roundId: v.roundId, sequence: v.sequence, state: v.state, closesAt: v.closesAt, number: v.results?.number ?? null });

/**
 * The round after an event. Events of different rounds can overtake each other, and one can arrive after the state has been loaded that
 * it led to: so a round never goes back, and only a later round replaces it.
 */
export function applyEvent(round: Round | null, event: string, p: { roundId: string; sequence?: number; closesAt?: string; results?: { number?: number } }): Round | null {
  if (event === 'round.opened') {
    if (round && (round.roundId === p.roundId || round.sequence >= p.sequence!)) return round;
    return { roundId: p.roundId, sequence: p.sequence!, state: 'OPEN', closesAt: p.closesAt!, number: null };
  }
  if (!round || round.roundId !== p.roundId) return round;
  const to = ({ 'round.locked': 'LOCKED', 'round.resolved': 'RESOLVED', 'round.settled': 'SETTLED', 'round.voided': 'VOIDED' } as Record<string, RoundState>)[event];
  const number = p.results?.number ?? round.number;
  if (!to || ORDER[to] <= ORDER[round.state]) return number === round.number ? round : { ...round, number };
  return { ...round, state: to, number };
}
