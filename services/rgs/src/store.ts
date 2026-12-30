import { withTx, type Pool, type PoolClient } from '@gp/db';
import type { Queryable } from '@gp/outbox';

/** The time is that of the database, the same for all instances. Tests replace the function to set the time. */
export type Clock = (databaseTime: Date) => Date;
export const databaseTime: Clock = (t) => t;
/** The time now, not that of the start of the transaction: read it after waiting for a lock. In whole milliseconds. */
export const readTime = async (db: Queryable, clock: Clock): Promise<Date> => clock((await db.query('select clock_timestamp() as now')).rows[0].now);

/** Longest pause inside a transaction before the database ends it, so that a frozen instance cannot keep a round locked. */
const IDLE_IN_TRANSACTION_MS = 10_000;

/** No call to another service may be made inside. */
export const transaction = <T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> => withTx(pool, async (c) => {
  await c.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [String(IDLE_IN_TRANSACTION_MS)]);
  return fn(c);
});

/** Holds others who ask for the same name off until the transaction ends. */
export const lockName = async (c: PoolClient, name: string): Promise<void> => { await c.query('select pg_advisory_xact_lock(hashtextextended($1, 727276))', [name]); };

export async function recordAction(c: PoolClient, at: Date, actor: string, action: string, target: string, detail: unknown): Promise<void> {
  await c.query('insert into operator_actions (at, actor, action, target, detail) values ($1,$2,$3,$4,$5::jsonb)', [at, actor, action, target, JSON.stringify(detail)]);
}
