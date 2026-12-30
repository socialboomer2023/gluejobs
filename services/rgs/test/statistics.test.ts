import { expect, it } from 'vitest';
import { europeanRoulette, allSelections } from '@gp/game-roulette';
import { parseGameConfig, planOf, resolveChecked, type PlacedBet } from '@gp/game-sdk';
import { DeterministicSeedSource, RngEngine, uniformityTest } from '@gp/rng';
import { ROULETTE_CONFIG } from './kit';

/** The real generator with a fixed seed, so the numbers below are the same in every run. */
it('20 000 rounds with the real generator: the pockets are uniform and the RTP is what the mathematics says', async () => {
  const ROUNDS = 20_000;
  const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource('rgs-statistics') });
  const config = parseGameConfig(europeanRoulette, ROULETTE_CONFIG);
  const bets: PlacedBet<any>[] = allSelections().map((selection, i) => {
    const c = europeanRoulette.validateBet({ selection, amount: 100n }, config.game);
    if (!c.ok) throw new Error(c.reason);
    return { betId: `b${i}`, betType: c.betType, amount: 100n, selection: c.selection };
  });
  const pockets = new Array<number>(37).fill(0);
  const paid = new Map<string, bigint>();
  const plan = planOf(europeanRoulette, 'r', config);
  const byPocket = new Map<number, Map<string, bigint>>();
  for (let i = 0; i < ROUNDS; i++) {
    const value = (await engine.evaluate(plan[0]!.spec)) as number;
    pockets[value]!++;
    if (!byPocket.has(value)) {
      const totals = new Map<string, bigint>();
      resolveChecked(europeanRoulette, { roundId: 'r', config, bets }, plan, [{ purpose: 'spin', drawSeq: 0, value }]).payouts.forEach((p, n) => { const t = bets[n]!.betType; totals.set(t, (totals.get(t) ?? 0n) + p.payout); });
      byPocket.set(value, totals);
    }
    for (const [t, p] of byPocket.get(value)!) paid.set(t, (paid.get(t) ?? 0n) + p);
  }
  const test = uniformityTest(pockets);
  expect(test.pass, `chi-square ${test.statistic}, p ${test.pValue}`).toBe(true);

  // One unit on red in every round. The standard deviation of the return per round is just below 1; four of them for the mean.
  const red = Number(paid.get('red')!) / (ROUNDS * 100);
  expect(Math.abs(red - 36 / 37)).toBeLessThan((4 * 0.9997) / Math.sqrt(ROUNDS));
  // One unit on one number: deviation 5.84.
  const straight = (pockets[17]! * 36) / ROUNDS;
  expect(Math.abs(straight - 36 / 37)).toBeLessThan((4 * 5.84) / Math.sqrt(ROUNDS));
  // One unit on every number returns exactly 36 of 37, whatever is drawn.
  expect(paid.get('straight')).toBe(BigInt(ROUNDS) * 3600n);
});
