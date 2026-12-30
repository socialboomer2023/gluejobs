import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { rulesMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('rules_schema', [outboxMigrations, consumerMigrations, rulesMigrations]); });
afterAll(async () => { await db?.drop(); });
const q = (sql: string) => db.pool.query(sql);

const ROWS: Record<string, string> = {
  rule_configs: `(scope, scope_key, version, rules, request_hash, effective_from, created_by) values ('global', '*', 1, '{}', 'h', now(), 'a')`,
  limit_changes: `(player_id, currency, limit_kind, period_kind, change, to_amount, effective_at, actor, reason, config_version, created_at) values ('p', 'USD', 'loss', 'day', 'lowered', 1, now(), 'a', 'r', 'v', now())`,
  decisions: `(kind, subject_id, player_id, currency, amount, verdict, config_version, inputs, created_at) values ('bet', 'b', 'p', 'USD', 1, 'allow', 'v', '{}', now())`,
  reconciliation_findings: `(player_id, currency, from_at, to_at, differences) values ('p', 'USD', now(), now(), '{}')`,
};

describe('append-only tables', () => {
  it.each(Object.entries(ROWS))('%s accepts rows and refuses update, delete and truncate', async (table, row) => {
    await q(`insert into ${table} ${row}`);
    for (const sql of [`update ${table} set id = id`, `delete from ${table}`, `truncate ${table}`]) await expect(q(sql), sql).rejects.toMatchObject({ code: '55000' });
    expect((await q(`select 1 from ${table}`)).rowCount).toBe(1);
  });
});

it('decisions keep every attempt, one row each', async () => {
  const add = (attempt: number) => q(`insert into decisions (kind, subject_id, attempt, player_id, currency, amount, verdict, config_version, inputs, created_at) values ('bet', 'again', ${attempt}, 'p', 'USD', 1, 'allow', 'v', '{}', now())`);
  await add(1);
  await add(2);
  await expect(add(2)).rejects.toMatchObject({ code: '23505' });
  await expect(add(0)).rejects.toMatchObject({ code: '23514' });
});

describe.each([['authorizations', 'bet_id'], ['deposit_authorizations', 'deposit_id']])('%s', (table, id) => {
  const insert = (values: string) => q(`insert into ${table} (${id}, request_hash, player_id, currency, amount, verdict, rule, reason, config_version, reality_check_due, ttl_ms, created_at, expires_at) values (${values}, 'v', false, 1000, now(), now())`);
  it('keep the verdict for good; only the release may change', async () => {
    await insert(`'x', 'h', 'p', 'USD', 5, 'deny', 'loss_limit', 'why'`);
    for (const set of [`verdict = 'allow', rule = null, reason = null`, `amount = 1`, `player_id = 'q'`, `request_hash = 'i'`, `rule = 'bet_max'`, `config_version = 'w'`]) {
      await expect(q(`update ${table} set ${set}`), set).rejects.toMatchObject({ code: '55000' });
    }
    await q(`update ${table} set released_at = now(), release_reason = 'posted', expires_at = now(), opened_at = now()`);
    await expect(q(`delete from ${table}`)).rejects.toMatchObject({ code: '55000' });
    await expect(q(`truncate ${table}`)).rejects.toMatchObject({ code: '55000' });
  });
  it('refuse contradictory rows and a second verdict for an id', async () => {
    await expect(insert(`'y', 'h', 'p', 'USD', 5, 'allow', 'loss_limit', 'why'`)).rejects.toMatchObject({ code: '23514' });
    await expect(insert(`'y', 'h', 'p', 'USD', 5, 'deny', null, null`)).rejects.toMatchObject({ code: '23514' });
    await expect(insert(`'x', 'h', 'p', 'USD', 5, 'allow', null, null`)).rejects.toMatchObject({ code: '23505' });
  });
});

it('a player has at most one active session', async () => {
  const start = (id: number, ended: string) => q(`insert into sessions (id, player_id, started_at, counted_from, last_seen_at, ended_at, end_reason) values ('00000000-0000-4000-8000-00000000000${id}', 'p', now(), now(), now(), ${ended})`);
  await start(1, `now(), 'player'`);
  await start(2, 'null, null');
  await expect(start(3, 'null, null')).rejects.toMatchObject({ code: '23505' });
});

it('counter buckets are aligned, and wagered and net_loss follow from the other columns', async () => {
  const insert = (at: string) => q(`insert into player_counters (player_id, currency, bucket_start, staked, returned, refunded, paid_out) values ('p', 'USD', '${at}', 100, 30, 40, 50) returning wagered, net_loss`);
  expect((await insert('2026-01-01T00:15:00Z')).rows).toEqual([{ wagered: '70', net_loss: '20' }]);
  await expect(insert('2026-01-01T00:10:00Z')).rejects.toMatchObject({ code: '23514' });
});

it('a new installation does not serve, and there is only one state row', async () => {
  expect((await q('select serving from service_state')).rows).toEqual([{ serving: false }]);
  await expect(q(`insert into service_state (serving, reason) values (true, 'x')`)).rejects.toMatchObject({ code: '23505' });
});
