import type { HandView } from '@gp/contracts';
import { foldPlay, type AnyInteractive, type JsonObject, type PaidBet, type PlacedBet, type PlanDraw, type Play, type PlayInput } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import type { Queryable } from '@gp/outbox';
import type { BetRow } from './bets';
import type { Configs } from './configs';
import { unavailable } from './errors';
import type { RoundRow } from './rounds';

export interface StoredDraw extends PlanDraw { drawId: string }

/** After it was asked for in time, a stake may still be accepted for so long, although the time to decide is over. */
export const STAKE_WAIT_MS = 5_000;

/** A row of `round_actions`. */
export interface ActionRow {
  round_id: string;
  seq: number;
  seat: number;
  turn: number;
  hand: number;
  action: string;
  action_id: string;
  automatic: boolean;
  bet_id: string | null;
  requested_at: Date;
  at: Date;
  state_hash: string;
  prev_hash: string;
  hash: string;
}

export async function storedDraws(db: Queryable, roundId: string): Promise<StoredDraw[]> {
  return (await db.query('select purpose, draw_seq, value, draw_id from round_draws where round_id = $1 order by idx', [roundId])).rows.map((r) => ({ purpose: r.purpose, drawSeq: r.draw_seq, value: r.value, drawId: r.draw_id }));
}
export const placedBetOf = (b: Pick<BetRow, 'bet_id' | 'bet_type' | 'amount' | 'selection'>): PlacedBet<JsonObject> => ({ betId: b.bet_id, betType: b.bet_type, amount: BigInt(b.amount), selection: b.selection });
/** With whoever is paid for it, which only the platform has to know. */
export const paidBetOf = (b: Pick<BetRow, 'bet_id' | 'bet_type' | 'amount' | 'selection' | 'player_id' | 'currency'>): PaidBet<JsonObject> => ({ ...placedBetOf(b), payee: { player: b.player_id, currency: b.currency } });
/** As games see them. */
export const plainDraws = (draws: readonly StoredDraw[]): PlanDraw[] => draws.map(({ drawId: _d, ...d }) => d);

/** Covers everything that an action says, its place and its round. */
export const actionHashOf = (a: Omit<ActionRow, 'hash'>): string => fingerprint({
  roundId: a.round_id, seq: a.seq, seat: a.seat, turn: a.turn, hand: a.hand, action: a.action, actionId: a.action_id, automatic: a.automatic, betId: a.bet_id, requestedAt: a.requested_at.toISOString(), at: a.at.toISOString(),
  stateHash: a.state_hash, prevHash: a.prev_hash,
});

/** A round with decisions, as it stands. */
export interface LoadedPlay { game: AnyInteractive; input: PlayInput; bets: BetRow[]; actions: ActionRow[]; play: Play }

/** Reads a dealt round, or one about to be dealt, and works out its state. Throws GameContractError when the records do not fit the rules. */
export async function loadPlay(db: Queryable, configs: Configs, round: RoundRow): Promise<LoadedPlay> {
  const { game, config } = await configs.load(db, round.config_key, round.config_version);
  if (game.kind !== 'interactive' || round.shoe_round_id === null) throw unavailable('not a game with decisions', 'game_contract', false);
  const draws = await storedDraws(db, round.shoe_round_id);
  const { rows: [shoe] } = await db.query('select draw_plan from rounds where round_id = $1', [round.shoe_round_id]);
  const { rows: bets } = (await db.query('select * from bets where round_id = $1 and accepted_at is not null order by seq', [round.round_id])) as { rows: BetRow[] };
  const { rows: actions } = (await db.query('select * from round_actions where round_id = $1 order by seq', [round.round_id])) as { rows: ActionRow[] };
  const input: PlayInput = {
    roundId: round.round_id, config, plan: shoe.draw_plan, draws: draws.map(({ drawId: _d, ...d }) => d), start: round.shoe_start!,
    bets: bets.filter((b) => b.parent_bet_id === null).map(placedBetOf), extras: bets.filter((b) => b.parent_bet_id !== null).map(placedBetOf), actions: actions.map((a) => ({ seat: a.seat, action: a.action, betId: a.bet_id })),
  };
  return { game, input, bets, actions, play: foldPlay(game, input) };
}

export interface SeatClock {
  /** How many actions the seat has made. */
  turn: number;
  /** Until then the seat has to decide. */
  deadline: Date;
  /** The seat has let its time run out in this phase: what else there is to decide is decided for it at once. */
  away: boolean;
}

/**
 * The time of each seat that has bet, after the first `upTo` actions. It starts anew with every action of the seat and, for all, when a new
 * question is put: after the last answer about insurance.
 */
export function clocksOf(round: Pick<RoundRow, 'dealt_at' | 'decision_ms'>, p: Pick<LoadedPlay, 'game' | 'input' | 'actions'> & { play: Pick<Play, 'phases'> }, upTo = p.actions.length): Map<number, SeatClock> {
  const from = new Map(p.input.bets.map((b) => [p.game.seatOf(b), { turn: 0, since: round.dealt_at!, away: false }]));
  for (const [i, a] of p.actions.slice(0, upTo).entries()) {
    const own = from.get(a.seat);
    if (own) Object.assign(own, { turn: own.turn + 1, since: a.at, away: a.automatic });
    if (p.play.phases[i + 1] !== p.play.phases[i]) for (const c of from.values()) Object.assign(c, { since: a.at, away: false });
  }
  return new Map([...from].map(([seat, c]) => [seat, { turn: c.turn, away: c.away, deadline: new Date(c.since.getTime() + round.decision_ms!) }]));
}

/** What everybody may see. */
export function handViewOf(round: RoundRow, p: LoadedPlay): HandView {
  const clocks = clocksOf(round, p);
  const { phase, dealer, seats } = p.game.publicView(p.play.context, p.play.state);
  return {
    version: p.actions.length, phase, commitment: round.shoe_commitment!, dealer,
    seats: seats.map((s) => ({ ...s, turn: clocks.get(s.seat)!.turn, decideBy: p.play.waiting.includes(s.seat) ? clocks.get(s.seat)!.deadline.toISOString() : null })),
  };
}
