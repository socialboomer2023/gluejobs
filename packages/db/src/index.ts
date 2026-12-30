import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { transientDbCause } from './errors';

export type { Pool, PoolClient } from 'pg';
export * from './errors';

// Return Postgres bigint (int8) as string so callers convert with BigInt(); never lose precision.
pg.types.setTypeParser(20, (v: string) => v);

export interface PoolOptions {
  /**
   * Told when idle connections are lost: at most once per `errorReportIntervalMs`, and never what the server said, only its code.
   * Default: console.error (message only). What it throws is ignored.
   */
  onError?: (err: Error) => void;
  /** Shortest time between two calls of `onError`, in ms. A failover ends every connection at once. Default 10 000. */
  errorReportIntervalMs?: number;
  /** Postgres `statement_timeout` for every connection, in ms (0 = none). Default 10 000. */
  statementTimeoutMs?: number;
  /** Postgres `lock_timeout` for every connection, in ms (0 = none). Default 5 000. */
  lockTimeoutMs?: number;
  /** How long to wait for a connection, whether new or from an exhausted pool, in ms (0 = forever). Default 5 000. */
  connectionTimeoutMs?: number;
  /**
   * How long the client waits for the answer to a query, in ms (default: no limit). Unlike the two server-side timeouts it
   * also ends the wait on a connection that has frozen without closing. Set it above `statementTimeoutMs`, so that the
   * server gives up first and the outcome is known. A relay and a consumer refuse a pool without it: see `createTransportPool`.
   */
  queryTimeoutMs?: number;
  /** Most connections. Default 10. All services together must stay below the server's limit. */
  max?: number;
}

export const DEFAULT_STATEMENT_TIMEOUT_MS = 10_000;
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
export const DEFAULT_CONNECTION_TIMEOUT_MS = 5_000;
export const DEFAULT_ERROR_REPORT_INTERVAL_MS = 10_000;

const timeoutMs = (value: number | undefined, fallback: number, name: string): number => {
  const ms = value ?? fallback;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 2_147_483_647) throw new Error(`${name} must be a non-negative integer number of milliseconds`);
  return ms;
};

/** Turns the errors of idle connections into short reports without the text of the server, and not more than one per interval. */
function lossReporter(tell: (err: Error) => void, intervalMs: number): (err: unknown) => void {
  let last = -Infinity;
  let silent = 0;
  return (err) => {
    if (performance.now() - last < intervalMs) { silent++; return; }
    const code = transientDbCause(err) ?? (typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code : undefined);
    const more = silent > 0 ? ` (${silent} more since the last report)` : '';
    last = performance.now();
    silent = 0;
    try { tell(Object.assign(new Error(`idle database connection lost: ${code ?? 'unknown cause'}${more}`), code === undefined ? {} : { code })); } catch { /* a broken logger must not end the process */ }
  };
}

/**
 * Creates a pool. The second argument is either just the idle-client error handler or a PoolOptions object.
 *
 * The server can end any connection (restart, failover, admin terminate). pg emits that as an 'error' event of the pool when the
 * connection is idle, and of the client when it is not. Either ends the process when nobody listens, so both always have a listener.
 *
 * The timeouts keep a request from staying in flight indefinitely behind a lock. They are per statement, not per
 * transaction: the wallet's `pendingGraceMs` must exceed the ledger's statement timeout, and its `recheckWindowMs` must
 * exceed the longest a whole ledger post can take (connection wait plus every statement of the transaction). Raise those
 * two whenever the ledger's timeouts are raised.
 *
 * TCP keepalive finds connections whose other end has vanished without closing them. It does not find a server that still
 * acknowledges packets but never answers: that needs `queryTimeoutMs`, which is off by default (`createTransportPool` sets it).
 */
