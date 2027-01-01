import { BET_TYPES, RulesSchema, baccarat, outcomeClasses, returnOf, shoeSize, UNIT, type BaccaratBetType, type Rules } from '@gp/game-baccarat';
import type { PlacedBet, PlanDraw } from '@gp/game-sdk';
import { DeterministicSeedSource, RngEngine } from '@gp/rng';

export interface Simulated {
  rounds: number;
  shoes: number;
  /** Return per unit staked, its standard error, and what the model says. */
  bets: Record<BaccaratBetType, { rtp: number; stdError: number; expected: number }>;
  /** How often each pair of totals came out, and how often the model expects it. */
  outcomes: { seen: number[]; expected: number[] };
}

/**
 * Plays shoes from the real generator to their cut card, as a live table does, with the code that pays for money, and a stake on everything
 * in every round. The errors are those of the shoes, which are independent, and not of the rounds, which are not quite.
 */
export async function simulate(game: object, rounds: number, seed: string): Promise<Simulated> {
  const r: Rules = RulesSchema.parse({ eitherPairPays: 5, dragonBonus: { natural: 1, by: [1, 2, 4, 6, 10, 30] }, cutCard: shoeSize({ decks: (game as { decks?: number }).decks ?? 8 }) - 14, ...game });
  const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource(seed) });
  const stake = 10_000n;
  const bets: PlacedBet<{ type: BaccaratBetType }>[] = BET_TYPES.map((t) => ({ betId: t, betType: t, amount: stake, selection: { type: t } }));
  const sums = new Map(BET_TYPES.map((t) => [t, { total: 0, squares: 0, cross: 0 }]));
  const classes = outcomeClasses(r.decks);
  const all = classes.reduce((a, c) => a + c.ways, 0);
  const likely = new Array<number>(100).fill(0);
  for (const c of classes) likely[c.player * 10 + c.banker]! += c.ways / all;
  const seen = new Array<number>(100).fill(0);
  let played = 0;
  let shoes = 0;
  let lengths = 0;
  while (played < rounds) {
    const draws: PlanDraw[] = [{ purpose: 'shoe', drawSeq: 0, value: await engine.evaluate({ kind: 'shuffle', purpose: 'shoe', n: shoeSize(r) }) }, { purpose: 'shoe-salt', drawSeq: 0, value: '' }];
    let start = baccarat.shoe!.prepare({ roundId: 'r', config: r }, draws).end;
    const won = new Map<string, number>(BET_TYPES.map((t) => [t, 0]));
    let n = 0;
    for (let finished = false; !finished; n++) {
      const deal = baccarat.shoe!.resolve({ roundId: 'r', config: r, bets, start }, draws);
      for (const p of deal.payouts) won.set(p.betId, won.get(p.betId)! + Number(p.payout) / Number(stake));
      const { player, banker } = deal.results as { player: { total: number }; banker: { total: number } };
      seen[player.total * 10 + banker.total]!++;
      ({ end: start, finished } = deal);
    }
    for (const t of BET_TYPES) { const s = sums.get(t)!; const w = won.get(t)!; s.total += w; s.squares += w * w; s.cross += w * n; }
    lengths += n * n;
    played += n;
    shoes++;
  }
  const result = BET_TYPES.map((t) => {
    const { total, squares, cross } = sums.get(t)!;
    const rtp = total / played;
    // Of a ratio of two sums: shoes do not all have the same number of rounds.
    const spread = (squares - 2 * rtp * cross + rtp * rtp * lengths) / (shoes - 1);
    return [t, { rtp, stdError: Math.sqrt(spread / shoes) / (played / shoes), expected: classes.reduce((a, c) => a + (c.ways / all) * (Number(returnOf(t, c, r)) / Number(UNIT)), 0) }] as const;
  });
  const possible = likely.map((p, i) => ({ p, n: seen[i]! })).filter((x) => x.p > 0 || x.n > 0);
  return { rounds: played, shoes, bets: Object.fromEntries(result) as Simulated['bets'], outcomes: { seen: possible.map((x) => x.n), expected: possible.map((x) => x.p * played) } };
}

export const describeRun = (name: string, s: Simulated): string => `${name}: ${s.rounds} rounds, ${s.shoes} shoes\n${Object.entries(s.bets).map(([t, b]) => `  ${t}: ${(b.rtp * 100).toFixed(3)} % +- ${(b.stdError * 100).toFixed(3)}, expected ${(b.expected * 100).toFixed(4)} % (${((b.rtp - b.expected) / b.stdError).toFixed(1)})`).join('\n')}`;
