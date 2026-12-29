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
