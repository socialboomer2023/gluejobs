import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Kit, ROULETTE_CONFIG } from '../test/kit';
import { buildRgsApp, type NewGameConfig } from './index';

let k: Kit;
beforeAll(async () => { k = await Kit.create('rgs_platform'); });
afterAll(async () => { await k?.stop(); });
afterEach(() => { k.skewMs = 0; k.failures.length = 0; });

const roulette = (configKey: string, over: object = {}, payouts: object = {}): NewGameConfig => ({ configKey, version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 'ops', config: { ...ROULETTE_CONFIG, ...over, game: { payouts } } });
const refusedFor = async (config: NewGameConfig) => {
  const e = await k.service.configs.create(config).then(() => undefined, (x) => x as PlatformError);
  expect(e).toMatchObject({ code: ErrorCode.VALIDATION, detail: { platform: { version: expect.any(Number), rtpFloorBps: expect.any(Number), rtpCeilingBps: expect.any(Number) } } });
  expect(await k.service.configs.list(config.configKey)).toEqual([]);
  return e!.detail as { reason: string };
};
const platform = () => k.service.configs.platform;
const change = (over: object = {}) => k.service.configs.setPlatformRtp({ version: 0, rtpFloorBps: 8500, rtpCeilingBps: 9900, createdBy: 'compliance', reason: 'licence', ...over });
const next = async (over: object) => { const { version } = await platform().current(k.db.pool); return change({ version: version + 1, ...over }); };

describe('the platform bounds of the RTP', () => {
  it('exist from the beginning, as placeholders that somebody has to replace', async () => {
    expect(await platform().list()).toEqual([{ version: 1, rtpFloorBps: 8500, rtpCeilingBps: 9900, loosened: false, createdBy: 'migration', reason: expect.stringContaining('placeholder'), createdAt: expect.any(Date) }]);
  });

  it.each<[string, object, object]>([
    ['pays 2.7 % on a number, with bounds that allow it', { rtpBounds: { minBps: 0, maxBps: 9900 } }, { straight: 0 }],
    ['pays 100 % on a number, with bounds that allow it', { rtpBounds: { minBps: 8500, maxBps: 10_000 } }, { straight: 36 }],
    ['is sound, but allows itself less than the floor', { rtpBounds: { minBps: 8499, maxBps: 9900 } }, {}],
    ['is sound, but allows itself more than the ceiling', { rtpBounds: { minBps: 8500, maxBps: 9901 } }, {}],
  ])('refuse a configuration that %s', async (_what, over, payouts) => { expect((await refusedFor(roulette('wide', over, payouts))).reason).toBe('platform_rtp_bounds'); });

  it('accept one that uses them to the full', async () => {
    await k.service.configs.create(roulette('full', { rtpBounds: { minBps: 8500, maxBps: 9900 } }));
    await k.service.configs.create(roulette('narrow', { rtpBounds: { minBps: 9700, maxBps: 9750 } }));
  });
});

