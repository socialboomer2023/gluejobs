import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, WALLET_ID_RE, type RoundVoidReason } from '@gp/contracts';
import type { Configs } from './configs';
import { parseInput, refuse } from './errors';
import { lockRow, voidRound, type RoundRow } from './rounds';
import { readTime, recordAction, transaction, type Clock } from './store';

const Schema = z.object({ roundId: z.string().regex(WALLET_ID_RE), actor: z.string().trim().min(1).max(100), reason: z.string().trim().min(1).max(300) }).strict();
export type CallOffInput = z.input<typeof Schema>;
export interface CallOffReport { roundId: string; tableId: string; reportedBy: string; reportedAt: string }

const person = (actor: string): string => actor.trim().toLowerCase();

/**
 * The way out for a round that the engine can never finish and that nobody can void. One person reports it, which closes the table, and another
 * one confirms it, which returns the stakes. Both times it is looked at again whether it is so: a round that can be finished is never called
 * off, or this would be the way to choose between results.
 *
 * Locks the round, then the table, then whatever `after` needs, in the order of everybody else.
 */
export abstract class CallOff<R extends CallOffReport> {
  constructor(protected readonly o: { pool: Pool; configs: Configs; now: Clock }) {}

  /** Names in `operator_actions`, which the database looks for too. */
  protected abstract readonly names: { reported: string; confirmed: string; /** In the record of the table that was closed. */ tableDetail: string };
  protected abstract readonly voidReason: RoundVoidReason;
  /** Refuses a round for which this is not the way. */
  protected abstract assertHopeless(c: PoolClient, round: RoundRow, now: Date): Promise<void>;
  /** What an operator should see later about the round. */
  protected abstract facts(round: RoundRow): Record<string, unknown>;
  protected abstract toReport(round: RoundRow, by: { reportedBy: string; reportedAt: string }): R;
  /** In the same transaction, once the round is voided. */
  protected async after(_c: PoolClient, _round: RoundRow, _now: Date): Promise<void> { /* nothing */ }

  /** Closes the table and moves nothing else. A second report is answered with the first. */
  async report(input: CallOffInput): Promise<R> {
    const q = parseInput(Schema, input);
    return transaction(this.o.pool, async (c) => {
      const round = await this.round(c, q.roundId);
      const before = await this.reported(c, round);
      if (before) return before;
      const now = await readTime(c, this.o.now);
      await this.assertHopeless(c, round, now);
      await recordAction(c, now, q.actor, this.names.reported, round.round_id, { reason: q.reason, ...this.facts(round) });
      await this.close(c, round, now, q.actor);
      return (await this.reported(c, round))!;
    });
  }

  /** By somebody else. Voids the round; the stakes are then returned as in every voided round. */
  async confirm(input: CallOffInput): Promise<void> {
    const q = parseInput(Schema, input);
    await transaction(this.o.pool, async (c) => {
      const round = await this.round(c, q.roundId);
      if (round.void_reason === this.voidReason) return;
      const now = await readTime(c, this.o.now);
      await this.assertHopeless(c, round, now);
      const first = (await this.reported(c, round)) ?? refuse(ErrorCode.INVALID_STATE, 'somebody has to report it first', { reason: 'not_reported', roundId: q.roundId });
      if (person(first.reportedBy) === person(q.actor)) refuse(ErrorCode.FORBIDDEN, 'somebody else has to confirm this', { reason: 'second_person' });
      await recordAction(c, now, q.actor, this.names.confirmed, round.round_id, { reason: q.reason, ...this.facts(round), reportedBy: first.reportedBy });
      await this.close(c, round, now, q.actor);
      await voidRound(c, round, now, this.voidReason);
      await this.after(c, round, now);
    });
  }

  private async round(c: PoolClient, roundId: string): Promise<RoundRow> { return (await lockRow(c, roundId)) ?? refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId }); }

  private async reported(c: PoolClient, round: RoundRow): Promise<R | null> {
    const { rows: [r] } = await c.query('select actor, at from operator_actions where target = $1 and action = $2 order by id limit 1', [round.round_id, this.names.reported]);
    return r ? this.toReport(round, { reportedBy: r.actor, reportedAt: r.at.toISOString() }) : null;
  }

  /** Not paused: a paused table goes on by itself when a draw succeeds. */
  private async close(c: PoolClient, round: RoundRow, now: Date, actor: string): Promise<void> {
    const { rowCount } = await c.query(`update tables set status = 'closed' where table_id = $1 and status <> 'closed'`, [round.table_id]);
    if (rowCount) await recordAction(c, now, actor, 'table_updated', round.table_id, { status: 'closed', [this.names.tableDetail]: round.round_id });
  }
}
