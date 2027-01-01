import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, WALLET_ID_RE, validateDrawValue } from '@gp/contracts';
import type { PlannedDraw } from '@gp/game-sdk';
import type { Configs } from './configs';
import { parseInput, refuse } from './errors';
import { storedDraws } from './play';
import { finishShoe, goesOnWithShoe, lockRow, voidRound, type RoundRow } from './rounds';
import { readTime, recordAction, transaction, type Clock } from './store';

const Schema = z.object({ roundId: z.string().regex(WALLET_ID_RE), actor: z.string().trim().min(1).max(100), reason: z.string().trim().min(1).max(300) }).strict();
export type DamageInput = z.input<typeof Schema>;
export interface DamageReport { roundId: string; tableId: string; shoeRoundId: string; reportedBy: string; reportedAt: string }

const REPORTED = 'damaged_shoe_reported';
const person = (actor: string): string => actor.trim().toLowerCase();

/**
 * The way out for a round whose stored shoe is not the one that was committed to. The engine never deals it, nobody else can void it, and the
 * table would wait for ever. One person reports it, which closes the table, and another one confirms it, which returns the stakes.
 *
 * Both times the shoe is looked at again: a round that can be dealt is never called off, or this would be the way to choose between results.
 * Locks the round, then the table, then the shoe, in the order of everybody else.
 */
export class DamagedShoes {
  constructor(private readonly o: { pool: Pool; configs: Configs; now: Clock }) {}

  /** Closes the table and moves nothing else. A second report is answered with the first. */
  async report(input: DamageInput): Promise<DamageReport> {
    const q = parseInput(Schema, input);
    return transaction(this.o.pool, async (c) => {
      const round = await this.round(c, q.roundId);
      const before = await this.reported(c, round);
      if (before) return before;
      await this.assertDamaged(c, round);
      const now = await readTime(c, this.o.now);
      await recordAction(c, now, q.actor, REPORTED, round.round_id, { reason: q.reason, shoeRoundId: round.shoe_round_id });
      await this.close(c, round, now, q.actor);
      return (await this.reported(c, round))!;
    });
  }

  /** By somebody else. Voids the round and ends the shoe; the stakes are then returned as in every voided round. */
  async confirm(input: DamageInput): Promise<void> {
    const q = parseInput(Schema, input);
    await transaction(this.o.pool, async (c) => {
      const round = await this.round(c, q.roundId);
      if (round.void_reason === 'shoe_damaged') return;
      await this.assertDamaged(c, round);
      const first = (await this.reported(c, round)) ?? refuse(ErrorCode.INVALID_STATE, 'somebody has to report the damage first', { reason: 'not_reported', roundId: q.roundId });
      if (person(first.reportedBy) === person(q.actor)) refuse(ErrorCode.FORBIDDEN, 'somebody else has to confirm this', { reason: 'second_person' });
      const now = await readTime(c, this.o.now);
      await recordAction(c, now, q.actor, 'damaged_shoe_confirmed', round.round_id, { reason: q.reason, shoeRoundId: round.shoe_round_id, reportedBy: first.reportedBy });
      await this.close(c, round, now, q.actor);
      await voidRound(c, round, now, 'shoe_damaged');
      const { rows: [shoe] } = await c.query('select shoe_finished_at from rounds where round_id = $1 for update', [round.shoe_round_id]);
      if (shoe.shoe_finished_at === null) await finishShoe(c, round.shoe_round_id!, now);
    });
  }

  private async round(c: PoolClient, roundId: string): Promise<RoundRow> { return (await lockRow(c, roundId)) ?? refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId }); }

  private async reported(c: PoolClient, round: RoundRow): Promise<DamageReport | null> {
    const { rows: [r] } = await c.query('select actor, at from operator_actions where target = $1 and action = $2 order by id limit 1', [round.round_id, REPORTED]);
    return r ? { roundId: round.round_id, tableId: round.table_id, shoeRoundId: round.shoe_round_id!, reportedBy: r.actor, reportedAt: r.at.toISOString() } : null;
  }

  /** Not paused: a paused table goes on by itself when a draw succeeds. */
  private async close(c: PoolClient, round: RoundRow, now: Date, actor: string): Promise<void> {
    const { rowCount } = await c.query(`update tables set status = 'closed' where table_id = $1 and status <> 'closed'`, [round.table_id]);
    if (rowCount) await recordAction(c, now, actor, 'table_updated', round.table_id, { status: 'closed', damagedShoeOf: round.round_id });
  }

  private async assertDamaged(c: PoolClient, round: RoundRow): Promise<void> {
    if (!goesOnWithShoe(round) || (round.state !== 'DRAWING' && round.state !== 'DEALING')) refuse(ErrorCode.INVALID_STATE, 'this is not a round that waits for the cards of a shoe', { reason: 'not_being_dealt', roundId: round.round_id, state: round.state });
    const { game } = await this.o.configs.load(c, round.config_key, round.config_version); // a build that lacks the game cannot tell
    const { rows: [shoe] } = (await c.query('select draw_plan from rounds where round_id = $1', [round.shoe_round_id])) as { rows: { draw_plan: PlannedDraw[] }[] };
    const draws = await storedDraws(c, round.shoe_round_id!);
    const planned = draws.length > 0 && draws.length === shoe!.draw_plan.length && shoe!.draw_plan.every((p, i) => draws[i]!.purpose === p.spec.purpose && draws[i]!.drawSeq === p.drawSeq && validateDrawValue(p.spec, draws[i]!.value));
    if (planned && (game.kind === 'interactive' ? game : game.shoe!).commitment(draws) === round.shoe_commitment) refuse(ErrorCode.INVALID_STATE, 'the shoe is the one that was committed to: the round can be dealt', { reason: 'shoe_intact', roundId: round.round_id });
  }
}
