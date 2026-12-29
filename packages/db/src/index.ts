import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

export type { Pool, PoolClient } from 'pg';

// Return Postgres bigint (int8) as string so callers convert with BigInt(); never lose precision.
pg.types.setTypeParser(20, (v: string) => v);

export const createPool = (url: string): pg.Pool => new pg.Pool({ connectionString: url, max: 10 });

export async function withTx<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface MigrationSource {
  /** Label stored with each applied file, so two sources may reuse file names. */
  name: string;
  dir: string;
}

export async function migrate(pool: pg.Pool, sources: MigrationSource[]): Promise<string[]> {
  await pool.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const applied: string[] = [];
  for (const source of sources) {
    const files = readdirSync(source.dir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const key = `${source.name}/${file}`;
      const done = await pool.query('select 1 from schema_migrations where name = $1', [key]);
      if (done.rowCount) continue;
      await withTx(pool, async (c) => {
        await c.query(readFileSync(join(source.dir, file), 'utf8'));
        await c.query('insert into schema_migrations(name) values ($1)', [key]);
      });
      applied.push(key);
    }
  }
  return applied;
}

export interface TestDatabase {
  pool: pg.Pool;
  url: string;
  drop(): Promise<void>;
}

/** Creates an isolated, migrated database for one test file. Needs TEST_DATABASE_ADMIN_URL (default: local docker-compose). */
export async function createTestDatabase(label: string, sources: MigrationSource[]): Promise<TestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
  const name = `gp_${label}_${randomBytes(4).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createPool(url.toString());
  await migrate(pool, sources);
  return {
    pool,
    url: url.toString(),
    async drop() {
      await pool.end();
      const a = new pg.Client({ connectionString: adminUrl });
      await a.connect();
      await a.query(`drop database if exists ${name} with (force)`);
      await a.end();
    },
  };
}
