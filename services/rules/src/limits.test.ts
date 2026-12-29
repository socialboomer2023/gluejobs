import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { until } from '@gp/broker/testing';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { drain, outboxMigrations } from '@gp/outbox';
import { ErrorCode, envelopeOf, parseEvent } from '@gp/contracts';
import { Checks } from './checks';
import { ConfigStore } from './config';
import { Guard } from './errors';
import { Limits, type LimitInput } from './limits';
import { rulesMigrations } from './migrations';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

const HOUR = 3_600_000;
let db: TestDatabase;
let limits: Limits;
let checks: Checks;
let configs: ConfigStore;
let now = new Date('2026-06-10T12:00:00Z');
const later = (ms: number) => { now = new Date(now.getTime() + ms); };
let n = 0;
let player = '';
beforeAll(async () => {
  db = await createTestDatabase('rules_limits', [outboxMigrations, consumerMigrations, rulesMigrations]);
  configs = new ConfigStore(db.pool, () => new Date('2026-06-01T00:00:00Z'));
  const guard = new Guard();
  await configs.create({ scope: 'global', scopeKey: '*', version: 1, createdBy: 'ops', rules: { ...GLOBAL_RULES, limits: { loss: { day: '1000' } } } });
  await configs.create({ scope: 'jurisdiction', scopeKey: 'DE', version: 1, createdBy: 'ops', rules: { limitRaiseCoolingOffMs: 72 * HOUR } });
  limits = new Limits({ pool: db.pool, configs, guard, now: () => now });
  checks = new Checks({ pool: db.pool, configs, guard, now: () => now, ledger: { find: async () => null } });
  await forceServing(db.pool);
});
afterAll(async () => { await db?.drop(); });
beforeEach(async () => { player = `l${++n}`; await seedPlayer(db.pool, player); });

const input = (amount: bigint | null, o: Partial<LimitInput> = {}): LimitInput => ({ playerId: player, currency: 'USD', kind: 'loss', period: 'day', amount, actor: 'player', reason: 'my choice', ...o });
const set = (amount: bigint | null, o?: Partial<LimitInput>) => limits.set(input(amount, o));
const state = async () => { const [l] = (await limits.get(player)).limits; return l ? [l.amount, l.pending?.amount ?? (l.pending ? 'remove' : null)] : null; };
const history = async () => (await db.pool.query('select change, from_amount as from, to_amount as to from limit_changes where player_id = $1 order by id', [player])).rows.map((r) => `${r.change} ${r.from ?? '-'}>${r.to ?? '-'}`);
const applyDue = () => limits.applyDueLimitChanges(now);
let b = 0;
const bet = async (amount: bigint) => (await checks.checkBet({ betId: `lb${++b}`, roundId: 'r', playerId: player, currency: 'USD', currencyKind: 'real', amount })).verdict;

describe('lowering', () => {
  it('a first limit and a lower one apply at once and bind the next bet', async () => {
    expect(await set(500n)).toMatchObject({ outcome: 'applied', amount: '500', pending: null });
    expect([await bet(501n), await bet(400n), await bet(101n)]).toEqual(['deny', 'allow', 'deny']);
    await set(400n);
    expect(await bet(1n)).toBe('deny');
    expect(await history()).toEqual(['lowered ->500', 'lowered 500>400']);
  });
  it('to zero stops everything', async () => { await set(0n); expect(await bet(1n)).toBe('deny'); });
  it('withdraws a raise that is waiting, and so does confirming the present limit', async () => {
    await set(100n); await set(200n);
    await set(50n);
    expect(await state()).toEqual(['50', null]);
    await set(200n);
    expect(await set(50n)).toMatchObject({ outcome: 'applied', amount: '50', pending: null });
    later(25 * HOUR);
    expect(await applyDue()).toBe(0);
    expect(await history()).toEqual(['lowered ->100', 'raise_requested 100>200', 'raise_cancelled 100>200', 'lowered 100>50', 'raise_requested 50>200', 'raise_cancelled 50>200']);
  });
});

