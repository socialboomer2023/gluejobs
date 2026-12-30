import { z } from 'zod';
import type { BetCheck, GameDefinition } from '@gp/game-sdk';
import { INSIDE_SIZES, OUTSIDE_BETS, POCKETS, colorOf, isInsideBet, type InsideType, type OutsideType } from './layout';

export type RouletteBetType = InsideType | OutsideType;
export type RouletteSelection = { type: InsideType; numbers: number[] } | { type: 'column' | 'dozen'; index: number } | { type: Exclude<OutsideType, 'column' | 'dozen'> };

/** Profit per unit staked. All of them give an RTP of 36/37. */
export const DEFAULT_PAYOUTS = { straight: 35, split: 17, street: 11, corner: 8, six_line: 5, column: 2, dozen: 2, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1 } as const satisfies Record<RouletteBetType, number>;
const TYPES = Object.keys(DEFAULT_PAYOUTS) as RouletteBetType[];

const Payouts = z.object(Object.fromEntries(TYPES.map((t) => [t, z.number().int().min(0).max(1000).default(DEFAULT_PAYOUTS[t])])) as Record<RouletteBetType, z.ZodDefault<z.ZodNumber>>).strict();
const ConfigSchema = z.object({ payouts: Payouts.default({}) }).strict();
export type RouletteConfig = z.infer<typeof ConfigSchema>;

const isPocket = (n: unknown): n is number => Number.isInteger(n) && !Object.is(n, -0) && (n as number) >= 0 && (n as number) < POCKETS;
const no = (reason: string): BetCheck<RouletteSelection> => ({ ok: false, reason });
const yes = (selection: RouletteSelection, where = ''): BetCheck<RouletteSelection> => ({ ok: true, betType: selection.type, position: `${selection.type}${where}`, selection });
const hasOnly = (o: object, ...keys: string[]): boolean => Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k));

/** Checks a selection from outside and brings it into canonical form. */
function check(raw: unknown): BetCheck<RouletteSelection> {
  if (typeof raw !== 'object' || raw === null) return no('a selection is an object with a type');
  const { type, numbers, index } = raw as { type?: unknown; numbers?: unknown; index?: unknown };
  if (typeof type !== 'string' || !(TYPES as string[]).includes(type)) return no('unknown type of bet');
  if (Object.hasOwn(INSIDE_SIZES, type)) {
    const inside = type as InsideType;
    if (!hasOnly(raw, 'type', 'numbers') || !Array.isArray(numbers) || numbers.length !== INSIDE_SIZES[inside] || !numbers.every(isPocket)) return no(`${type} needs exactly ${INSIDE_SIZES[inside]} numbers from 0 to 36`);
    const sorted = [...numbers].sort((a, b) => a - b);
    if (sorted.some((n, i) => i > 0 && n === sorted[i - 1])) return no('a number is given twice');
    return isInsideBet(inside, sorted) ? yes({ type: inside, numbers: sorted }, `:${sorted.join('-')}`) : no(`these numbers are not a ${type} on the table`);
  }
  if (type === 'column' || type === 'dozen') {
    return hasOnly(raw, 'type', 'index') && (index === 1 || index === 2 || index === 3) ? yes({ type, index }, `:${index}`) : no(`${type} needs an index from 1 to 3`);
  }
  return hasOnly(raw, 'type') ? yes({ type } as RouletteSelection) : no(`${type} takes nothing but the type`);
}

const covers = (s: RouletteSelection, pocket: number): boolean => {
  if ('numbers' in s) return s.numbers.includes(pocket);
  return pocket !== 0 && OUTSIDE_BETS[s.type].covers(pocket, 'index' in s ? s.index : 0);
};
const pockets = Array.from({ length: POCKETS }, (_, n) => n);

/** The pockets with which a canonical selection wins. */
export const coveredNumbers = (s: RouletteSelection): Set<number> => new Set(pockets.filter((n) => covers(s, n)));

/** Every legal bet once, found by trying all sets of numbers. Slow. */
export function allSelections(): RouletteSelection[] {
  const found: RouletteSelection[] = [];
  const add = (raw: object) => { const c = check(raw); if (c.ok) found.push(c.selection); };
  const walk = (type: InsideType, from: number, chosen: number[]): void => {
    if (chosen.length === INSIDE_SIZES[type]) return add({ type, numbers: chosen });
    // Numbers of one chip are never further apart than two rows.
    for (let n = from; n < POCKETS && (chosen.length === 0 || n <= chosen[0]! + 6); n++) walk(type, n + 1, [...chosen, n]);
  };
  for (const type of Object.keys(INSIDE_SIZES) as InsideType[]) walk(type, 0, []);
  for (const type of Object.keys(OUTSIDE_BETS) as OutsideType[]) OUTSIDE_BETS[type].indexed ? [1, 2, 3].forEach((index) => add({ type, index })) : add({ type });
  return found;
}

/** How many pockets win, for any selection of a type: it is the same for all of them. */
const WINNING_POCKETS = Object.fromEntries(TYPES.map((type) => {
  if (Object.hasOwn(INSIDE_SIZES, type)) return [type, INSIDE_SIZES[type as InsideType]];
  return [type, coveredNumbers((type === 'column' || type === 'dozen' ? { type, index: 1 } : { type }) as RouletteSelection).size];
})) as Record<RouletteBetType, number>;

const payoutOf = (s: RouletteSelection, amount: bigint, pocket: number, { payouts }: RouletteConfig): bigint => (covers(s, pocket) ? amount * BigInt(payouts[s.type] + 1) : 0n);

/** European roulette: one zero, one spin, every bet decided by it. No `la partage` and no `en prison`. */
export const europeanRoulette: GameDefinition<RouletteConfig, RouletteSelection> = {
  id: 'european-roulette',
  version: '1.0.0',
  rulesVersion: 'european-roulette-rules-1',
  kind: 'shared-round',
  configSchema: ConfigSchema,
  validateBet: ({ selection }) => check(selection),
  plan: () => [{ kind: 'int', purpose: 'spin', min: 0, max: POCKETS - 1 }],
  resolve({ bets, config }, draws) {
    const number = draws[0]!.value as number;
    return { results: { number }, display: { number, color: colorOf(number) }, payouts: bets.map((b) => ({ betId: b.betId, payout: payoutOf(b.selection, b.amount, number, config) })) };
  },
  maxExposure: (bets, config) => pockets.reduce((worst, n) => {
    const total = bets.reduce((a, b) => a + payoutOf(b.selection, b.amount, n, config), 0n);
    return total > worst ? total : worst;
  }, 0n),
  rtpModel: ({ payouts }) => TYPES.map((betType) => ({ betType, returned: BigInt(WINNING_POCKETS[betType] * (payouts[betType] + 1)), staked: BigInt(POCKETS) })),
};
