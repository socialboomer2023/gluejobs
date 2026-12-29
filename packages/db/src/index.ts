import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

export type { Pool, PoolClient } from 'pg';

// Return Postgres bigint (int8) as string so callers convert with BigInt(); never lose precision.
pg.types.setTypeParser(20, (v: string) => v);

/**
 * An idle client can be killed by the server (restart, failover, admin terminate). pg emits that as a pool
 * 'error' event, which crashes the process when nobody listens, so always attach a handler.
 */
export const createPool = (url: string, onError: (err: Error) => void = (err) => console.error('pg pool idle client error:', err.message)): pg.Pool => {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  pool.on('error', onError);
  return pool;
};

export async function withTx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let destroy: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      // Connection is in an unknown state: have pg destroy it instead of returning it to the pool.
      destroy = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
    }
    throw err;
  } finally {
    if (destroy) client.release(destroy);
    else client.release();
  }
}

export interface MigrationSource {
  /** Label stored with each applied file, so two sources may reuse file names. */
  name: string;
  dir: string;
}

const MIGRATION_LOCK_KEY = 727274;

/** Safe under concurrent runs (e.g. several service replicas booting): a session-level advisory lock serialises them. */
export async function migrate(pool: pg.Pool, sources: MigrationSource[]): Promise<string[]> {
  const lock = await pool.connect();
  try {
    await lock.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await lock.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const applied: string[] = [];
    for (const source of sources) {
      const files = readdirSync(source.dir).filter((f) => f.endsWith('.sql')).sort();
      for (const file of files) {
        const key = `${source.name}/${file}`;
        const done = await lock.query('select 1 from schema_migrations where name = $1', [key]);
        if (done.rowCount) continue;
        await withTx(pool, async (c) => {
          await c.query(readFileSync(join(source.dir, file), 'utf8'));
          await c.query('insert into schema_migrations(name) values ($1)', [key]);
        });
        applied.push(key);
      }
    }
    return applied;
  } finally {
    let unlockErr: Error | undefined;
    try {
      await lock.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
    } catch (e) {
      unlockErr = e instanceof Error ? e : new Error(String(e));
    }
    // If unlock failed, destroy the connection: that also releases the session lock.
    lock.release(unlockErr);
  }
}

export interface TestDatabase {
  pool: pg.Pool;
  url: string;
  drop(): Promise<void>;
}

/** Creates an isolated, migrated database for one test file. Needs TEST_DATABASE_ADMIN_URL (default: local docker-compose). */
export async function createTestDatabase(label: string, sources: MigrationSource[]): Promise<TestDatabase> {
  if (!/^[a-z0-9_]+$/.test(label)) throw new Error(`invalid test database label "${label}": must match ^[a-z0-9_]+$`);
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const name = `gp_${label}_${randomBytes(4).toString('hex')}`;
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
    // drop() uses (force), which can terminate idle backends while the pool is closing; that late FATAL is expected.
    const pool = createPool(url.toString(), () => undefined);
    try {
      await migrate(pool, sources);
    } catch (err) {
      await pool.end().catch(() => undefined);
      await admin.query(`drop database if exists ${name} with (force)`).catch(() => undefined);
      throw err;
    }
    return {
      pool,
      url: url.toString(),
      async drop() {
        await pool.end();
        const a = new pg.Client({ connectionString: adminUrl });
        await a.connect();
        try {
          await a.query(`drop database if exists ${name} with (force)`);
        } finally {
          await a.end();
        }
      },
    };
  } finally {
    await admin.end();
  }
}
