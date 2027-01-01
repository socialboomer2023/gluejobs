import type { PoolClient } from '@gp/db';
import { ErrorCode, validateDrawValue } from '@gp/contracts';
import type { PlannedDraw } from '@gp/game-sdk';
import { CallOff, type CallOffInput, type CallOffReport } from './calloff';
import { refuse } from './errors';
import { storedDraws } from './play';
import { finishShoe, goesOnWithShoe, type RoundRow } from './rounds';

export type DamageInput = CallOffInput;
export interface DamageReport extends CallOffReport { shoeRoundId: string }

/** For a round whose stored shoe is not the one that was committed to. The engine never deals it, and the table would wait for ever. Calling it off ends the shoe. */
export class DamagedShoes extends CallOff<DamageReport> {
  protected readonly names = { reported: 'damaged_shoe_reported', confirmed: 'damaged_shoe_confirmed', tableDetail: 'damagedShoeOf' };
  protected readonly voidReason = 'shoe_damaged' as const;
  protected facts(round: RoundRow) { return { shoeRoundId: round.shoe_round_id }; }
  protected toReport(round: RoundRow, by: { reportedBy: string; reportedAt: string }): DamageReport { return { roundId: round.round_id, tableId: round.table_id, shoeRoundId: round.shoe_round_id!, ...by }; }

  protected override async after(c: PoolClient, round: RoundRow, now: Date): Promise<void> {
    const { rows: [shoe] } = await c.query('select shoe_finished_at from rounds where round_id = $1 for update', [round.shoe_round_id]);
    if (shoe.shoe_finished_at === null) await finishShoe(c, round.shoe_round_id!, now);
  }

  protected async assertHopeless(c: PoolClient, round: RoundRow): Promise<void> {
    if (!goesOnWithShoe(round) || (round.state !== 'DRAWING' && round.state !== 'DEALING')) refuse(ErrorCode.INVALID_STATE, 'this is not a round that waits for the cards of a shoe', { reason: 'not_being_dealt', roundId: round.round_id, state: round.state });
    const { game } = await this.o.configs.load(c, round.config_key, round.config_version); // a build that lacks the game cannot tell
    const { rows: [shoe] } = (await c.query('select draw_plan from rounds where round_id = $1', [round.shoe_round_id])) as { rows: { draw_plan: PlannedDraw[] }[] };
    const draws = await storedDraws(c, round.shoe_round_id!);
    const planned = draws.length > 0 && draws.length === shoe!.draw_plan.length && shoe!.draw_plan.every((p, i) => draws[i]!.purpose === p.spec.purpose && draws[i]!.drawSeq === p.drawSeq && validateDrawValue(p.spec, draws[i]!.value));
    if (planned && (game.kind === 'interactive' ? game : game.shoe!).commitment(draws) === round.shoe_commitment) refuse(ErrorCode.INVALID_STATE, 'the shoe is the one that was committed to: the round can be dealt', { reason: 'shoe_intact', roundId: round.round_id });
  }
}