describe('raising', () => {
  it('takes effect after the cooling-off period, not a millisecond earlier, and binds until then', async () => {
    await set(100n);
    expect(await set(300n)).toMatchObject({ outcome: 'pending', amount: '100', pending: { amount: '300', applyAfter: new Date(now.getTime() + 24 * HOUR).toISOString() } });
    expect(await bet(101n)).toBe('deny');
    later(24 * HOUR - 1);
    expect(await applyDue()).toBe(0);
    expect(await state()).toEqual(['100', '300']);
    later(1);
    expect(await applyDue()).toBe(1);
    expect(await state()).toEqual(['300', null]);
    expect(await bet(300n)).toBe('allow');
    expect(await applyDue()).toBe(0);
    expect(await history()).toEqual(['lowered ->100', 'raise_requested 100>300', 'raise_applied 100>300']);
  });
  it('removing a limit is a raise', async () => {
    await set(100n);
    expect(await set(null)).toMatchObject({ outcome: 'pending', amount: '100', pending: { amount: null } });
    later(24 * HOUR);
    expect(await applyDue()).toBe(1);
    expect(await state()).toBeNull();
    expect(await bet(1000n)).toBe('allow');
    expect(await bet(1n)).toBe('deny'); // the limit of the operator remains
  });
  it('asking again for the same raise does not restart the period; another raise does', async () => {
    await set(100n); await set(300n);
    later(20 * HOUR);
    await set(300n);
    await set(400n);
    later(4 * HOUR);
    expect(await applyDue()).toBe(0);
    later(20 * HOUR);
    expect(await applyDue()).toBe(1);
    expect(await state()).toEqual(['400', null]);
    expect(await history()).toEqual(['lowered ->100', 'raise_requested 100>300', 'raise_cancelled 100>300', 'raise_requested 100>400', 'raise_applied 100>400']);
  });
  it('a repeated request for a raise that is already waiting is applied at the time first given', async () => {
    await set(100n); await set(300n);
    later(23 * HOUR);
    await set(300n);
    later(HOUR);
    expect(await applyDue()).toBe(1);
  });
  it('waits as long as the jurisdiction demands', async () => {
    await seedPlayer(db.pool, player, { jurisdiction: 'DE' });
    await set(100n); await set(200n);
    later(72 * HOUR - 1);
    expect(await applyDue()).toBe(0);
    later(1);
    expect(await applyDue()).toBe(1);
  });
  it('can be withdrawn; withdrawing nothing changes nothing', async () => {
    await set(100n); await set(200n);
    const cancel = () => limits.cancelPending({ playerId: player, currency: 'USD', kind: 'loss', period: 'day', actor: 'player', reason: 'changed my mind' });
    expect(await cancel()).toMatchObject({ outcome: 'cancelled', amount: '100', pending: null });
    expect(await cancel()).toMatchObject({ outcome: 'unchanged', amount: '100', pending: null });
    later(48 * HOUR);
    expect(await applyDue()).toBe(0);
    expect((await history()).at(-1)).toBe('raise_cancelled 100>200');
  });
  it('several appliers at once apply it once', async () => {
    await set(100n); await set(200n);
    later(24 * HOUR);
    const applied = await Promise.all(Array.from({ length: 6 }, applyDue));
    expect(applied.reduce((a, c) => a + c, 0)).toBe(1);
    expect((await history()).filter((h) => h.startsWith('raise_applied'))).toHaveLength(1);
  });
  it('a raise that is replaced while the applier waits for it is not applied early', async () => {
    await set(100n); await set(200n);
    later(24 * HOUR);
    const holder = await db.pool.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from player_state where player_id = $1 for update', [player]);
      const waiting = applyDue();
      await until(async () => (await db.pool.query(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rowCount! > 0, 'the applier to wait');
      await holder.query('update pending_limit_changes set amount = 900, requested_at = $2, apply_after = $3 where player_id = $1', [player, now, new Date(now.getTime() + 24 * HOUR)]);
      await holder.query('commit');
      expect(await waiting).toBe(0);
      expect(await state()).toEqual(['100', '900']);
    } finally { holder.release(); }
  });
  it('a lowering that races with the applier always wins or comes second, and the raise never survives it', async () => {
    for (let i = 0; i < 8; i++) {
      player = `race${n}-${i}`;
      await seedPlayer(db.pool, player);
      await set(100n); await set(200n);
      later(24 * HOUR);
      await Promise.all([applyDue(), set(50n)]);
      expect(await state()).toEqual(['50', null]);
      await applyDue();
      expect(await state()).toEqual(['50', null]);
    }
  });
});

describe('the operator maximum', () => {
  it('cannot be exceeded, also when it became smaller after the choice', async () => {
    await expect(set(1001n)).rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'operator_maximum', maximum: '1000' } });
    expect(await history()).toEqual([]);
    await set(1000n);
    await configs.create({ scope: 'player', scopeKey: player, version: 1, createdBy: 'ops', rules: { limits: { loss: { day: '10' } } } });
    expect([await bet(11n), await bet(10n)]).toEqual(['deny', 'allow']);
    expect(await set(500n)).toMatchObject({ outcome: 'applied', amount: '500' }); // lowering is never refused
    await expect(set(600n)).rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION });
  });
});

