import { fingerprint } from '@gp/idempotency';
import { BET_TYPE_RE, DrawSpecSchema, validateDrawValue, type DrawSpec } from '@gp/contracts';
import type { GameConfig } from './config';
import type { AnyGame, Outcome, PlacedBet, PlanDraw } from './definition';

/** A game, or the draws given to it, broke the contract. Nothing may be paid on the strength of it. */
export class GameContractError extends Error {
  override name = 'GameContractError';
}
const breach = (game: AnyGame, what: string): never => { throw new GameContractError(`${game.id}@${game.version}: ${what}`); };

// ---- RTP ----

export interface RtpReport {
  /** Every bet type is within the bounds. */
  ok: boolean;
  minBps: number;
  maxBps: number;
  /** The RTP is `returned / staked`, exactly. */
  betTypes: { betType: string; returned: string; staked: string; ok: boolean }[];
}

/** Compares the exact theoretical RTP of every bet type with the bounds of the configuration, in integers. */
export function checkRtp(game: AnyGame, config: GameConfig): RtpReport {
  const { minBps, maxBps } = config.rtpBounds;
  const model = game.rtpModel(config.game);
  if (model.length === 0 || new Set(model.map((e) => e.betType)).size !== model.length) breach(game, 'the RTP model needs one entry per bet type');
  const betTypes = model.map(({ betType, returned, staked }) => {
    if (!BET_TYPE_RE.test(betType) || typeof returned !== 'bigint' || typeof staked !== 'bigint' || staked <= 0n || returned < 0n) breach(game, 'malformed RTP model');
    const scaled = returned * 10_000n;
    return { betType, returned: returned.toString(), staked: staked.toString(), ok: scaled >= BigInt(minBps) * staked && scaled <= BigInt(maxBps) * staked };
  });
  return { ok: betTypes.every((b) => b.ok), minBps, maxBps, betTypes };
}

// ---- plan ----

export interface PlannedDraw {
  spec: DrawSpec;
  drawSeq: number;
}
/** Most draws of one round. */
export const MAX_PLAN = 100;

/** The game's draw plan for a round, checked, with the sequence numbers that the draw service will use. */
export function planOf(game: AnyGame, roundId: string, config: GameConfig): PlannedDraw[] {
  const specs: unknown = game.plan({ roundId }, config.game);
  if (!Array.isArray(specs) || specs.length < 1 || specs.length > MAX_PLAN) return breach(game, `a plan needs 1 to ${MAX_PLAN} draws`);
  const seen = new Map<string, number>();
  return specs.map((raw) => {
    const spec = DrawSpecSchema.safeParse(raw);
    if (!spec.success) return breach(game, 'a planned draw is invalid');
    const drawSeq = seen.get(spec.data.purpose) ?? 0;
    seen.set(spec.data.purpose, drawSeq + 1);
    return { spec: spec.data, drawSeq };
  });
}

// ---- resolution ----

const isPlainObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);
const holdsBigint = (v: unknown): boolean => typeof v === 'bigint' || (typeof v === 'object' && v !== null && Object.values(v).some(holdsBigint));

/**
 * Resolves a round and trusts neither side: the draws must be exactly those of the plan with possible values, and the game must pay
 * every bet exactly once, within the worst case that was reserved for it, and give the same answer when asked again. Throws
 * GameContractError otherwise. The payouts come in the order of the bets.
 */
export function resolveChecked(game: AnyGame, round: { roundId: string; config: GameConfig; bets: readonly PlacedBet<any>[] }, plan: readonly PlannedDraw[], draws: readonly PlanDraw[]): Outcome {
  if (draws.length !== plan.length || !plan.every(({ spec, drawSeq }, i) => draws[i]!.purpose === spec.purpose && draws[i]!.drawSeq === drawSeq && validateDrawValue(spec, draws[i]!.value))) {
    breach(game, 'the draws are not those of the plan');
  }
  const { roundId, config, bets } = round;
  const evaluate = (): { outcome: Outcome; print: string } => {
    const outcome = game.resolve({ roundId, config: config.game, bets }, draws) as Outcome | undefined;
    if (!outcome || !isPlainObject(outcome.results) || !isPlainObject(outcome.display) || !Array.isArray(outcome.payouts) || holdsBigint([outcome.results, outcome.display])) return breach(game, 'malformed outcome');
    try { return { outcome, print: fingerprint({ ...outcome }) }; } catch { return breach(game, 'the outcome is not plain data'); }
  };
  const { outcome, print } = evaluate();
  if (evaluate().print !== print) breach(game, 'the outcome differs when computed again');
  const paid = new Map<string, bigint>();
  for (const { betId, payout } of outcome.payouts) {
    if (paid.has(betId)) breach(game, 'a bet is paid twice');
    paid.set(betId, payout);
  }
  if (paid.size !== bets.length) breach(game, 'the payouts do not match the bets');
  const payouts = bets.map((bet) => {
    const payout = paid.get(bet.betId);
    if (typeof payout !== 'bigint' || payout < 0n) return breach(game, 'a bet has no valid payout');
    if (payout > game.maxExposure([bet], config.game)) return breach(game, 'a payout exceeds the declared worst case');
    return { betId: bet.betId, payout };
  });
  return { results: outcome.results, display: outcome.display, payouts };
}
