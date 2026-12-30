import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import pg from 'pg';
import { PoolConfigurationError, TransactionAbortedError, assertQueryTimeout, createPool, createTransportPool, createTestDatabase, migrate, transientDbCause, withClient, withTx, type TestDatabase } from './index';
import { freezableProxy } from './testing';

const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

const tempDirs: string[] = [];
/** A directory that is gone when the tests of this file have ended. */
const tempDir = (prefix: string): string => { const dir = mkdtempSync(join(tmpdir(), prefix)); tempDirs.push(dir); return dir; };
afterAll(() => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true }); });

const migrationDir = tempDir('gp-mig-');
writeFileSync(join(migrationDir, '001_a.sql'), 'create table a (id int primary key);');
writeFileSync(join(migrationDir, '002_b.sql'), 'create table b (id int primary key);');
writeFileSync(join(migrationDir, '003_c.sql'), 'create table c (id int primary key);');
const sources = [{ name: 'test', dir: migrationDir }];

async function withFreshDb(fn: (pool: pg.Pool) => Promise<void>): Promise<void> {
  const name = `gp_fresh_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString(), () => undefined);
  try {
    await fn(pool);
  } finally {
    await pool.end();
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  }
}

describe('migrate', () => {
  it('returns [] when run a second time', async () => {
    await withFreshDb(async (pool) => {
      expect(await migrate(pool, sources)).toHaveLength(3);
      expect(await migrate(pool, sources)).toEqual([]);
    });
  });

  it('applies each file exactly once under concurrent runs', async () => {
    await withFreshDb(async (pool) => {
      await Promise.all([migrate(pool, sources), migrate(pool, sources)]);
      const { rows } = await pool.query('select count(*)::int as n from schema_migrations');
      expect(rows[0].n).toBe(3);
    });
  });
});

const settings = async (pool: pg.Pool) => {
  const { rows } = await pool.query("select current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock");
  return rows[0];
};

describe('createPool timeouts', () => {
  const withPool = async (pool: pg.Pool, fn: (pool: pg.Pool) => Promise<void>) => { try { await fn(pool); } finally { await pool.end(); } };

  it('bounds statements and lock waits by default, with or without an onError argument', async () => {
    await withPool(createPool(adminUrl), async (p) => expect(await settings(p)).toEqual({ statement: '10s', lock: '5s' }));
    await withPool(createPool(adminUrl, () => undefined), async (p) => expect(await settings(p)).toEqual({ statement: '10s', lock: '5s' }));
  });

  it('keeps connections alive, so that a vanished peer is noticed', async () => {
    await withPool(createPool(adminUrl), async (p) => expect(p.options).toMatchObject({ keepAlive: true, keepAliveInitialDelayMillis: 30_000 }));
  });

  it('accepts overrides', async () => {
    await withPool(createPool(adminUrl, { statementTimeoutMs: 200, lockTimeoutMs: 100, connectionTimeoutMs: 4321 }), async (p) => {
      expect(await settings(p)).toEqual({ statement: '200ms', lock: '100ms' });
      expect(p.options.connectionTimeoutMillis).toBe(4321);
      await expect(p.query('select pg_sleep(5)')).rejects.toMatchObject({ code: '57014' });
    });
    expect(() => createPool(adminUrl, { statementTimeoutMs: -1 })).toThrow(/statementTimeoutMs/);
    expect(() => createPool(adminUrl, { lockTimeoutMs: 1.5 })).toThrow(/lockTimeoutMs/);
  });

  it('gives up on a held lock', async () => {
    await withFreshDb(async (pool) => {
      await pool.query('create table t (id int); insert into t values (1)');
      const holder = await pool.connect();
      const short = createPool(pool.options.connectionString!, { onError: () => undefined, lockTimeoutMs: 100 });
      try {
        await holder.query('begin; select * from t for update');
        await expect(short.query('select * from t for update')).rejects.toMatchObject({ code: '55P03' });
      } finally {
        await holder.query('rollback');
        holder.release();
        await short.end();
      }
    });
  });

  it('does not apply the service timeouts to migrations, and restores them afterwards', async () => {
    await withFreshDb(async (pool) => {
      const dir = tempDir('gp-slow-');
      writeFileSync(join(dir, '001.sql'), 'select pg_sleep(0.5);');
      const short = createPool(pool.options.connectionString!, { onError: () => undefined, statementTimeoutMs: 200, lockTimeoutMs: 100 });
      try {
        // The second run waits on the advisory lock for longer than both timeouts.
        const runs = await Promise.all([migrate(short, [{ name: 'slow', dir }]), migrate(short, [{ name: 'slow', dir }])]);
        expect(runs.flat()).toEqual(['slow/001.sql']);
        const checks = await Promise.all(Array.from({ length: 4 }, () => settings(short)));
        for (const c of checks) expect(c).toEqual({ statement: '200ms', lock: '100ms' });
      } finally { await short.end(); }
    });
  });
});

describe('queryTimeoutMs', () => {
  it('fails the query on a connection that froze without closing, and replaces the connection', async () => {
    const proxy = await freezableProxy(adminUrl);
    const pool = createPool(proxy.url, { onError: () => undefined, queryTimeoutMs: 300 });
    try {
      await pool.query('select 1');
      proxy.freeze();
      await expect(withTx(pool, (c) => c.query('select 1'))).rejects.toThrow('Query read timeout');
      expect((await pool.query('select 2 as n')).rows[0].n).toBe(2);
    } finally {
      await pool.end();
      await proxy.close();
    }
  });

  it('is off by default and must be a valid number', () => {
    const pool = createPool(adminUrl);
    expect((pool as any).options.query_timeout).toBeUndefined();
    expect(() => createPool(adminUrl, { queryTimeoutMs: -1 })).toThrow('queryTimeoutMs');
  });
});

describe('createTransportPool', () => {
  it('always has a client-side query timeout, by default above the statement timeout', async () => {
    const pools = [createTransportPool(adminUrl), createTransportPool(adminUrl, { queryTimeoutMs: 20_000, lockTimeoutMs: 100 })];
    expect(pools.map((p) => (p as any).options.query_timeout)).toEqual([15_000, 20_000]);
    expect(await settings(pools[1]!)).toEqual({ statement: '10s', lock: '100ms' });
    await Promise.all(pools.map((p) => p.end()));
    for (const queryTimeoutMs of [0, -1, 1.5]) expect(() => createTransportPool(adminUrl, { queryTimeoutMs })).toThrow(/queryTimeoutMs/);
  });

  it('assertQueryTimeout names what is missing', async () => {
    const pools = [createPool(adminUrl), createPool(adminUrl, { queryTimeoutMs: 0 }), createTransportPool(adminUrl)];
    for (const p of [pools[0]!, pools[1]!, {} as pg.Pool]) expect(() => assertQueryTimeout(p, 'relay')).toThrow(PoolConfigurationError);
    expect(() => assertQueryTimeout(pools[0]!, 'relay')).toThrow(/^relay: .*createTransportPool/);
    expect(() => assertQueryTimeout(pools[2]!, 'relay')).not.toThrow();
    await Promise.all(pools.map((p) => p.end()));
  });

  it('does not cut migrations short', async () => {
    await withFreshDb(async (pool) => {
      const dir = tempDir('gp-slow-');
      writeFileSync(join(dir, '001.sql'), 'select pg_sleep(0.4);');
      const short = createTransportPool(pool.options.connectionString!, { onError: () => undefined, queryTimeoutMs: 200 });
      try {
        const runs = await Promise.all([migrate(short, [{ name: 'slow', dir }]), migrate(short, [{ name: 'slow', dir }])]);
        expect(runs.flat()).toEqual(['slow/001.sql']);
      } finally { await short.end(); }
    });
  });
});

describe('withTx', () => {
  const fakePool = (rollbackFails: boolean) => {
    const releases: unknown[][] = [];
    const client = Object.assign(new EventEmitter(), {
      query: async (text: string) => {
        if (text === 'ROLLBACK' && rollbackFails) throw new Error('rollback failed');
        return { rows: [], rowCount: 0 };
      },
      release: (...args: unknown[]) => { releases.push(args); },
    });
    return { pool: { connect: async () => client } as unknown as pg.Pool, releases };
  };

  it('destroys the client when ROLLBACK fails, still throwing the original error', async () => {
    const { pool, releases } = fakePool(true);
    await expect(withTx(pool, async () => { throw new Error('original'); })).rejects.toThrow('original');
    expect(releases).toHaveLength(1);
    expect(releases[0]![0]).toBeTruthy();
  });

  it('releases normally on success and after a clean rollback', async () => {
    const ok = fakePool(false);
    await withTx(ok.pool, async () => 1);
    expect(ok.releases).toEqual([[]]);
    const failed = fakePool(false);
    await expect(withTx(failed.pool, async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(failed.releases[0]![0]).toBeFalsy();
  });

  it('fails when a statement error was swallowed: Postgres answers that COMMIT with ROLLBACK and no error', async () => {
    await withFreshDb(async (pool) => {
      await pool.query('create table t (id int primary key)');
      const attempt = withTx(pool, async (c) => {
        await c.query('insert into t values (1)');
        await c.query("insert into t values ('secret')").catch(() => undefined);
        return 'success';
      });
      await expect(attempt).rejects.toBeInstanceOf(TransactionAbortedError);
      await expect(attempt).rejects.toThrow(/rolled back/);
      await expect(attempt).rejects.not.toThrow(/secret/);
      expect((await pool.query('select * from t')).rowCount).toBe(0);
      expect(await withTx(pool, async (c) => (await c.query('insert into t values (2)')).rowCount), 'the pool stays usable').toBe(1);
      expect(pool.totalCount).toBe(1);
    });
  });
});

describe('a connection lost while checked out', () => {
  const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  /** Runs fn while recording uncaught exceptions, which would crash a real process. */
  const uncaughtDuring = async (fn: () => Promise<void>): Promise<unknown[]> => {
    const seen: unknown[] = [];
    const events = ['uncaughtException', 'unhandledRejection'] as const;
    const others = events.map((e) => process.listeners(e as 'uncaughtException'));
    for (const e of events) { process.removeAllListeners(e); process.on(e as 'uncaughtException', (error) => seen.push(error)); }
    try { await fn(); await sleep(20); } finally {
      events.forEach((e, i) => { process.removeAllListeners(e); for (const l of others[i]!) process.on(e as 'uncaughtException', l); });
    }
    return seen;
  };
  const killBackend = async (c: pg.PoolClient) => {
    const { pid } = (await c.query('select pg_backend_pid() as pid')).rows[0];
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const ended = new Promise<void>((ok) => { c.once('end', () => ok()); });
    await admin.query('select pg_terminate_backend($1)', [pid]);
    await admin.end();
    await ended; // no query is running when the connection dies, and by now the client knows
  };
  const usable = async (pool: pg.Pool) => {
    expect((await pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
    expect(pool.totalCount).toBe(1); // the dead client was destroyed, not returned
  };

  it('withClient: does not crash, discards the client and keeps the pool usable', async () => {
    await withFreshDb(async (pool) => {
      const uncaught = await uncaughtDuring(async () => {
        expect(await withClient(pool, async (c) => { await killBackend(c); return 'finished'; })).toBe('finished');
        await expect(withClient(pool, async (c) => { await killBackend(c); await c.query('select 1'); })).rejects.toBeInstanceOf(Error);
      });
      expect(uncaught).toEqual([]);
      await usable(pool);
    });
  });

  it('withTx: rejects because the commit cannot succeed', async () => {
    await withFreshDb(async (pool) => {
      const uncaught = await uncaughtDuring(async () => {
        await expect(withTx(pool, killBackend)).rejects.toBeInstanceOf(Error);
      });
      expect(uncaught).toEqual([]);
      await usable(pool);
    });
  });

  /** Between taking the pool's own listener off and giving the client to whoever waits for it, an 'error' event meets nobody. */
  const dieAtHandover = (pool: pg.Pool) => pool.once('acquire', (client) => {
    const { removeListener } = client;
    client.removeListener = function (this: pg.PoolClient, ...args: Parameters<typeof removeListener>) {
      const result = removeListener.apply(this, args);
      delete (client as { removeListener?: unknown }).removeListener;
      client.emit('error', Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }));
      return result;
    } as never;
  });

  it('while it is handed over: does not crash, and the client is destroyed', async () => {
    await withFreshDb(async (pool) => {
      for (const reused of [false, true]) {
        const uncaught = await uncaughtDuring(async () => {
          dieAtHandover(pool);
          await withClient(pool, async (c) => c.query('select 1')).catch((e) => expect(e).toBeInstanceOf(Error));
        });
        expect(uncaught, reused ? 'an idle connection' : 'a new connection').toEqual([]);
        expect(pool.totalCount).toBe(0);
        await usable(pool);
      }
    });
  });

  it('withClient protects a pool that was not made by createPool as well', async () => {
    const pool = new pg.Pool({ connectionString: adminUrl, max: 1 });
    pool.on('error', () => undefined);
    const uncaught = await uncaughtDuring(async () => {
      dieAtHandover(pool);
      await withClient(pool, async (c) => c.query('select 1')).catch(() => undefined);
    });
    expect(uncaught).toEqual([]);
    await pool.end();
  });

  it('under load, while the server ends connection after connection: nothing escapes', async () => {
    const url = new URL(adminUrl);
    const name = `gp_kill_${randomBytes(4).toString('hex')}`;
    url.searchParams.set('application_name', name);
    const pool = createPool(url.toString(), { onError: () => undefined, connectionTimeoutMs: 0 });
    (pool.options as { max: number }).max = 4;
    const admin = createPool(adminUrl, () => undefined);
    let killed = 0;
    let committed = 0;
    const uncaught = await uncaughtDuring(async () => {
      const end = Date.now() + 1500;
      const running = () => Date.now() < end && killed < 1500;
      const work = Array.from({ length: 150 }, async () => {
        while (running()) await withTx(pool, (c) => c.query('select 1')).then(() => { committed++; }, (e) => expect(transientDbCause(e), String(e)).toBeDefined());
      });
      while (running()) killed += (await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where application_name = $1', [name])).rowCount ?? 0;
      await Promise.all(work);
    });
    expect(uncaught.map(String)).toEqual([]);
    expect(killed).toBeGreaterThan(200);
    expect(committed, 'the pool goes on working').toBeGreaterThan(0);
    expect((await withTx(pool, (c) => c.query('select 1 as one'))).rows).toEqual([{ one: 1 }]);
    await Promise.all([pool.end(), admin.end()]);
  });

  it('is reported once in a while, with its code and without what the server said', async () => {
    const told: Error[] = [];
    const pool = createPool(adminUrl, { onError: (e) => told.push(e), errorReportIntervalMs: 200 });
    const lost = (code?: string) => pool.emit('error', Object.assign(new Error('password=secret'), code ? { code, detail: 'secret' } : {}), {} as pg.PoolClient);
    for (let i = 0; i < 5; i++) lost('57P01');
    expect(told.map((e) => [e.message, (e as { code?: string }).code])).toEqual([['idle database connection lost: 57P01', '57P01']]);
    await sleep(210);
    lost(); lost();
    expect(told[1]!.message).toBe('idle database connection lost: unknown cause (4 more since the last report)');
    expect(JSON.stringify(told.map((e) => ({ ...e, m: e.message, s: e.stack }))), 'nothing of the original').not.toContain('secret');
    const broken = createPool(adminUrl, () => { throw new Error('hook'); });
    broken.emit('error', new Error('x'), {} as pg.PoolClient);
    await Promise.all([pool.end(), broken.end()]);
  });

  it('leaves no listeners behind on a healthy client', async () => {
    await withFreshDb(async (pool) => {
      const counts: number[] = [];
      for (let i = 0; i < 3; i++) await withClient(pool, async (c) => { counts.push(c.listenerCount('error')); });
      expect(counts).toEqual([1, 1, 1]);
    });
  });
});

describe('createTestDatabase', () => {
  it('rejects unsafe labels', async () => {
    await expect(createTestDatabase('bad-label; drop', sources)).rejects.toThrow(/label/);
  });

  it('drops the database when migration fails', async () => {
    const badDir = tempDir('gp-bad-');
    writeFileSync(join(badDir, '001.sql'), 'this is not sql');
    await expect(createTestDatabase('leakcheck', [{ name: 'bad', dir: badDir }])).rejects.toThrow();
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const { rows } = await admin.query("select count(*)::int as n from pg_database where datname like 'gp_leakcheck_%'");
    await admin.end();
    expect(rows[0].n).toBe(0);
  });
});

let db: TestDatabase | undefined;
beforeAll(async () => { db = await createTestDatabase('dbhelper', sources); });
afterAll(async () => { await db?.drop(); });
it('test database is migrated', async () => {
  const { rows } = await db!.pool.query('select count(*)::int as n from schema_migrations');
  expect(rows[0].n).toBe(3);
});