it('the floor of a jurisdiction sets the shortest wait and the highest limit', async () => {
  await configs.create({ scope: 'jurisdiction', scopeKey: 'FR', version: 1, createdBy: 'ops', rules: { limitRaiseCoolingOffMs: 1, floor: { limitRaiseCoolingOffMs: 48 * HOUR, limits: { loss: { day: '300' } } } } });
  await configs.create({ scope: 'player', scopeKey: player, version: 1, createdBy: 'ops', rules: { limits: { loss: { day: null } } } });
  await seedPlayer(db.pool, player, { jurisdiction: 'FR' });
  await expect(set(301n)).rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'operator_maximum', maximum: '300' } });
  await set(100n); await set(200n);
  later(48 * HOUR - 1);
  expect(await applyDue()).toBe(0);
  later(1);
  expect(await applyDue()).toBe(1);
});

it('repeating a request changes nothing and leaves no trace', async () => {
  await set(100n);
  expect(await set(100n)).toMatchObject({ outcome: 'unchanged', amount: '100' });
  await set(200n); await set(200n);
  expect(await set(null, { kind: 'deposit' })).toMatchObject({ outcome: 'unchanged', amount: null });
  expect(await history()).toEqual(['lowered ->100', 'raise_requested 100>200']);
});

it('limits of different kinds, periods and currencies are independent', async () => {
  await set(1n); await set(2n, { period: 'week' }); await set(3n, { kind: 'wager' }); await set(4n, { currency: 'EUR' });
  expect((await limits.get(player)).limits.map((l) => [l.currency, l.kind, l.period, l.amount])).toEqual([['EUR', 'loss', 'day', '4'], ['USD', 'loss', 'day', '1'], ['USD', 'loss', 'week', '2'], ['USD', 'wager', 'day', '3']]);
});

it('concurrent requests leave one state that the history explains', async () => {
  await Promise.all([300n, 100n, 200n, null, 50n].map((a) => set(a)));
  expect((await state())![0]).toBe('50');
  const lines = await history();
  expect(lines.filter((l) => l.startsWith('lowered')).at(-1)).toMatch(/>50$/);
});

it('an unknown player and invalid input are refused', async () => {
  await expect(set(1n, { playerId: 'nobody' })).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail: { cause: 'player_unknown' } });
  for (const o of [{ actor: '' }, { reason: ' ' }, { reason: 'x'.repeat(301) }, { actor: 'a\nb' }, { amount: -1n }, { amount: 2n ** 63n }, { kind: 'win' as never }, { period: 'year' as never }, { currency: 'usd' }, { playerId: 'a:b' }]) {
    await expect(set(1n, o), String(Object.keys(o))).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  }
});

it('every change so far is an event that satisfies its contract, keyed by the player, one for each history row', async () => {
  const events: string[] = [];
  while (await drain(db.pool, { publish: async (m) => {
    const r = parseEvent(JSON.stringify(envelopeOf('rules', m)), { topic: 'rules.limit', key: m.partitionKey });
    expect(r).toMatchObject({ ok: true, name: 'rules.limit_changed@1' });
    const e = m.payload as any;
    expect(m.partitionKey).toBe(e.playerId);
    events.push(`${e.playerId} ${e.currency} ${e.limit} ${e.period} ${e.change} ${e.from}>${e.to}`);
  } }));
  const rows = (await db.pool.query('select * from limit_changes order by id')).rows.map((r) => `${r.player_id} ${r.currency} ${r.limit_kind} ${r.period_kind} ${r.change} ${r.from_amount}>${r.to_amount}`);
  expect(rows.length).toBeGreaterThan(30);
  expect([...events].sort()).toEqual([...rows].sort());
});
