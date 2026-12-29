import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPool, createTestDatabase, migrate, withTx, type TestDatabase } from './index';

const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';

const migrationDir = mkdtempSync(join(tmpdir(), 'gp-mig-'));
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

describe('createPool timeouts', () => {
  const settings = async (pool: pg.Pool) => {
    const { rows } = await pool.query("select current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock");
    return rows[0];
  };
  const withPool = async (pool: pg.Pool, fn: (pool: pg.Pool) => Promise<void>) => { try { await fn(pool); } finally { await pool.end(); } };

  it('bounds statements and lock waits by default, with or without an onError argument', async () => {
    await withPool(createPool(adminUrl), async (p) => expect(await settings(p)).toEqual({ statement: '10s', lock: '5s' }));
    await withPool(createPool(adminUrl, () => undefined), async (p) => expect(await settings(p)).toEqual({ statement: '10s', lock: '5s' }));
  });

  it('accepts overrides', async () => {
    await withPool(createPool(adminUrl, { statementTimeoutMs: 200, lockTimeoutMs: 100, connectionTimeoutMs: 300 }), async (p) => {
      expect(await settings(p)).toEqual({ statement: '200ms', lock: '100ms' });
      expect(p.options.connectionTimeoutMillis).toBe(300);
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
      const dir = mkdtempSync(join(tmpdir(), 'gp-slow-'));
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

describe('withTx', () => {
  const fakePool = (rollbackFails: boolean) => {
    const releases: unknown[][] = [];
    const client = {
      query: async (text: string) => {
        if (text === 'ROLLBACK' && rollbackFails) throw new Error('rollback failed');
        return { rows: [], rowCount: 0 };
      },
      release: (...args: unknown[]) => { releases.push(args); },
    };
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
});

describe('createTestDatabase', () => {
  it('rejects unsafe labels', async () => {
    await expect(createTestDatabase('bad-label; drop', sources)).rejects.toThrow(/label/);
  });

  it('drops the database when migration fails', async () => {
    const badDir = mkdtempSync(join(tmpdir(), 'gp-bad-'));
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