describe('changing them', () => {
  it('takes the next version, and is refused for anything that is not one', async () => {
    await expect(change({ version: 1 })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(change({ version: 3 })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { expected: 2 } });
    for (const bad of [{ rtpFloorBps: 9900 }, { rtpFloorBps: -1 }, { rtpCeilingBps: 10_001 }, { rtpFloorBps: 90.5 }, { createdBy: '' }, { reason: '' }, { reason: undefined }]) await expect(change({ version: 2, ...bad }), JSON.stringify(bad)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect(await platform().list()).toHaveLength(1);
  });

  it('to less strict ones needs the word for it, in either direction, and leaves a trace', async () => {
    for (const looser of [{ rtpFloorBps: 8499 }, { rtpCeilingBps: 9901 }, { rtpFloorBps: 8400, rtpCeilingBps: 9800 }]) {
      await expect(next(looser)).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { reason: 'loosening' } });
      await expect(next({ ...looser, loosen: false })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    }
    expect(await next({ rtpFloorBps: 8400, loosen: true })).toMatchObject({ version: 2, loosened: true, replayed: false });
    expect(await change({ version: 2, rtpFloorBps: 8400, loosen: true }), 'a retry').toMatchObject({ version: 2, replayed: true });
    await expect(change({ version: 2, rtpFloorBps: 8300, loosen: true })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(await next({ rtpFloorBps: 8500, rtpCeilingBps: 9900, loosen: true }), 'the word alone does not make it looser').toMatchObject({ version: 3, loosened: false });
    expect(await k.query(`select actor, action, target, detail from operator_actions where action = 'rtp_bounds_changed' order by id`)).toEqual([
      { actor: 'compliance', action: 'rtp_bounds_changed', target: 'platform@2', detail: { reason: 'licence', loosened: true, from: { rtpFloorBps: 8500, rtpCeilingBps: 9900 }, to: { rtpFloorBps: 8400, rtpCeilingBps: 9900 } } },
      { actor: 'compliance', action: 'rtp_bounds_changed', target: 'platform@3', detail: { reason: 'licence', loosened: false, from: { rtpFloorBps: 8400, rtpCeilingBps: 9900 }, to: { rtpFloorBps: 8500, rtpCeilingBps: 9900 } } },
    ]);
  });

  it('by two at once succeeds for one', async () => {
    const version = (await platform().current(k.db.pool)).version + 1;
    const all = await Promise.allSettled([9890, 9880].map((rtpCeilingBps) => change({ version, rtpCeilingBps })));
    expect(all.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await next({ loosen: true });
  });

  it('a stored version cannot be edited or removed', async () => {
    for (const sql of ['update platform_rtp_bounds set rtp_floor_bps = 0', 'delete from platform_rtp_bounds', 'truncate platform_rtp_bounds cascade']) await expect(k.query(sql), sql).rejects.toMatchObject({ code: '55000' });
  });
});

describe('a round', () => {
  it('names the version that it was opened under, for good', async () => {
    const { roundId } = await k.liveRound();
    const { version } = await platform().current(k.db.pool);
    expect((await k.round(roundId)).rtp_bounds_version).toBe(version);
    const [{ data }] = await k.query('select data from round_events where round_id = $1 and seq = 1', [roundId]);
    expect(data.rtpBounds).toEqual({ version, rtpFloorBps: 8500, rtpCeilingBps: 9900 });
    await expect(k.query('update rounds set rtp_bounds_version = 1 where round_id = $1', [roundId])).rejects.toMatchObject({ code: '55000' });
    await next({ rtpCeilingBps: 9890 });
    expect((await k.service.verifier.bundle(roundId))).toMatchObject({ platformRtp: { version, rtpFloorBps: 8500, rtpCeilingBps: 9900 }, verification: { ok: true } });
    await next({ loosen: true });
  });

  it('is not opened with a paytable that newer bounds forbid, while running ones are finished', async () => {
    const running = await k.liveRound();
    const player = k.player();
    await k.service.bets.place({ roundId: running.roundId, playerId: player, betKey: 'b', currency: 'USD', amount: 100n, selection: { type: 'red' } });
    // 36/37 is 97.297 %.
    const changed = await next({ rtpCeilingBps: 9729 });
    expect(changed.outside, 'whoever changes them is told what stops').toContain('roulette');
    expect(changed.outside).not.toContain('coin');
    k.skewMs = 30_000;
    expect(await k.service.advancer.advance(running.roundId)).toBe('SETTLED');
    expect(await k.service.rounds.openDue()).toBe(0);
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'openRound', retryable: false, causeMessage: expect.stringContaining('RTP') }));
    await expect(k.service.openInstant({ playerId: player, roundKey: 'x', tableId: 'solo' })).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { cause: 'platform_rtp_bounds' } });
    expect((await next({ rtpCeilingBps: 9730, loosen: true })).outside, 'the bounds of the configuration itself may be wider; what it pays counts').toEqual([]);
    expect(await k.service.rounds.openDue()).toBeGreaterThan(0);
    k.skewMs = 0;
    await next({ loosen: true });
  });
});

