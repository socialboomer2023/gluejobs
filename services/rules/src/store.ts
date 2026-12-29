import { withTx, type Pool, type PoolClient } from '@gp/db';
import type { Queryable } from '@gp/outbox';
import { unavailable } from './errors';
import type { Db } from './config';

/**
 * What time it is follows from the time of the database, which is the same for all instances: the clock of an instance that is
 * wrong must neither end a self-exclusion nor shorten a cooling-off period. Tests replace the function to set the time.
 */
export type Clock = (databaseTime: Date) => Date;
export const databaseTime: Clock = (t) => t;
/** The time now, not that of the start of the transaction. */
export const readTime = async (db: Db, clock: Clock): Promise<Date> => clock((await db.query('select clock_timestamp() as now')).rows[0].now);

/** Longest pause inside a transaction before the database ends it, so that a frozen instance cannot keep a player locked. */
const IDLE_IN_TRANSACTION_MS = 10_000;

export const transaction = <T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> => withTx(pool, async (c) => {
  await c.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [String(IDLE_IN_TRANSACTION_MS)]);
  return fn(c);
});

/**
 * Serialises everything that reads or changes the limits, counters and open authorizations of one player in one currency, until
 * the transaction ends. Take it first. Whoever locks several takes them in sorted order.
 */
export async function lockPlayer(c: Queryable, playerId: string, currency: string): Promise<void> {
  const lock = () => c.query('select 1 from player_state where player_id = $1 and currency = $2 for update', [playerId, currency]);
  if ((await lock()).rowCount) return;
  await c.query('insert into player_state (player_id, currency) values ($1, $2) on conflict do nothing', [playerId, currency]);
  await lock(); // whoever has inserted the row may still be at work
}

export interface Eligibility {
  status: 'active' | 'suspended' | 'blocked' | 'self_excluded';
  selfExcludedUntil: Date | null;
  jurisdiction: string;
  /** Null until the event with the level has arrived. */
  kycLevel: number | null;
}

/** What is known of a player. Refuses a player whose registration has not arrived: that is no verdict, it may come any moment. */
export async function readEligibility(c: Db, playerId: string, lock: '' | 'for update' = ''): Promise<Eligibility> {
  const { rows: [r] } = await c.query(`select status, self_excluded_until, jurisdiction, kyc_level from player_eligibility where player_id = $1 ${lock}`, [playerId]);
  if (!r || r.jurisdiction === null) throw unavailable('the player is not known yet', 'player_unknown');
  // A date beyond JavaScript's range, `infinity` included, is read as NaN or Infinity, which is after nothing. It must count as "for ever".
  const until: unknown = r.self_excluded_until;
  const time = until === null ? null : Number(until);
  return {
    status: r.status, jurisdiction: r.jurisdiction, kycLevel: r.kyc_level,
    selfExcludedUntil: time === null ? null : new Date(Number.isFinite(time) ? time : time === -Infinity ? 0 : 8.64e15),
  };
}