export const createPool = (url: string, onErrorOrOptions: ((err: Error) => void) | PoolOptions = {}): pg.Pool => {
  const opts: PoolOptions = typeof onErrorOrOptions === 'function' ? { onError: onErrorOrOptions } : onErrorOrOptions;
  if (opts.max !== undefined && (!Number.isSafeInteger(opts.max) || opts.max < 1)) throw new Error('max must be a positive integer');
  const pool = new pg.Pool({
    connectionString: url,
    max: opts.max ?? 10,
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    // pg sends these as connection startup parameters, so they hold from the first statement on.
    statement_timeout: timeoutMs(opts.statementTimeoutMs, DEFAULT_STATEMENT_TIMEOUT_MS, 'statementTimeoutMs'),
    lock_timeout: timeoutMs(opts.lockTimeoutMs, DEFAULT_LOCK_TIMEOUT_MS, 'lockTimeoutMs'),
    connectionTimeoutMillis: timeoutMs(opts.connectionTimeoutMs, DEFAULT_CONNECTION_TIMEOUT_MS, 'connectionTimeoutMs'),
    ...(opts.queryTimeoutMs === undefined ? {} : { query_timeout: timeoutMs(opts.queryTimeoutMs, 0, 'queryTimeoutMs') }),
  });
  pool.on('error', lossReporter(opts.onError ?? ((err) => console.error('pg pool:', err.message)), timeoutMs(opts.errorReportIntervalMs, DEFAULT_ERROR_REPORT_INTERVAL_MS, 'errorReportIntervalMs')));
  watchClients(pool);
  return pool;
};

/** Above the statement timeout, so that the server normally gives up first and the outcome is known. */
export const DEFAULT_TRANSPORT_QUERY_TIMEOUT_MS = 15_000;

/** A pool for a relay or a consumer: like `createPool`, but always with a client-side query timeout (default 15 000 ms). */
export const createTransportPool = (url: string, opts: PoolOptions = {}): pg.Pool => {
  const queryTimeoutMs = opts.queryTimeoutMs ?? DEFAULT_TRANSPORT_QUERY_TIMEOUT_MS;
  if (queryTimeoutMs === 0) throw new Error('queryTimeoutMs must not be 0 for a transport pool');
  return createPool(url, { ...opts, queryTimeoutMs });
};

export class PoolConfigurationError extends Error {
  override name = 'PoolConfigurationError';
}

/** Throws unless the pool has a client-side query timeout. Without it, one connection that freezes without closing stops a loop for good. */
export function assertQueryTimeout(pool: pg.Pool, who: string): void {
  const ms = (pool.options as { query_timeout?: unknown } | undefined)?.query_timeout;
  if (!(typeof ms === 'number' && ms > 0)) {
    throw new PoolConfigurationError(`${who}: the pool has no query timeout, so a frozen connection would never be noticed; use createTransportPool, or createPool with queryTimeoutMs`);
  }
}

const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

/** What became of a connection: `error` is the first one that it has reported by itself, and from then on it cannot be used. */
interface Watch { error?: Error }
/** Kept on the objects themselves, so that it is also found through a proxy around them. */
const WATCH = Symbol('gp.watch');
type Watched = { [WATCH]?: Watch };

/**
 * Gives every connection that the pool opens from now on a listener for its whole life.
 *
 * pg-pool listens to a client only while it is idle. It takes its listener off when it hands the client over, and the caller can add
 * one only later, after its promise has resolved. When the server ends a connection just after a query (failover, admin terminate), the
 * end of that query and the message about the termination often arrive in one packet: the first gives the client to the next waiter, and
 * the second raises 'error' at once, while nobody listens. Node ends the process for that.
 */
function watchClients(pool: pg.Pool): void {
  if ((pool as Watched)[WATCH] || typeof (pool as { on?: unknown }).on !== 'function') return; // some tests use stand-ins for a pool
  (pool as Watched)[WATCH] = {};
  pool.on('connect', (client) => {
    const watch: Watch = {};
    (client as Watched)[WATCH] = watch;
    client.on('error', (err) => { watch.error ??= toError(err); });
  });
}

