import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { europeanRoulette } from '@gp/game-roulette';
import { GameRegistry } from '@gp/game-sdk';
import { COIN_CONFIG, coinFlip } from '@gp/game-sdk/testing';
import { ErrorCode } from '@gp/contracts';
import { outboxMigrations } from '@gp/outbox';
import { baccarat } from '@gp/game-baccarat';
import { platformReport } from './platform';
import { Configs, type NewGameConfig } from './configs';
import { rgsMigrations } from './migrations';
import { Tables } from './tables';

let db: TestDatabase;
let configs: Configs;
let tables: Tables;
let skewMs = 0;
const now = (t: Date) => new Date(t.getTime() + skewMs);
const games = new GameRegistry([europeanRoulette, coinFlip, { ...coinFlip, version: '1.1.0' }, baccarat], { allowTestGames: true });
beforeAll(async () => {
  db = await createTestDatabase('rgs_conf', [outboxMigrations, consumerMigrations, rgsMigrations]);
  configs = new Configs({ pool: db.pool, games, now });
  tables = new Tables({ pool: db.pool, configs, now, reservationTtlMs: 7 * 86_400_000 });
});
afterAll(async () => { await db?.drop(); });

const coin = (configKey: string, version = 1, over: Partial<NewGameConfig> = {}): NewGameConfig => ({ configKey, version, gameId: 'coin-flip', gameVersion: '1.0.0', config: COIN_CONFIG, createdBy: 'ops', ...over });
const profit = (profitPercent: number) => ({ ...COIN_CONFIG, game: { profitPercent } });
const versionAt = async (key: string, offsetMs = 0) => { const { rows: [r] } = await db.pool.query('select clock_timestamp() as t'); return (await configs.resolve(db.pool, key, new Date(r.t.getTime() + offsetMs))).version; };

describe('configurations', () => {
  it('stores a version with its RTP report and gives it back checked', async () => {
    const stored = await configs.create({ configKey: 'roulette', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 'ops', config: { currencies: { USD: { exposureCap: '100', limits: { default: { min: '1', max: '5' } } } }, game: {} } });
    expect(stored).toMatchObject({ configKey: 'roulette', version: 1, replayed: false, rtpReport: { ok: true, minBps: 8500, maxBps: 9900 } });
    expect(stored.rtpReport.betTypes).toContainEqual({ betType: 'straight', returned: '36', staked: '37', ok: true });
    const c = await configs.load(db.pool, 'roulette', 1);
    expect(c.config.limits('USD', 'red')).toEqual({ min: 1n, max: 5n });
    expect(c.game.id).toBe('european-roulette');
    expect((await db.pool.query(`select actor, action, target from operator_actions where target = 'roulette@1'`)).rows).toEqual([{ actor: 'ops', action: 'config_created', target: 'roulette@1' }]);
  });

  it('a retry returns the stored version, another content is a conflict', async () => {
    const first = await configs.create(coin('retry'));
    expect(await configs.create(coin('retry'))).toEqual({ ...first, replayed: true });
    for (const other of [{ config: profit(94) }, { gameVersion: '1.1.0' }, { effectiveFrom: new Date(Date.now() + 1e6) }]) await expect(configs.create(coin('retry', 1, other))).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('versions have no gaps, and of two writers one wins', async () => {
    await expect(configs.create(coin('gap', 2))).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { expected: 1 } });
    await configs.create(coin('gap'));
    await expect(configs.create(coin('gap', 3))).rejects.toMatchObject({ detail: { expected: 2 } });
    const results = await Promise.allSettled([90, 91, 92, 93].map((p) => configs.create(coin('gap', 2, { config: profit(p) }))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('a version is used from its time on, not before', async () => {
    await configs.create(coin('later'));
    const effectiveFrom = new Date(Date.now() + 3_600_000);
    await configs.create(coin('later', 2, { config: profit(90), effectiveFrom }));
    expect(await versionAt('later')).toBe(1);
    expect((await configs.resolve(db.pool, 'later', new Date(effectiveFrom.getTime() - 1))).version).toBe(1);
    expect((await configs.resolve(db.pool, 'later', effectiveFrom)).version).toBe(2);
    await expect(configs.create(coin('later', 3, { effectiveFrom: new Date(effectiveFrom.getTime() - 1) }))).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(configs.create(coin('later', 3)), 'now is before the version that waits').rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(configs.create(coin('past', 1, { effectiveFrom: new Date(Date.now() - 60_000) }))).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('refuses a paytable outside its RTP bounds, with the report, and stores nothing', async () => {
    await expect(configs.create(coin('rich', 1, { config: profit(99) }))).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { rtpReport: { ok: false, betTypes: [{ betType: 'single', returned: '199', staked: '200', ok: false }, { betType: 'double', ok: false }] } } });
    await expect(configs.create(coin('poor', 1, { config: profit(60) }))).rejects.toMatchObject({ detail: { rtpReport: { ok: false } } });
    expect((await db.pool.query(`select 1 from game_configs where config_key in ('rich', 'poor')`)).rowCount).toBe(0);
  });

  it('refuses limits under which a stake that is rounded down returns too little, and the floor of the platform looks at the same stake', async () => {
    const own = (configKey: string, min: string, minBps = 8_500): NewGameConfig => ({ configKey, version: 1, gameId: 'baccarat', gameVersion: '1.0.0', createdBy: 'ops', config: {
      rtpBounds: { minBps, maxBps: 9_900 }, currencies: { USD: { exposureCap: '100000', limits: { player: { min: '1', max: '100' }, banker: { min, max: '100' } } } }, game: { rounding: 'down' },
    } });
    await expect(configs.create(own('small', '1'))).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { rtpReport: { ok: false } } });
    await expect(configs.create(own('strict', '20', 9_750)), 'it is not the smallest stake that returns least').rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    const stored = await configs.create(own('fits', '20'));
    expect(stored.rtpReport.betTypes.find((b) => b.betType === 'banker')).toMatchObject({ ok: true, lowest: { currency: 'USD', stake: '21' } });
    const { game, config } = await configs.load(db.pool, 'fits', 1);
    expect(platformReport(game, config, { version: 9, rtpFloorBps: 9_750, rtpCeilingBps: 9_900 }).betTypes.find((b) => b.betType === 'banker')!.ok).toBe(false);
  });

  it('refuses an unknown game or version, a change of game, and malformed input', async () => {
    await expect(configs.create(coin('x', 1, { gameVersion: '9.9.9' }))).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await configs.create(coin('fixed-game'));
    await expect(configs.create({ ...coin('fixed-game', 2), gameId: 'european-roulette', config: { ...COIN_CONFIG, game: {} } })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    for (const bad of [{ configKey: 'A b' }, { version: 0 }, { version: 1.5 }, { createdBy: '' }, { config: { ...COIN_CONFIG, extra: 1 } }, { effectiveFrom: new Date(NaN) }]) await expect(configs.create(coin('bad', 1, bad)), JSON.stringify(bad)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('refuses to use a configuration that is not what was stored, or whose game is gone', async () => {
    await configs.create(coin('edited'));
    await db.pool.query('alter table game_configs disable trigger user');
    await db.pool.query(`update game_configs set config = jsonb_set(config, '{game,profitPercent}', '96') where config_key = 'edited'`);
    await db.pool.query('alter table game_configs enable trigger user');
    const fresh = new Configs({ pool: db.pool, games, now });
    await expect(fresh.load(db.pool, 'edited', 1)).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'invalid_configuration', retryable: false } });
    await configs.create(coin('gone', 1, { gameVersion: '1.1.0' }));
    const without = new Configs({ pool: db.pool, games: new GameRegistry([coinFlip], { allowTestGames: true }), now });
    await expect(without.load(db.pool, 'gone', 1)).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'game_not_available' } });
    await expect(configs.resolve(db.pool, 'never', new Date())).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'no_configuration' } });
  });

  it('lists the versions of a key', async () => { expect((await configs.list('later')).map((c) => c.version)).toEqual([1, 2]); expect(await configs.list('never')).toEqual([]); });
});

