import type { ZodType, ZodTypeDef } from 'zod';
import type { DrawSpec, DrawValue, HandView } from '@gp/contracts';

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
  payouts: Payout[];
}
export interface Payout {
  betId: string;
  payout: bigint;
  /** Never set by a game. What the bet would have got without the most that one player can win: only where that has cut the payout. */
  full?: bigint;
}

/** A bet with the one who is paid for it, for what the platform decides and not the game. */
export interface PaidBet<S = unknown> extends PlacedBet<S> { payee?: { player: string; currency: string } }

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

export interface LowestReturn { stake: bigint; returned: bigint; staked: bigint }

/**
 * What all games have. Pure functions: no I/O, no clock, no randomness, no state between calls. The same arguments give the same result
 * for ever, because old rounds are resolved again by auditors. Any change of behaviour is a new `version`.
 *
 * `C` is the game's part of the configuration, `S` its selection.
 */
interface GameCommon<C, S> {
  /** GAME_ID_RE. Also the name that the rules service knows the game by. */
  readonly id: string;
  /** GAME_VERSION_RE. */
  readonly version: string;
  /** The version of the rules as published to players. */
  readonly rulesVersion: string;
  /** Never set for a real game: a registry refuses it outside tests. */
  readonly testOnly?: true | undefined;
  /** Strict. What it returns is stored, so it must be plain JSON, and parsing it again must change nothing. */
  readonly configSchema: ZodType<C, ZodTypeDef, unknown>;
  /** Whether the selection is legal. Limits are not the game's business. `selection` comes from outside and can be anything. */
  validateBet(bet: { selection: unknown; amount: bigint }, config: C): BetCheck<S>;
  /** The draws that the round needs, in order. Called when the round is opened: there are no bets yet, and none may matter. */
  plan(round: { roundId: string }, config: C): DrawSpec[];
  /** The largest sum that these bets can pay together, over all outcomes. Of a game with decisions, also for the stakes that came later. */
  maxExposure(bets: readonly PlacedBet<S>[], config: C): bigint;
  /** One entry for every bet type, exact. If selections of one type differ, the highest return. */
  rtpModel(config: C): RtpEntry[];
  /**
   * For games that may round a payout down, where the return depends on the stake: the stake within these limits that returns least, and
   * exactly what it returns. Null: no payout of this bet is ever rounded. `rtpModel` is without rounding.
   */
  lowestReturn?(betType: string, limits: { min: bigint; max: bigint }, config: C): LowestReturn | null;
  /**
   * For games that can pay so much that a configuration may say what one player gets from a round at most: exactly what this stake returns
   * when no payout is above `cap`. Only for games in which the bets of one type at most win together: then the stake of a player on that type
   * is all that the limit applies to.
   */
  cappedReturn?(betType: string, stake: bigint, cap: bigint, config: C): { returned: bigint; staked: bigint };
}

/**
 * Of a game in which the first draws decide whether there are further ones. These are made when everybody has seen the first result, so that
 * until then nobody can know them.
 */
export interface SecondStage<C = unknown> {
  /**
   * Null: the first draws decide the round. Otherwise what can be told now, the further draws, and how long to wait before they are made. Their
   * purposes must not be those of the first ones.
   */
  after(round: { roundId: string; config: C }, draws: readonly PlanDraw[]): { results: JsonObject; display: JsonObject; plan: DrawSpec[]; waitMs: number } | null;
  /** The longest that this can be. */
  maxWaitMs(config: C): number;
}

/** A game in which all bets of a round share one outcome. */
export interface GameDefinition<C = unknown, S = unknown> extends GameCommon<C, S> {
  readonly kind: 'shared-round';
  /** For a round with draws of its own. With a second stage, `draws` are those of both, one after the other. */
  resolve(round: { roundId: string; config: C; bets: readonly PlacedBet<S>[] }, draws: readonly PlanDraw[]): Outcome;
  /** For games whose rounds can go on with the draws of an earlier one. */
  readonly shoe?: SharedShoe<C, S>;
  /** For games with a bonus. Only for live tables. */
  readonly bonus?: SecondStage<C>;
  /** How long it takes to show the result. So much later the next round opens. */
  showMs?(results: JsonObject, config: C): number;
}

