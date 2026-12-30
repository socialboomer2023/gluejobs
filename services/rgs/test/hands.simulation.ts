import { RulesSchema, blackjack, blackjackRtp, shoeSize, strideOf, type Rules } from '@gp/game-blackjack';
import { modelAction } from '@gp/game-blackjack/testing';
import type { PlacedBet, PlanDraw, PlayContext } from '@gp/game-sdk';
import { DeterministicSeedSource, RngEngine } from '@gp/rng';

export interface Simulated { hands: number; ev: number; stdError: number; staked: number; expected: { ev: number; staked: number | null }; rounds: { splits: number; doubles: number; blackjacks: number } }

/**
 * Plays with the code that plays for money and shoes from the real generator, as the player of the RTP model. The number of rounds per shoe
 * is fixed: with a cut card, the result would depend a little on where it lies. The error is that of the shoes, which are independent.
 */
export async function simulate(game: object, shoes: number, roundsPerShoe: number, seed: string): Promise<Simulated> {
  const r: Rules = RulesSchema.parse({ insurance: false, ...game, seats: 1 });
  const model = blackjackRtp(r);
  const engine = await RngEngine.create({ seedSource: new DeterministicSeedSource(seed) });
  const bet: PlacedBet<{ seat: number }> = { betId: 'b', betType: 'main', amount: 100n, selection: { seat: 0 } };
  const seen = { splits: 0, doubles: 0, blackjacks: 0 };
  let sum = 0;
  let squares = 0;
  let staked = 0;
  for (let shoe = 0; shoe < shoes; shoe++) {
    const draws: PlanDraw[] = [{ purpose: 'shoe', drawSeq: 0, value: await engine.evaluate({ kind: 'shuffle', purpose: 'shoe', n: shoeSize(r) }) }, { purpose: 'shoe-salt', drawSeq: 0, value: '' }];
    let start = 0;
    let won = 0;
    for (let round = 0; round < roundsPerShoe; round++) {
      const c: PlayContext<Rules> = { roundId: 'r', config: r, draws, start };
      let s = blackjack.begin(c, [bet]);
      let stakes = 100n;
      for (let i = 0; blackjack.waiting(c, s).length > 0; i++) {
        const legal = blackjack.legalActions(c, s, 0);
        const action = modelAction(model, blackjack.publicView(c, s), 0, legal.map((a) => a.action));
        const chosen = legal.find((a) => a.action === action);
        if (!chosen) throw new Error(`the strategy wants to ${action}, which is not legal`);
        if (chosen.stake) { stakes += chosen.stake.amount; if (action === 'split') seen.splits++; else seen.doubles++; }
        s = blackjack.apply(c, s, 0, action, chosen.stake ? `x${i}` : null);
      }
      const { payouts, end } = blackjack.resolve(c, s);
      won += Number(payouts.reduce((a, p) => a + p.payout, 0n) - stakes) / 100;
      staked += Number(stakes) / 100;
      if (s.seats[0]!.hands[0]!.state === 'blackjack') seen.blackjacks++;
      start = end;
      if ((shoeSize(r) - start) / strideOf(r) < 17) throw new Error('too many rounds for this shoe');
    }
    sum += won;
    squares += won * won;
  }
  const hands = shoes * roundsPerShoe;
  const variance = (squares - (sum * sum) / shoes) / (shoes - 1);
  return { hands, ev: sum / hands, stdError: Math.sqrt(variance / shoes) / roundsPerShoe, staked: staked / hands, expected: { ev: model.ev, staked: model.staked }, rounds: seen };
}
