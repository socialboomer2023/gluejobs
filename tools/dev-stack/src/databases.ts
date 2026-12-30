import { createTransportPool, type Pool } from '@gp/db';
import { ALL_DATABASES } from './local-env';

const withAdmin = async <T>(adminUrl: string, fn: (pool: Pool) => Promise<T>): Promise<T> => {
  const pool = createTransportPool(adminUrl, { max: 1, onError: () => undefined });
  try { return await fn(pool); } finally { await pool.end(); }
};
const existing = async (pool: Pool): Promise<Set<string>> => new Set((await pool.query('select datname from pg_database where datname = any($1)', [ALL_DATABASES])).rows.map((r) => r.datname));

/** Creates the databases that are not there. Returns their names. */
export const createDatabases = (adminUrl: string): Promise<string[]> => withAdmin(adminUrl, async (pool) => {
  const there = await existing(pool);
  const missing = ALL_DATABASES.filter((d) => !there.has(d));
  for (const d of missing) await pool.query(`create database ${d}`);
  return missing;
});

/** Drops exactly the databases of the development stack, by name. */
export const dropDatabases = (adminUrl: string): Promise<string[]> => withAdmin(adminUrl, async (pool) => {
  const there = [...(await existing(pool))].sort();
  for (const d of there) await pool.query(`drop database ${d} with (force)`);
  return there;
});

/**
 * The memory broker has forgotten everything that was published before this start, also what no consumer had read yet. So everything is
 * published again; consumers know what they have processed. Only rounds and hands from before the last minutes are left out: nobody waits for them.
 */
export async function publishAgain(url: string): Promise<number> {
  return withAdmin(url, async (pool) => {
    if (!(await pool.query(`select to_regclass('outbox') is not null as there`)).rows[0].there) return 0;
    return (await pool.query(`update outbox set published_at = null where published_at is not null and ((topic not like 'rgs.round.%' and topic not like 'rgs.hand.%') or created_at > now() - interval '10 minutes')`)).rowCount ?? 0;
  });
}
