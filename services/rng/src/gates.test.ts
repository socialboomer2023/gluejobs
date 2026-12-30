import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, type DrawSpec } from '@gp/contracts';
import { buildRngApp } from './app';
import { createDrawService, type DrawService } from './draws';
import { rngMigrations } from './migrations';
import { DeterministicSeedSource, testSealKey } from './testing';

let db: TestDatabase;
let service: DrawService;
beforeAll(async () => {
  db = await createTestDatabase('rng_gates', [rngMigrations]);
  service = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('gates'), sealKey: testSealKey(6) });
});
afterAll(async () => { await service?.shutdown(); await db?.drop(); });

const wheel: DrawSpec = { kind: 'int', purpose: 'spin', min: 0, max: 36 };
const draw = (roundId: string, drawSeq = 0, mode?: 'fair') => service.draw({ roundId, drawSeq, spec: wheel, ...(mode ? { mode } : {}) });
const notReleased = (roundId: string) => ({ code: ErrorCode.INVALID_STATE, detail: { reason: 'round_not_released', roundId } });
const logged = async (roundId: string) => (await db.pool.query('select 1 from draw_log where round_id = $1', [roundId])).rowCount;
const head = async () => Number((await db.pool.query('select last_seq from chain_head')).rows[0].last_seq);

describe('a round on hold', () => {
  it('is not drawn before it is released, and is afterwards', async () => {
    await service.hold('h1');
    await expect(draw('h1')).rejects.toMatchObject(notReleased('h1'));
    expect(await logged('h1')).toBe(0);
    await draw('other'); // rounds that nobody has put on hold are drawn as ever
    const before = await head();
    expect(await service.release('h1')).toEqual({ roundId: 'h1', held: true, afterSeq: before, releasedAt: expect.stringMatching(/Z$/) });
    const d = await draw('h1');
    expect(d.seq).toBeGreaterThan(before);
    expect(await draw('h1')).toEqual(d);
  });
  it('is not drawn in the fair mode either, although its seeds are complete', async () => {
    await service.hold('h2');
    await service.commit('h2');
    await service.setClientSeed('h2', 'mine');
    await expect(draw('h2', 0, 'fair')).rejects.toMatchObject(notReleased('h2'));
    await service.release('h2');
    expect(await draw('h2', 0, 'fair')).toMatchObject({ mode: 'fair' });
  });
  it('can be put on hold and released again and again with the same answer', async () => {
    expect(await service.hold('h3')).toEqual({ roundId: 'h3', held: true });
    expect(await service.hold('h3')).toEqual({ roundId: 'h3', held: true });
    const first = await service.release('h3');
    await draw('h3');
    await draw('elsewhere');
    expect(await service.release('h3'), 'the first release counts').toEqual(first);
    expect((await db.pool.query(`select action from round_gates where round_id = 'h3' order by id`)).rows).toEqual([{ action: 'hold' }, { action: 'release' }]);
  });
  it('by many at once is one hold and one release', async () => {
    await Promise.all(Array.from({ length: 8 }, () => service.hold('h4')));
    const all = await Promise.all(Array.from({ length: 8 }, () => service.release('h4')));
    expect(new Set(all.map((r) => JSON.stringify(r))).size).toBe(1);
  });
  it('cannot begin when there are draws or a release already: it would prove nothing', async () => {
    await draw('h5');
    await expect(service.hold('h5')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'round_has_draws' } });
    await service.release('h6');
    await expect(service.hold('h6')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'round_already_released' } });
  });
  it('a release without a hold says so', async () => { expect(await service.release('h7')).toMatchObject({ held: false }); });
  it('is respected by the database itself', async () => {
    await service.hold('h8');
    await expect(db.pool.query(
      `insert into draw_log (draw_id, round_id, purpose, draw_seq, mode, request_hash, request, value, reseed_event_id, prev_hash, hash, created_at) values (gen_random_uuid(), 'h8', 'spin', 0, 'standard', 'x', '{}', '1', 'e', 'p', 'h', now())`,
    )).rejects.toMatchObject({ code: '55000' });
  });
});

describe('the record of holds and releases', () => {
  it('cannot be changed', async () => {
    for (const sql of [`update round_gates set after_seq = 0`, 'delete from round_gates', 'truncate round_gates']) await expect(db.pool.query(sql), sql).rejects.toMatchObject({ code: '55000' });
  });
  const asOwner = async (sql: string) => { await db.pool.query('alter table round_gates disable trigger user'); try { await db.pool.query(sql); } finally { await db.pool.query('alter table round_gates enable trigger user'); } };
  it('is chained, and the audit notices what was done to it', async () => {
    expect(await service.audit()).toMatchObject({ ok: true, gateChainOk: true, gateHeadMatches: true, gateBrokenAtId: null, gateProblems: [] });
    const { rows: [r] } = await db.pool.query(`select id, after_seq from round_gates where round_id = 'h1' and action = 'release'`);
    await asOwner(`update round_gates set after_seq = after_seq + 1 where id = ${r.id}`);
    expect(await service.audit()).toMatchObject({ ok: false, gateChainOk: false, gateBrokenAtId: Number(r.id), gateProblems: [{ roundId: 'h1', problem: expect.stringContaining('before') }] });
    await asOwner(`update round_gates set after_seq = ${r.after_seq} where id = ${r.id}`);
    expect((await service.audit()).ok).toBe(true);
    const { rows: [last] } = await db.pool.query('select * from round_gates order by id desc limit 1');
    await asOwner(`delete from round_gates where id = ${last.id}`);
    expect(await service.audit()).toMatchObject({ ok: false, gateChainOk: false, gateHeadMatches: false });
    await asOwner(`insert into round_gates select * from json_populate_record(null::round_gates, '${JSON.stringify(last)}')`);
    expect((await service.audit()).ok).toBe(true);
  });
  it('a draw of a round that was never released is found', async () => {
    await service.hold('h9');
    await db.pool.query('alter table draw_log disable trigger draw_log_gate');
    const guarded = service as unknown as { assertReleased(): Promise<void> };
    guarded.assertReleased = async () => undefined;
    try { await draw('h9'); } finally { delete (guarded as { assertReleased?: unknown }).assertReleased; await db.pool.query('alter table draw_log enable trigger draw_log_gate'); }
    expect(await service.audit()).toMatchObject({ ok: false, gateChainOk: true, gateProblems: [{ roundId: 'h9', problem: expect.stringContaining('never released') }] });
  });
});

it('over HTTP', async () => {
  const app = buildRngApp(service);
  const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, ...(payload ? { payload } : {}) });
  expect((await post('/v1/rounds/w1/hold')).json()).toEqual({ roundId: 'w1', held: true });
  const refused = await post('/v1/draws', { roundId: 'w1', drawSeq: 0, spec: wheel });
  expect([refused.statusCode, refused.json()]).toEqual([409, { error: { code: 'INVALID_STATE', message: expect.any(String), detail: { reason: 'round_not_released', roundId: 'w1' } } }]);
  expect((await post('/v1/rounds/w1/release')).json()).toMatchObject({ roundId: 'w1', held: true, afterSeq: expect.any(Number) });
  expect((await post('/v1/draws', { roundId: 'w1', drawSeq: 0, spec: wheel })).statusCode).toBe(200);
  for (const action of ['hold', 'release']) {
    expect((await post(`/v1/rounds/bad%20id/${action}`)).statusCode).toBe(400);
    expect((await post(`/v1/rounds/w2/${action}`, { force: true })).statusCode).toBe(400);
  }
  await app.close();
});
