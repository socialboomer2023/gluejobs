import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, type DrawSpec } from '@gp/contracts';
import { buildRngApp } from './app';
import { createDrawService, MAX_LISTED_DRAWS, type DrawService } from './draws';
import { rngMigrations } from './migrations';
import { DeterministicSeedSource, testSealKey } from './testing';

let db: TestDatabase;
let service: DrawService;
beforeAll(async () => {
  db = await createTestDatabase('rng_list', [rngMigrations]);
  service = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('list'), sealKey: testSealKey(5) });
});
afterAll(async () => { await service?.shutdown(); await db?.drop(); });

const wheel: DrawSpec = { kind: 'int', purpose: 'spin', min: 0, max: 36 };

it('lists every draw of the round and of no other, in the order of the log, with what was asked for', async () => {
  const die: DrawSpec = { kind: 'int', purpose: 'die', min: 1, max: 6 };
  const a = await service.draw({ roundId: 'l1', drawSeq: 1, spec: wheel });
  await service.draw({ roundId: 'l10', drawSeq: 0, spec: wheel });
  const b = await service.draw({ roundId: 'l1', drawSeq: 0, spec: die });
  const { rows } = await db.pool.query("select hash, created_at from draw_log where round_id = 'l1' order by seq");
  expect(await service.listDraws('l1')).toEqual([{ ...a, spec: wheel, hash: rows[0].hash, createdAt: rows[0].created_at.toISOString() }, { ...b, spec: die, hash: rows[1].hash, createdAt: rows[1].created_at.toISOString() }]);
  expect(b.seq, 'the position in the log only grows').toBeGreaterThan(a.seq);
});

it('gives an empty list for a round without draws, and never makes one', async () => {
  await service.commit('l2');
  expect(await service.listDraws('l2')).toEqual([]);
  expect(await service.listDraws('never-heard-of')).toEqual([]);
  await service.setClientSeed('l2', 'mine');
  const d = await service.draw({ roundId: 'l2', drawSeq: 0, spec: wheel, mode: 'fair' });
  expect(await service.listDraws('l2')).toMatchObject([{ drawId: d.drawId, mode: 'fair', value: d.value }]);
});

it('refuses to list more than the maximum instead of cutting the list off', async () => {
  expect(MAX_LISTED_DRAWS).toBe(1000);
  const few = service as unknown as { listDrawsTx(id: string, max: number): Promise<unknown[]> };
  expect(await few.listDrawsTx('l1', 2)).toHaveLength(2);
  await expect(few.listDrawsTx('l1', 1)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { max: 1 } });
});

it.each([['value', "to_jsonb((value::int + 1) % 37)"], ['request', `'{"kind":"int","purpose":"spin","min":0,"max":35}'::jsonb`], ['prev_hash', "repeat('a', 64)"]])('refuses to pass on an entry whose %s was changed', async (column, value) => {
  const id = `edited-${column}`;
  await service.draw({ roundId: id, drawSeq: 0, spec: wheel });
  await db.pool.query('alter table draw_log disable trigger draw_log_immutable');
  await db.pool.query(`update draw_log set ${column} = ${value} where round_id = $1`, [id]);
  await db.pool.query('alter table draw_log enable trigger draw_log_immutable');
  await expect(service.listDraws(id)).rejects.toMatchObject({ code: ErrorCode.INTERNAL });
});

it('over HTTP', async () => {
  const app = buildRngApp(service);
  const get = (id: string) => app.inject({ method: 'GET', url: `/v1/rounds/${id}/draws` });
  expect((await get('l1')).json()).toEqual({ draws: await service.listDraws('l1') });
  expect((await get('bad%20id')).statusCode).toBe(400);
  await app.close();
});