describe('verification', () => {
  const asOwner = async (table: string, sql: string, params: unknown[]) => { await k.query(`alter table ${table} disable trigger user`); try { await k.query(sql, params); } finally { await k.query(`alter table ${table} enable trigger user`); } };
  const codes = async (roundId: string) => (await k.service.verifier.verifyRound(roundId)).problems.map((p) => p.code);
  it('finds a round that names other bounds, none, or some that were not in force', async () => {
    const { roundId } = await k.liveRound();
    expect(await codes(roundId)).toEqual([]);
    await asOwner('rounds', 'update rounds set rtp_bounds_version = 1 where round_id = $1', [roundId]);
    expect(await codes(roundId)).toContain('rtp_bounds');
    await asOwner('rounds', 'update rounds set rtp_bounds_version = null where round_id = $1', [roundId]);
    expect(await codes(roundId)).toContain('rtp_bounds');
    const honest = await k.liveRound();
    const { version } = await platform().current(k.db.pool);
    await asOwner('platform_rtp_bounds', `update platform_rtp_bounds set created_at = now() + interval '1 hour' where version = $1`, [version]);
    expect(await codes(honest.roundId)).toEqual(['rtp_bounds']);
    await asOwner('platform_rtp_bounds', `update platform_rtp_bounds set created_at = now() - interval '1 second' where version = $1`, [version]);
    expect(await codes(honest.roundId)).toEqual([]);
    // Another version was in force already, and the round was opened under the old one all the same.
    const newer = await next({ rtpFloorBps: 8600 });
    expect(await codes(honest.roundId)).toEqual([]);
    await asOwner('platform_rtp_bounds', `update platform_rtp_bounds set created_at = now() - interval '1 hour' where version = $1`, [newer.version]);
    expect(await codes(honest.roundId)).toEqual(['rtp_bounds']);
    await next({ loosen: true });
  });
  it('finds bounds that were edited, and a paytable outside of them', async () => {
    const { roundId } = await k.liveRound();
    const { version } = await platform().current(k.db.pool);
    await asOwner('platform_rtp_bounds', 'update platform_rtp_bounds set rtp_floor_bps = 9000 where version = $1', [version]);
    expect(await codes(roundId)).toEqual(['rtp_bounds']);
    await asOwner('platform_rtp_bounds', 'update platform_rtp_bounds set rtp_floor_bps = 8500, rtp_ceiling_bps = 9700 where version = $1', [version]);
    const { problems } = await k.service.verifier.verifyRound(roundId);
    expect(problems.map((p) => p.detail).join()).toMatch(/straight/);
    await asOwner('platform_rtp_bounds', 'update platform_rtp_bounds set rtp_ceiling_bps = 9900 where version = $1', [version]);
    expect(await codes(roundId)).toEqual([]);
  });
});

it('over HTTP', async () => {
  const app = buildRgsApp(k.service);
  const versions = (await app.inject({ method: 'GET', url: '/v1/platform/rtp-bounds' })).json().versions;
  const body = { version: versions.length + 1, rtpFloorBps: 8600, rtpCeilingBps: 9900, createdBy: 'c', reason: 'r' };
  const post = (b: object) => app.inject({ method: 'POST', url: '/v1/platform/rtp-bounds', payload: b });
  expect((await post(body)).statusCode).toBe(201);
  expect((await post(body)).statusCode).toBe(200);
  expect((await post({ ...body, version: body.version + 1, rtpFloorBps: 8500 })).statusCode).toBe(400);
  expect((await post({ ...body, version: body.version + 1, rtpFloorBps: 8500, loosen: true })).json()).toMatchObject({ loosened: true, outside: [] });
  expect((await post({ ...body, extra: 1 })).statusCode).toBe(400);
  await app.close();
});