/**
 * Cards that serve several rounds. They are drawn in a round of their own, on which nobody can bet, so that every round that takes bets
 * can say beforehand, without telling the cards, which ones they will be.
 */
export interface SharedShoe<C = unknown, S = unknown> {
  /** Whether the rounds of this configuration share a shoe. If not, each has draws of its own. */
  serves(config: C): boolean;
  /** Binds to the draws without telling them. 64 hex digits. */
  commitment(draws: readonly PlanDraw[]): string;
  /** What happens to a new shoe before the first round, such as burning cards. `end`: where that round begins. */
  prepare(round: { roundId: string; config: C }, draws: readonly PlanDraw[]): Omit<Outcome, 'payouts'> & { end: number };
  resolve(round: { roundId: string; config: C; bets: readonly PlacedBet<S>[]; /** Where in the draws this round begins. */ start: number }, draws: readonly PlanDraw[]): Resolution;
}

/** What a hand is played with. Everything in `draws` that the state does not show is hidden from players. */
export interface PlayContext<C> {
  roundId: string;
  config: C;
  draws: readonly PlanDraw[];
  /** Where in the draws this round begins: a shoe can serve several rounds. */
  start: number;
}
export interface LegalAction {
  /** ACTION_RE. */
  action: string;
  /** The hand of the seat that it is about. */
  hand: number;
  /** What has to be staked in addition. */
  stake: { betType: string; amount: bigint } | null;
}
/** What everybody may see. The engine adds what it knows: version, times, commitment. */
export type PublicPlay = Pick<HandView, 'phase' | 'dealer'> & { seats: Omit<HandView['seats'][number], 'turn' | 'decideBy'>[] };
export interface Resolution extends Outcome {
  /** Where the next round on the same draws would begin. */
  end: number;
  /** The draws are used up: the next round needs new ones, and these can be published. */
  finished: boolean;
}

/**
 * A game with seats, in which players decide between the cards. `T` is the state: plain JSON, worked out from the draws, the bets and the
 * actions so far, and never stored. It may hold only what the rules have dealt.
 *
 * What an action does may depend on the draws, the configuration and the actions of the same seat, not on when the others have acted: the
 * seats decide at the same time.
 */
export interface InteractiveGame<C = unknown, S = unknown, T = unknown> extends GameCommon<C, S> {
  readonly kind: 'interactive';
  /** The most that a bet can cost together with every stake that may follow it. */
  liability(bet: PlacedBet<S>, config: C): bigint;
  /** One bet per seat. */
  seatOf(bet: PlacedBet<S>): number;
  /** How many seats there are, from 0 on. */
  seats(config: C): number;
  /** How many seats one player may hold in a round. */
  seatsPerPlayer(config: C): number;
  /** The most decisions that one seat can have in a round, one after the other, whatever the configuration. */
  readonly maxDecisions: number;
  /** Why a table for one player cannot use this configuration, or null. */
  singlePlayer(config: C): string | null;
  /** Binds to the draws without telling them. 64 hex digits. */
  commitment(draws: readonly PlanDraw[]): string;
  /** `bets`: one per occupied seat, at least one, in any order. */
  begin(play: PlayContext<C>, bets: readonly PlacedBet<S>[]): T;
  /** The seats that have to decide. None: the round can be resolved. */
  waiting(play: PlayContext<C>, state: T): number[];
  /** For a seat that has to decide, at least one without a stake. */
  legalActions(play: PlayContext<C>, state: T, seat: number): LegalAction[];
  /** `betId`: the stake that was taken for it. */
  apply(play: PlayContext<C>, state: T, seat: number, action: string, betId: string | null): T;
  /** What is done for a seat whose time is over. Needs no stake. */
  autoAction(play: PlayContext<C>, state: T, seat: number): string;
  publicView(play: PlayContext<C>, state: T): PublicPlay;
  /** When nobody has to decide any more. Pays every stake. */
  resolve(play: PlayContext<C>, state: T): Resolution;
}

/** For code that handles games without knowing which. */
export type AnyInteractive = InteractiveGame<any, any, any>;
export type AnyGame = GameDefinition<any, any> | AnyInteractive;
