import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

export type { Pool, PoolClient } from 'pg';

// Return Postgres bigint (int8) as string so callers convert with BigInt(); never lose precision.
pg.types.setTypeParser(20, (v: string) => v);

export interface PoolOptions {
  /** Receives errors of idle pooled clients. Default: console.error (message only). */
  onError?: (err: Error) => void;
  /** Postgres `statement_timeout` for every connection, in ms (0 = none). Default 10 000. */
  statementTimeoutMs?: number;
  /** Postgres `lock_timeout` for every connection, in ms (0 = none). Default 5 000. */
  lockTimeoutMs?: number;
  /** How long to wait for a connection, whether new or from an exhausted pool, in ms (0 = forever). Default 5 000. */
  connectionTimeoutMs?: number;
}

export const DEFAULT_STATEMENT_TIMEOUT_MS = 10_000;
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
export const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;

const timeoutMs = (value: number | undefined, fallback: number, name: string): number => {
  const ms = value ?? fallback;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 2_147_483_647) throw new Error(`${name} must be a non-negative integer number of milliseconds`);
  return ms;
};

/**
 * Creates a pool. The second argument is either just the idle-client error handler or a PoolOptions object.
 *
 * An idle client can be killed by the server (restart, failover, admin terminate). pg emits that as a pool
 * 'error' event, which crashes the process when nobody listens, so a handler is always attached.
 *
 * The timeouts keep a request from staying in flight indefinitely behind a lock. They are per statement, not per
 * transaction: the wallet's `pendingGraceMs` must exceed the ledger's statement timeout, and its `recheckWindowMs` must
 * exceed the longest a whole ledger post can take (connection wait plus every statement of the transaction). Raise those
 * two whenever the ledger's timeouts are raised.
 */
export const createPool = (url: string, onErrorOrOptions: ((err: Error) => void) | PoolOptions = {}): pg.Pool => {
  const opts: PoolOptions = typeof onErrorOrOptions === 'function' ? { onError: onErrorOrOptions } : onErrorOrOptions;
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    // pg sends these as connection startup parameters, so they hold from the first statement on.
    statement_timeout: timeoutMs(opts.statementTimeoutMs, DEFAULT_STATEMENT_TIMEOUT_MS, 'statementTimeoutMs'),
    lock_timeout: timeoutMs(opts.lockTimeoutMs, DEFAULT_LOCK_TIMEOUT_MS, 'lockTimeoutMs'),
    connectionTimeoutMillis: timeoutMs(opts.connectionTimeoutMs, DEFAULT_CONNECTION_TIMEOUT_MS, 'connectionTimeoutMs'),
  });
  pool.on('error', opts.onError ?? ((err) => console.error('pg pool idle client error:', err.message)));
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

/**
 * Safe under concurrent runs (e.g. several service replicas booting): a session-level advisory lock serialises them.
 * The pool's service timeouts are lifted here: waiting for another replica and running a long migration are both normal.
 * `lock_timeout` stays in force inside each migration, so DDL cannot queue behind live traffic indefinitely.
 */
export async function migrate(pool: pg.Pool, sources: MigrationSource[]): Promise<string[]> {
  const lock = await pool.connect();
  try {
    await lock.query('set statement_timeout = 0; set lock_timeout = 0');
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
          await c.query('set local statement_timeout = 0');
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
      await lock.query('reset statement_timeout; reset lock_timeout'); // back to the pool's own values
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