describe('tables', () => {
  const live = { tableId: 'live-1', configKey: 'retry', mode: 'live' as const, bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, actor: 'ops' };
  it('are created once, take the game from the configuration, and leave a trace', async () => {
    const t = await tables.create(live);
    expect(t).toEqual({ tableId: 'live-1', gameId: 'coin-flip', configKey: 'retry', mode: 'live', drawMode: 'standard', status: 'open', bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, decisionMs: null, resultPauseMs: 0 });
    expect(await tables.create(live)).toEqual(t);
    await expect(tables.create({ ...live, cadenceMs: 31_000 })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(await tables.create({ tableId: 'solo-1', configKey: 'retry', mode: 'instant', bettingWindowMs: 5, drawDeadlineMs: 5, actor: 'ops' })).toMatchObject({ drawMode: 'fair', cadenceMs: null });
    expect((await tables.list()).map((x) => x.tableId)).toEqual(['live-1', 'solo-1']);
  });
  it.each<[string, object]>([['no window', { bettingWindowMs: 0 }], ['a window of more than a day', { bettingWindowMs: 86_400_001, cadenceMs: 86_400_001 }], ['a cadence shorter than the window', { cadenceMs: 19_999 }], ['a live table without cadence', { cadenceMs: undefined }], ['an instant table with one', { mode: 'instant' }],
    ['no deadline', { drawDeadlineMs: 0 }], ['a broken id', { tableId: 'A' }], ['no actor', { actor: '' }], ['an unknown key', { payout: 3 }]])('refuses %s', async (_what, over) => {
    await expect(tables.create({ ...live, tableId: 'other', ...over } as never)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
  it('refuses a table without a configuration', async () => { await expect(tables.create({ ...live, tableId: 'other', configKey: 'never' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND }); });
  it('are changed with a trace, within the same rules', async () => {
    expect(await tables.update({ tableId: 'live-1', actor: 'ops', status: 'closed' })).toMatchObject({ status: 'closed', cadenceMs: 30_000 });
    expect(await tables.update({ tableId: 'live-1', actor: 'ops', cadenceMs: 40_000, bettingWindowMs: 35_000 })).toMatchObject({ status: 'closed', cadenceMs: 40_000, bettingWindowMs: 35_000 });
    await expect(tables.update({ tableId: 'live-1', actor: 'ops', cadenceMs: 34_999 })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(tables.update({ tableId: 'live-1', actor: 'ops', configKey: 'roulette' }), 'another game').rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    await expect(tables.update({ tableId: 'nope', actor: 'ops', status: 'open' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    const { rows } = await db.pool.query(`select action, detail from operator_actions where target = 'live-1' order by id`);
    expect(rows).toEqual([{ action: 'table_created', detail: expect.objectContaining({ cadenceMs: 30_000 }) }, { action: 'table_updated', detail: { status: 'closed' } }, { action: 'table_updated', detail: { cadenceMs: 40_000, bettingWindowMs: 35_000 } }]);
  });
});
