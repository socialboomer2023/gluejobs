import type { PoolClient } from '@gp/db';
import { ErrorCode } from '@gp/contracts';
import { CallOff, type CallOffReport } from './calloff';
import { refuse, toRgsError } from './errors';
import type { RoundRow } from './rounds';

/** How long the engine tries by itself before people may call a round off. */
const deadlineOf = (r: RoundRow): number => (r.stage_due_at === null ? r.draw_deadline_at!.getTime() : r.stage_due_at.getTime() + r.draw_deadline_ms);

/**
 * For a round of a game with a second stage that has been drawn, at least in part, and cannot be finished: the RNG service does not come back
 * with the draws of the bonus, or what is stored was changed. The engine never voids it by itself, because the first result is public. Call
 * `RgsService.reportStuck` and `confirmStuck`, which let the engine try once more before each step.
 */
export class StuckRounds extends CallOff<CallOffReport> {
  protected readonly names = { reported: 'stuck_round_reported', confirmed: 'stuck_round_confirmed', tableDetail: 'stuckRound' };
  protected readonly voidReason = 'cannot_finish' as const;
  protected facts(round: RoundRow) { return { state: round.state, known: round.stage?.results ?? null }; }
  protected toReport(round: RoundRow, by: { reportedBy: string; reportedAt: string }): CallOffReport { return { roundId: round.round_id, tableId: round.table_id, ...by }; }

  protected async assertHopeless(c: PoolClient, round: RoundRow, now: Date): Promise<void> {
    const waiting = round.state === 'BONUS' || (round.state === 'DRAWING' && this.o.configs.hasSecondStage(round) && ((await c.query('select 1 from round_draws where round_id = $1 limit 1', [round.round_id])).rowCount ?? 0) > 0);
    if (!waiting) refuse(ErrorCode.INVALID_STATE, 'this is not a round that was drawn and waits to be finished', { reason: 'not_stuck', roundId: round.round_id, state: round.state });
    if (now.getTime() < deadlineOf(round)) refuse(ErrorCode.INVALID_STATE, 'the engine is still trying', { reason: 'too_early', roundId: round.round_id, notBefore: new Date(deadlineOf(round)).toISOString() });
    // Another build may be able to finish it. A damaged configuration is no reason to refuse: with it nobody can.
    try { await this.o.configs.load(c, round.config_key, round.config_version, true); } catch (e) { if (toRgsError(e).detail.cause !== 'invalid_configuration') throw e; }
  }
}
