import { z } from 'zod';
import { shoeCommitment, type BetCheck, type GameDefinition, type JsonObject, type PlacedBet, type PlanDraw } from '@gp/game-sdk';
import { burnCount, cardOf, isPair, pointsOf, totalOf } from './cards';
import { baccaratLowestReturn, baccaratRtp, outcomeClasses } from './odds';
import { payoutOf, type Facts } from './payouts';
import { BET_TYPES, RulesSchema, offers, shoeSize, stakeUnit, type BaccaratBetType, type Rules } from './rules';
import { bankerDraws, isNatural, playerDraws } from './tableau';

export type BaccaratSelection = { type: BaccaratBetType };
type Bets = readonly PlacedBet<BaccaratSelection>[];

const orderOf = (draws: readonly PlanDraw[]): number[] => draws[0]!.value as number[];

/** The first card of a new shoe is turned over, and as many as it is worth are laid aside unseen. Of those, only how many they are is told. */
function burnOf(order: readonly number[]): { burn: { card: string; count: number }; end: number } {
  const card = cardOf(order[0]!);
  const count = burnCount(card);
  return { burn: { card, count }, end: 1 + count };
}

/**
 * The cards of a round are the next ones of the shoe: player, banker, player, banker, and then the third cards. Nobody decides anything,
 * so nothing but the shoe says which they are.
 */
function deal(order: readonly number[], start: number): { player: string[]; banker: string[]; end: number; facts: Facts } {
  let at = start;
  const next = (): string => cardOf(order[at++]!);
  const player = [next()];
  const banker = [next()];
  player.push(next());
  banker.push(next());
  const natural = isNatural(totalOf(player), totalOf(banker));
  if (!natural) {
    let third: string | null = null;
    if (playerDraws(totalOf(player))) player.push((third = next()));
    if (bankerDraws(totalOf(banker), third === null ? null : pointsOf(third))) banker.push(next());
  }
  return { player, banker, end: at, facts: { player: totalOf(player), banker: totalOf(banker), natural, playerPair: isPair(player), bankerPair: isPair(banker) } };
}

function play(order: readonly number[], start: number, bets: Bets, r: Rules) {
  const { player, banker, end, facts: f } = deal(order, start);
  const last = r.cutCard === null || end >= r.cutCard;
  const winner = f.player > f.banker ? 'player' : f.banker > f.player ? 'banker' : 'tie';
  const results: JsonObject = {
    player: { cards: player, total: f.player }, banker: { cards: banker, total: f.banker }, winner, natural: f.natural, playerPair: f.playerPair, bankerPair: f.bankerPair, shoe: { start, end, last },
  };
  const title = winner === 'tie' ? `Tie with ${f.player}` : `${winner === 'player' ? 'Player' : 'Banker'} wins with ${Math.max(f.player, f.banker)} to ${Math.min(f.player, f.banker)}`;
  return { results, display: { title }, payouts: bets.map((b) => ({ betId: b.betId, payout: payoutOf(b.selection.type, b.amount, f, r) })), end, finished: last };
}

const Selection = z.object({ type: z.enum(BET_TYPES) }).strict();
function validateBet({ selection, amount }: { selection: unknown; amount: bigint }, rules: Rules): BetCheck<BaccaratSelection> {
  const s = Selection.safeParse(selection);
  if (!s.success) return { ok: false, reason: 'a selection is an object with the type of the bet' };
  const { type } = s.data;
  if (!offers(rules, type)) return { ok: false, reason: `this table does not offer ${type}` };
  const unit = stakeUnit(rules, type);
  if (amount % unit !== 0n) return { ok: false, reason: `a stake on the banker must be a multiple of ${unit}` };
  return { ok: true, betType: type, position: type, selection: { type } };
}

/** Punto Banco. */
export const baccarat: GameDefinition<Rules, BaccaratSelection> = {
  id: 'baccarat',
  version: '1.0.0',
  rulesVersion: 'baccarat-rules-1',
  kind: 'shared-round',
  configSchema: RulesSchema as z.ZodType<Rules, z.ZodTypeDef, unknown>,
  validateBet,
  // The salt keeps the last cards of a shoe from being found by trying. Seeds do that where a shoe serves one round.
  plan: (_round, rules) => [{ kind: 'shuffle', purpose: 'shoe', n: shoeSize(rules) }, ...(rules.cutCard === null ? [] : [{ kind: 'bytes' as const, purpose: 'shoe-salt', n: 32 }])],
  maxExposure: (bets, rules) => outcomeClasses(rules.decks).reduce((worst, f) => {
    const total = bets.reduce((a, b) => a + payoutOf(b.selection.type, b.amount, f, rules), 0n);
    return total > worst ? total : worst;
  }, 0n),
  rtpModel: baccaratRtp,
  lowestReturn: baccaratLowestReturn,
  resolve({ bets, config }, draws) {
    const order = orderOf(draws);
    const { burn, end } = burnOf(order);
    const { results, display, payouts } = play(order, end, bets, config);
    return { results: { ...results, burn }, display, payouts };
  },
  shoe: {
    serves: (rules) => rules.cutCard !== null,
    commitment: (draws) => shoeCommitment(orderOf(draws), draws[1]!.value as string),
    prepare(_round, draws) {
      const { burn, end } = burnOf(orderOf(draws));
      return { results: { burn, shoe: { start: 0, end, last: false } }, display: { title: 'A new shoe' }, end };
    },
    resolve: ({ config, bets, start }, draws) => play(orderOf(draws), start, bets, config),
  },
};
