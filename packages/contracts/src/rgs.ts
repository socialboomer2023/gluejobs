/** Names shared by the game engine and those who read its events. */
export const ROUND_MODES = ['live', 'instant'] as const;
export type RoundMode = (typeof ROUND_MODES)[number];

/**
 * Why a round was voided:
 * - draw_timeout: no result could be drawn before the deadline
 * - not_played: a single-player round whose player never started it
 * - operator: by hand, before drawing began
 * - predrawn: the RNG service had a draw for the round before the engine asked for one, so that somebody may have known the result
 * - no_bets: a live round of a game with decisions in which nobody has bet, so that nothing is dealt
 * - shoe_damaged: two operators have called it off, because its stored shoe is not the one that was committed to and it cannot be dealt
 * - cannot_finish: two operators have called it off after its first draws, because its bonus cannot be drawn or its records are damaged
 */
export const ROUND_VOID_REASONS = ['draw_timeout', 'not_played', 'operator', 'predrawn', 'no_bets', 'shoe_damaged', 'cannot_finish'] as const;
export type RoundVoidReason = (typeof ROUND_VOID_REASONS)[number];

/** Tables and configurations of games. Short enough that ids made from them stay within every other limit. */
export const TABLE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const CONFIG_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const GAME_VERSION_RE = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
/** What a game calls a kind of bet, such as `straight`. */
export const BET_TYPE_RE = /^[a-z][a-z0-9_]{0,39}$/;
