import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode } from '@gp/contracts';
import { Checks } from './checks';
import { ConfigStore } from './config';
import { Guard } from './errors';
import { rulesMigrations } from './migrations';
import { Sessions } from './sessions';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

const MIN = 60_000;
let db: TestDatabase;
let sessions: Sessions;
let checks: Checks;
let configs: ConfigStore;
let now = new Date('2026-06-10T12:00:00Z');
const later = (minutes: number) => { now = new Date(now.getTime() + minutes * MIN); };
let n = 0;
let player = '';
beforeAll(async () => {
  db = await createTestDatabase('rules_sessions', [consumerMigrations, rulesMigrations]);
  configs = new ConfigStore(db.pool, () => now);
  const guard = new Guard();
  await configs.create({ scope: 'global', scopeKey: '*', version: 1, createdBy: 'ops', rules: { ...GLOBAL_RULES, betMax: '100', session: { maxDurationMs: 60 * MIN, realityCheckIntervalMs: 20 * MIN, idleTimeoutMs: 15 * MIN, minBreakMs: 15 * MIN } } });
  sessions = new Sessions({ pool: db.pool, configs, guard, now: () => now });
  checks = new Checks({ pool: db.pool, configs, guard, now: () => now, ledger: { find: async () => null } });
  await forceServing(db.pool);
});
afterAll(async () => { await db?.drop(); });
beforeEach(async () => { player = `s${++n}`; await seedPlayer(db.pool, player); });
let b = 0;
const bet = async (amount = 1n, currency = 'USD') => {
  const a = await checks.checkBet({ betId: `bet-${++b}`, roundId: 'r', playerId: player, currency, currencyKind: 'real', amount });
  return a.verdict === 'deny' ? a.rule : a.realityCheckDue ? 'reality check' : 'allow';
};

describe('session limit', () => {
  it('is reached by play time, whether or not the session was started explicitly', async () => {
    expect(await bet()).toBe('allow');
    for (let i = 0; i < 5; i++) { later(10); await bet(); }
    later(9.99);
    expect(await bet()).toBe('reality check');
    later(0.01);
    expect(await bet()).toBe('session_limit');
  });

  it('cannot be reset by ending the session and starting again without a real break', async () => {
    const first = await sessions.start(player);
    for (let i = 0; i < 6; i++) { await bet(); later(10); }
    expect(await bet()).toBe('session_limit');
    await sessions.end(first.id);
    later(5);
    const second = await sessions.start(player); // 15 minutes after the last accepted bet: a real break
    expect(second.countedFrom).toBe(second.startedAt);
    for (let i = 0; i < 5; i++) { later(10); await bet(); }
    await sessions.end(second.id);
    later(14.99);
    const third = await sessions.start(player);
    expect(third).toMatchObject({ countedFrom: second.countedFrom });
    expect(third.id).not.toBe(second.id);
    later(0.01);
    expect(await bet()).toBe('session_limit');
  });

  it('a refused bet is no activity: after the idle time the player can begin again', async () => {
    await bet();
    for (let i = 0; i < 6; i++) { later(10); await bet(); }
    expect(await bet()).toBe('session_limit'); // last accepted bet 10 minutes ago
    later(4.99);
    expect(await bet()).toBe('session_limit');
    later(0.01);
    expect(await bet()).toBe('allow');
    expect((await db.pool.query('select end_reason from sessions where player_id = $1 order by started_at', [player])).rows).toEqual([{ end_reason: 'idle' }, { end_reason: null }]);
  });

  it('nor is a bet refused for another reason', async () => {
    await bet();
    later(14);
    expect(await bet(101n)).toBe('bet_max');
    later(1);
    await bet();
    expect((await sessions.current(player))?.countedFrom).toBe(now.toISOString());
  });
});

it('an idle time shorter than the shortest break ends the session but not the play time', async () => {
  await configs.create({ scope: 'player', scopeKey: player, version: 1, createdBy: 'ops', rules: { session: { idleTimeoutMs: 5 * MIN, minBreakMs: 20 * MIN } } });
  const first = await sessions.start(player);
  later(19.99);
  expect(await sessions.current(player)).toBeNull();
  const second = await sessions.start(player);
  expect(second.id).not.toBe(first.id);
  expect(second.countedFrom).toBe(first.countedFrom);
  later(20);
  const third = await sessions.start(player);
  expect(third.countedFrom).toBe(third.startedAt);
});

describe('starting', () => {
  it('returns the running session, so a retry neither adds one nor resets the time', async () => {
    const first = await sessions.start(player);
    later(5);
    expect(await sessions.start(player)).toMatchObject({ id: first.id, startedAt: first.startedAt, resumed: true });
    const many = await Promise.all(Array.from({ length: 8 }, () => sessions.start(player)));
    expect(new Set(many.map((s) => s.id))).toEqual(new Set([first.id]));
  });
  it('by first bets in several currencies at once creates one session', async () => {
    expect(await Promise.all(['USD', 'EUR', 'GBP', 'USD', 'EUR', 'GBP'].map((c) => bet(1n, c)))).toEqual(Array(6).fill('allow'));
    expect((await db.pool.query('select 1 from sessions where player_id = $1', [player])).rowCount).toBe(1);
  });
  it('an unknown player is refused', async () => {
    await expect(sessions.start('nobody')).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail: { cause: 'player_unknown' } });
  });
});

describe('reality check', () => {
  it('is due after the interval, until it is acknowledged, and again an interval later', async () => {
    const s = await sessions.start(player);
    for (const [minutes, expected] of [[10, 'allow'], [9.99, 'allow'], [0.01, 'reality check'], [5, 'reality check']] as const) { later(minutes); expect(await bet()).toBe(expected); }
    expect(await sessions.current(player)).toMatchObject({ id: s.id, realityCheckDue: true, playedMs: 25 * MIN });
    await sessions.acknowledge(s.id);
    expect(await bet()).toBe('allow');
    later(12); expect(await bet()).toBe('allow');
    later(8); expect(await bet()).toBe('reality check');
  });
  it('an acknowledgement can be repeated; one for an ended or unknown session is refused', async () => {
    const s = await sessions.start(player);
    await sessions.acknowledge(s.id);
    await sessions.acknowledge(s.id);
    await sessions.end(s.id);
    expect(await sessions.end(s.id)).toMatchObject({ endedAt: now.toISOString() });
    await expect(sessions.acknowledge(s.id)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    for (const id of ['00000000-0000-4000-8000-000000000000', 'x']) await expect(sessions.acknowledge(id)).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});

it('current: none before the first session and none after the idle time', async () => {
  expect(await sessions.current(player)).toBeNull();
  await sessions.start(player);
  later(14.99);
  expect(await sessions.current(player)).not.toBeNull();
  later(0.01);
  expect(await sessions.current(player)).toBeNull();
});
