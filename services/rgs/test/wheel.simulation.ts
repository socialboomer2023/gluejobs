import { BONUS_GAMES, EXAMPLE_WHEEL, KINDS, moneyWheel, wheelOdds, type BonusKind, type Kind, type Wheel } from '@gp/game-money-wheel';
import type { DrawSpec, DrawValue } from '@gp/contracts';
import type { PlanDraw } from '@gp/game-sdk';
import { DeterministicSeedSource, RngEngine, chiSquare, chiSquarePValue } from '@gp/rng';

export interface Simulated {
  rounds: number;
  /** Return per unit staked; its standard error and the value that the model gives, both exact. */
  bets: Record<Kind, { rtp: number; stdError: number; expected: number }>;
  /** Of the wheel; of the top slot and its multiplier; of wheel against top slot; of wheel against the wheel of the round before. */
  pValues: Record<string, number>;
  bonuses: number;
}
const numbered = (specs: readonly DrawSpec[], values: readonly DrawValue[]): PlanDraw[] => { const seen = new Map<string, number>(); return specs.map(({ purpose }, i) => { const drawSeq = seen.get(purpose) ?? 0; seen.set(purpose, drawSeq + 1); return { purpose, drawSeq, value: values[i]! }; }); };

const pOf = (seen: readonly number[], expected: readonly number[]): number => chiSquarePValue(chiSquare([...seen], [...expected]), seen.length - 1);
/** Two draws are independent if every pair is as frequent as the product of their own chances, which are known. */
const pairs = (table: number[][], a: readonly number[], b: readonly number[], n: number): number => pOf(table.flat(), a.flatMap((p) => b.map((q) => p * q * n)));
const grid = (a: number, b: number): number[][] => Array.from({ length: a }, () => new Array<number>(b).fill(0));
const shares = (weights: readonly number[]): number[] => { const all = weights.reduce((a, w) => a + w, 0); return weights.map((w) => w / all); };

/** Plays rounds with the real generator and with the code that pays for money, a stake of one unit on every kind. */
export async function simulate(rounds: number, seed: string, w: Wheel = EXAMPLE_WHEEL): Promise<Simulated> {
  const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource(seed) });
  const draw = async (specs: readonly DrawSpec[]) => { const values: DrawValue[] = []; for (const s of specs) values.push(await engine.evaluate(s)); return numbered(specs, values); };
  const n = w.wheel.length;
  const names = shares([...KINDS.map((k) => w.topSlot!.segments[k]), w.topSlot!.none]);
  const multipliers = shares(w.topSlot!.multipliers.map((m) => m.weight));
  const wheel = new Array<number>(n).fill(0);
  const slot = grid(names.length, multipliers.length);
  const against = grid(n, names.length);
  const lag = grid(n, n);
  const bets = KINDS.map((k) => ({ betId: k, betType: k, amount: 1n, selection: { type: k } }));
  const won = new Map<string, number>(KINDS.map((k) => [k, 0]));
  let before = -1;
  let bonuses = 0;
  for (let i = 0; i < rounds; i++) {
    const first = await draw(moneyWheel.plan({ roundId: 'r' }, w));
    const [name, times, at] = first.map((d) => d.value as number) as [number, number, number];
    wheel[at]!++;
    slot[name]![times]!++;
    against[at]![name]!++;
    if (before >= 0) lag[before]![at]!++;
    before = at;
    const stage = moneyWheel.bonus!.after({ roundId: 'r', config: w }, first);
    if (stage) bonuses++;
    for (const p of moneyWheel.resolve({ roundId: 'r', config: w, bets }, stage ? [...first, ...(await draw(stage.plan))] : first).payouts) if (p.payout > 0n) won.set(p.betId, won.get(p.betId)! + Number(p.payout));
  }
  const even = new Array<number>(n).fill(1 / n);
  return {
    rounds, bonuses,
    bets: Object.fromEntries([...wheelOdds(w)].map(([kind, o]) => {
      const p = Number(o.count) / Number(o.segments);
      const moment = (power: number) => p * [...o.pays.ways].reduce((a, [v, ways]) => a + (Number((ways * 10n ** 18n) / o.pays.total) / 1e18) * (v + 1) ** power, 0);
      return [kind, { rtp: won.get(kind)! / rounds, expected: moment(1), stdError: Math.sqrt((moment(2) - moment(1) ** 2) / rounds) }];
    })) as Simulated['bets'],
    pValues: {
      wheel: pOf(wheel, even.map((p) => p * rounds)), 'top slot and multiplier': pairs(slot, names, multipliers, rounds), 'wheel and top slot': pairs(against, even, names, rounds), 'wheel and the wheel before': pairs(lag, even, even, rounds - 1),
    },
  };
}

/** The draws of one bonus by themselves, many times: every one of them, and each against the one after it. */
export async function bonusDraws(kind: BonusKind, times: number, seed: string, w: Wheel = EXAMPLE_WHEEL): Promise<Record<string, number>> {
  const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource(seed) });
  const specs = BONUS_GAMES[kind].plan(w);
  // Of a shuffle: what lies in the first place.
  const chances = specs.map((s) => (s.kind === 'weighted' ? shares(s.weights) : new Array<number>(s.kind === 'shuffle' ? s.n : (s as { max: number }).max + 1).fill(1 / (s.kind === 'shuffle' ? s.n : (s as { max: number }).max + 1))));
  const single = chances.map((c) => new Array<number>(c.length).fill(0));
  const next = chances.slice(1).map((c, i) => grid(chances[i]!.length, c.length));
  for (let i = 0; i < times; i++) {
    let before = -1;
    for (const [j, s] of specs.entries()) {
      const value = await engine.evaluate(s);
      const n = Array.isArray(value) ? value[0]! : (value as number);
      single[j]![n]!++;
      if (before >= 0) next[j - 1]![before]![n]!++;
      before = n;
    }
  }
  return Object.fromEntries([
    ...single.map((s, j) => [`${j} ${specs[j]!.purpose}`, pOf(s, chances[j]!.map((p) => p * times))] as const), ...next.map((t, j) => [`${j} ${specs[j]!.purpose} and the next`, pairs(t, chances[j]!, chances[j + 1]!, times)] as const),
  ]);
}
export const describeRun = (name: string, s: Simulated): string => `${name}: ${s.rounds} rounds, ${s.bonuses} bonuses\n${Object.entries(s.bets).map(([t, b]) => `  ${t}: ${(b.rtp * 100).toFixed(3)} % +- ${(b.stdError * 100).toFixed(3)}, expected ${(b.expected * 100).toFixed(4)} % (${((b.rtp - b.expected) / b.stdError).toFixed(1)})`).join('\n')}\n  p: ${JSON.stringify(s.pValues)}`;
