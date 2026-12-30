import type { ZodType, ZodTypeDef } from 'zod';
import type { DrawSpec, DrawValue } from '@gp/contracts';

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** An accepted bet as a game sees it: no player, no currency, no time. */
export interface PlacedBet<S = unknown> {
  betId: string;
  betType: string;
  /** Minor units. */
  amount: bigint;
  /** As returned by `validateBet`. */
  selection: S;
}

/** The value of one planned draw. `drawSeq` counts the draws with the same purpose within the round. */
export interface PlanDraw {
  purpose: string;
  drawSeq: number;
  value: DrawValue;
}

export interface Outcome {
  /** What has happened, for history and audit. Plain JSON. */
  results: JsonObject;
  /** For the client. Everything in it follows from `results`. Plain JSON. */
  display: JsonObject;
  /** For every bet exactly one entry. The payout includes the stake; a losing bet has 0. */
  payouts: { betId: string; payout: bigint }[];
}

export type BetCheck<S> =
  | {
      ok: true;
      betType: string;
      /** What is bet on, in one canonical form: two bets on the same thing have the same position, and share its limit. */
      position: string;
      /** The selection in canonical form. Plain JSON. */
      selection: S;
    }
  | { ok: false; reason: string };

/** The expectation of one bet type: of every `staked` units, `returned` come back on average, stakes included. */
export interface RtpEntry {
  betType: string;
  returned: bigint;
  staked: bigint;
}

/**
 * A game in which all bets of a round share one outcome. Pure functions: no I/O, no clock, no randomness, no state between calls.
 * The same arguments give the same result for ever, because old rounds are resolved again by auditors. Any change of behaviour is
 * a new `version`.
 *
 * `C` is the game's part of the configuration, `S` its selection.
 */
export interface GameDefinition<C = unknown, S = unknown> {
  /** GAME_ID_RE. Also the name that the rules service knows the game by. */
  readonly id: string;
  /** GAME_VERSION_RE. */
  readonly version: string;
  /** The version of the rules as published to players. */
  readonly rulesVersion: string;
  readonly kind: 'shared-round';
  /** Never set for a real game: a registry refuses it outside tests. */
  readonly testOnly?: true | undefined;
  /** Strict. What it returns is stored, so it must be plain JSON, and parsing it again must change nothing. */
  readonly configSchema: ZodType<C, ZodTypeDef, unknown>;
  /** Whether the selection is legal. Limits are not the game's business. `selection` comes from outside and can be anything. */
  validateBet(bet: { selection: unknown; amount: bigint }, config: C): BetCheck<S>;
  /** The draws that the round needs, in order. Called when the round is opened: there are no bets yet, and none may matter. */
  plan(round: { roundId: string }, config: C): DrawSpec[];
  resolve(round: { roundId: string; config: C; bets: readonly PlacedBet<S>[] }, draws: readonly PlanDraw[]): Outcome;
  /** The largest sum that these bets can pay together, over all outcomes. */
  maxExposure(bets: readonly PlacedBet<S>[], config: C): bigint;
  /** One entry for every bet type, exact. If selections of one type differ, the highest return. */
  rtpModel(config: C): RtpEntry[];
}

/** For code that handles games without knowing which. */
export type AnyGame = GameDefinition<any, any>;
