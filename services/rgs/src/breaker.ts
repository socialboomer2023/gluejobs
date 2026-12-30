import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from '@gp/db';
import { planOf } from '@gp/game-sdk';
import type { Queryable } from '@gp/outbox';
import { VirtualProvider } from '@gp/rng-client';
import type { Metric } from './advance';
import type { Configs } from './configs';
import { unavailable, type Guard } from './errors';
import type { RngPort, RoundRow } from './rounds';
import { readTime, recordAction, transaction, type Clock } from './store';
import { toTable, type Table } from './tables';

/** Who has paused or resumed a table, in `operator_actions`. */
const ACTOR = 'rgs';
export const RESUME = 'draw_failures = 0, paused_at = null, next_probe_at = null';

export interface BreakerDeps {
  pool: Pool;
  configs: Configs;
  rng: RngPort;
  guard: Guard;
  now: Clock;
  metric: (m: Metric) => void;
  /** So many rounds in a row that could not be drawn pause a table. */
  threshold: number;
  probeIntervalMs: number;
}

/**
 * Stops a table that opens round after round although none can be drawn, so that players do not bet for nothing, and starts it again
 * when a draw succeeds: that of a round still running, or that of a probe, which has a round id of its own and no bets.
 *
 * `failed` and `succeeded` run in the transaction of the round, which is locked before the table. Nobody locks them the other way
 * round: opening locks the table and then only a round that nobody else knows.
 */
export class DrawBreaker {
  constructor(private readonly o: BreakerDeps) {}

  /** A round of the table was voided because it could not be drawn. True: the table is paused now, tell somebody with `alarm`. */
  async failed(c: PoolClient, round: RoundRow, now: Date): Promise<boolean> {
    const { rows: [t] } = await c.query('update tables set draw_failures = draw_failures + 1 where table_id = $1 returning draw_failures, paused_at', [round.table_id]);
    if (t.paused_at !== null || t.draw_failures < this.o.threshold) return false;
    await c.query('update tables set paused_at = $2, next_probe_at = $3 where table_id = $1', [round.table_id, now, new Date(now.getTime() + this.o.probeIntervalMs)]);
    await recordAction(c, now, ACTOR, 'table_paused', round.table_id, { failures: t.draw_failures });
    return true;
  }

  alarm(round: RoundRow): void {
    this.o.guard.report('tablePaused', unavailable(`${this.o.threshold} rounds in a row could not be drawn: the table opens no more until a probe succeeds`, 'draw_breaker', false), { tableId: round.table_id });
    this.o.metric({ name: 'table_paused', value: 1, labels: { tableId: round.table_id, gameId: round.game_id } });
  }

  /** The table can be drawn. True: it was paused and goes on. */
  async succeeded(c: PoolClient, tableId: string, now: Date): Promise<boolean> {
    // The first statement takes no lock: almost always there is nothing to do.
    if (!(await c.query('select 1 from tables where table_id = $1 and draw_failures > 0', [tableId])).rowCount) return false;
    const { rows: [t] } = await c.query('select paused_at from tables where table_id = $1 for update', [tableId]);
    await c.query(`update tables set ${RESUME} where table_id = $1`, [tableId]);
    if (t.paused_at === null) return false;
    await recordAction(c, now, ACTOR, 'table_resumed', tableId, {});
    return true;
  }

  resumed(tableId: string, gameId: string): void { this.o.metric({ name: 'table_paused', value: 0, labels: { tableId, gameId } }); }

  async paused(db: Queryable): Promise<number> { return Number((await db.query('select count(*) as n from tables where paused_at is not null')).rows[0].n); }

  /** Tries a draw for every paused table whose time has come. Returns how many of them go on. */
  async probeDue(signal?: AbortSignal): Promise<number> {
    const now = await readTime(this.o.pool, this.o.now);
    const { rows } = await this.o.pool.query(
      `update tables set next_probe_at = $2 where table_id in (select table_id from tables where paused_at is not null and next_probe_at <= $1 and status = 'open' for update skip locked) returning *`,
      [now, new Date(now.getTime() + this.o.probeIntervalMs)],
    );
    let resumed = 0;
    for (const table of rows.map(toTable)) {
      if (signal?.aborted) break;
      try {
        await this.probe(table, now);
        if (await transaction(this.o.pool, async (c) => this.succeeded(c, table.tableId, await readTime(c, this.o.now)))) { resumed++; this.resumed(table.tableId, table.gameId); }
      } catch (e) { this.o.guard.report('probe', e, { tableId: table.tableId }); }
    }
    return resumed;
  }

  /** Everything that a round of the table asks of the RNG service, for a round id that nobody can bet on. */
  private async probe(table: Table, now: Date): Promise<void> {
    const { rng, configs, pool } = this.o;
    const conf = await configs.resolve(pool, table.configKey, now);
    const roundId = `probe-${randomUUID()}`;
    await rng.hold(roundId);
    if (table.drawMode === 'fair') { await rng.commit(roundId); await rng.setClientSeed(roundId, 'probe'); }
    await rng.release(roundId);
    await new VirtualProvider(rng, table.drawMode).getResults(roundId, planOf(conf.game, roundId, conf.config).map((p) => p.spec));
  }
}
