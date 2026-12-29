import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { until } from '@gp/broker/testing';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { rulesMigrations } from './migrations';
import { RulesService } from './service';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let db: TestDatabase;
let service: RulesService;
let n = 0;
let player = '';
beforeAll(async () => {
  db = await createTestDatabase('rules_time', [outboxMigrations, consumerMigrations, rulesMigrations]);
  service = new RulesService({ pool: db.pool, ledger: { find: async () => null, activity: async () => { throw new Error('unused'); } }, lag: async () => 0n });
  await forceServing(db.pool);
  await service.createConfig({ scope: 'global', scopeKey: '*', version: 1, rules: GLOBAL_RULES, createdBy: 'ops' });
});
afterAll(async () => { await db?.drop(); });
beforeEach(async () => { player = `t${++n}`; await seedPlayer(db.pool, player); });
afterEach(() => { vi.useRealTimers(); });

/** The real time, from the database. */
const real = async () => (await db.pool.query('select clock_timestamp() as t')).rows[0].t.getTime() as number;
const near = (at: number | string | Date, expected: number) => expect(Math.abs(new Date(at).getTime() - expected)).toBeLessThan(60_000);
const bet = (id: string) => service.checkBet({ betId: `${player}-${id}`, roundId: 'r', playerId: player, currency: 'USD', currencyKind: 'real', amount: 1n });
const limit = (amount: bigint) => service.limits.set({ playerId: player, currency: 'USD', kind: 'loss', period: 'day', amount, actor: 'p', reason: 'r' });

it('a check that waited for its turn goes by the time after the wait, not by that of the start of its transaction', async () => {
  const excludedUntil = new Date((await real()) + 1500);
  await seedPlayer(db.pool, player, { until: excludedUntil });
  await db.pool.query(`insert into player_state (player_id, currency) values ($1, 'USD')`, [player]);
  const holder = await db.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select 1 from player_state where player_id = $1 for update', [player]);
    const waiting = bet('w');
    await until(async () => (await db.pool.query(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rowCount! > 0, 'the check to wait');
    const { rows } = await db.pool.query(`select xact_start < $1 as before from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`, [excludedUntil]);
    expect(rows).toEqual([{ before: true }]);
    await until(async () => (await real()) > excludedUntil.getTime(), 'the exclusion to end');
    await holder.query('commit');
    expect((await waiting).verdict).toBe('allow');
  } finally { holder.release(); }
});

describe.each([['ten days ahead', 10 * DAY], ['ten days behind', -10 * DAY]])('an instance whose clock is %s goes by the time of the database', (_name, skew) => {
  beforeEach(async () => { const t = await real(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(t + skew); expect(Math.abs(Date.now() - t)).toBeGreaterThan(9 * DAY); });

  it('for self-exclusions', async () => {
    await seedPlayer(db.pool, player, { until: new Date((await real()) + HOUR) });
    expect((await bet('a')).rule).toBe('self_exclusion');
    await seedPlayer(db.pool, player, { until: new Date((await real()) - HOUR) });
    expect((await bet('b')).verdict).toBe('allow');
  });

  it('for the cooling-off period, and when it ends', async () => {
    await limit(100n);
    near((await limit(200n)).pending!.applyAfter, (await real()) + DAY);
    expect(await service.limits.applyDueLimitChanges()).toBe(0);
    await db.pool.query(`update pending_limit_changes set requested_at = now() - interval '2 days', apply_after = now() - interval '1 second' where player_id = $1`, [player]);
    expect(await service.limits.applyDueLimitChanges()).toBe(1);
    const { rows } = await db.pool.query('select created_at from limit_changes where player_id = $1 order by id desc limit 1', [player]);
    near(rows[0].created_at, await real());
  });

  it('for authorizations, periods, sessions and configurations', async () => {
    await limit(5n);
    const today = await real();
    await db.pool.query(`insert into player_counters (player_id, currency, bucket_start, staked) values ($1, 'USD', date_bin('15 minutes', $2::timestamptz, 'epoch'), 1000)`, [player, new Date(today - 2 * DAY)]); // not today
    expect((await bet('a')).verdict).toBe('allow');
    near((await db.pool.query('select expires_at from authorizations where bet_id = $1', [`${player}-a`])).rows[0].expires_at, today + 300_000);
    expect((await service.checks.sweepExpired()).expired).toBe(0);
    near((await service.sessions.start(player)).startedAt, today);
    await service.createConfig({ scope: 'player', scopeKey: player, version: 1, rules: { betMax: '0' }, createdBy: 'ops' });
    expect((await bet('b')).rule).toBe('bet_max'); // in force at once
    await expect(service.createConfig({ scope: 'player', scopeKey: player, version: 2, rules: {}, createdBy: 'ops', effectiveFrom: new Date(today - HOUR) })).rejects.toThrow(/past/);
    expect((await service.createConfig({ scope: 'player', scopeKey: player, version: 2, rules: {}, createdBy: 'ops', effectiveFrom: new Date(today + HOUR) })).replayed).toBe(false);
    expect((await bet('c')).rule).toBe('bet_max');
  });
});