/**
 * Checks a client out for the duration of fn and always gives it back. Use this instead of `pool.connect()`.
 *
 * A connection can die at any moment, also while no query is running. That never raises an uncaught 'error' event (see
 * `watchClients`): later queries on the client reject, and the dead client is destroyed instead of returned to the pool. fn can also
 * call `discard` when it leaves the connection in an unknown state.
 */
export async function withClient<T>(pool: pg.Pool, fn: (client: pg.PoolClient, discard: (err: unknown) => void) => Promise<T>): Promise<T> {
  watchClients(pool);
  const client = await pool.connect();
  let broken: Error | undefined;
  const discard = (err: unknown): void => { broken ??= toError(err); };
  // Without a watch: a stand-in, or a connection that is older than the first use of withClient on a pool from elsewhere.
  const watch = (client as Watched)[WATCH];
  if (!watch) client.on('error', discard);
  try {
    return await fn(client, discard);
  } finally {
    broken ??= watch?.error;
    if (broken) {
      client.release(broken); // destroyed; the listener stays for any error its teardown still emits
    } else {
      client.release();
      if (!watch) client.removeListener('error', discard);
    }
  }
}

/** The transaction was not committed although nothing threw: a failed statement was caught inside it, and Postgres rolled it back. */
export class TransactionAbortedError extends Error {
  override name = 'TransactionAbortedError';
  constructor() {
    super('the transaction was rolled back instead of committed: a failed statement was caught inside it');
  }
}

/**
 * Runs fn in a transaction. Throws unless the transaction was committed: after a failed statement that fn has caught, Postgres
 * answers COMMIT with ROLLBACK and no error, and everything written would be gone without notice.
 */
export async function withTx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return withClient(pool, async (client, discard) => {
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      const committed = await client.query('COMMIT');
      if (committed?.command === 'ROLLBACK') throw new TransactionAbortedError(); // `?.`: some tests use stand-ins for a client
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(discard); // the original error is what the caller needs
      throw err;
    }
  });
}

export interface MigrationSource {
  /** Label stored with each applied file, so two sources may reuse file names. */
  name: string;
  dir: string;
}

const MIGRATION_LOCK_KEY = 727274;
const unlimited = (text: string, values?: unknown[]) => ({ text, values, query_timeout: 2_147_483_647 }); // pg takes 0 for "not set"

/**
 * Safe under concurrent runs (e.g. several service replicas booting): a session-level advisory lock serialises them.
 * The pool's service timeouts are lifted here: waiting for another replica and running a long migration are both normal.
 * That includes the client-side query timeout. `lock_timeout` stays in force inside each migration, so DDL cannot queue behind live traffic indefinitely.
 */
export async function migrate(pool: pg.Pool, sources: MigrationSource[]): Promise<string[]> {
  return withClient(pool, async (lock, discard) => {
    try {
      await lock.query('set statement_timeout = 0; set lock_timeout = 0');
      await lock.query(unlimited('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]));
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
            await c.query(unlimited(readFileSync(join(source.dir, file), 'utf8')));
            await c.query('insert into schema_migrations(name) values ($1)', [key]);
          });
          applied.push(key);
        }
      }
      return applied;
    } finally {
      try {
        await lock.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
        await lock.query('reset statement_timeout; reset lock_timeout'); // back to the pool's own values
      } catch (e) {
        discard(e); // destroying the connection also releases the session lock
      }
    }
  });
}

export interface TestDatabase {
  pool: pg.Pool;
  url: string;
  /** Ends the pool and drops the database. Also works when a failed test still holds a connection. May be called again. */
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
    const pool = createTransportPool(url.toString(), { onError: () => undefined });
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
        if (!pool.ending) {
          let timer: NodeJS.Timeout | undefined;
          // end() waits for every checked-out client, which a failed test may never give back.
          await Promise.race([pool.end(), new Promise<void>((ok) => { timer = setTimeout(ok, 5000); })]);
          clearTimeout(timer);
        }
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
