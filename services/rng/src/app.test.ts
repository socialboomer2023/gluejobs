import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { createDrawService, type DrawService } from './draws';
import { buildRngApp } from './app';
import { verifyFairDraw } from './fair';
import { rngMigrations } from './migrations';
import type { SeedSource } from './seed';
import { DeterministicSeedSource } from './testing';

let db: TestDatabase;
let svc: DrawService;
let app: ReturnType<typeof buildRngApp>;
beforeAll(async () => {
  db = await createTestDatabase('rng_http', [rngMigrations]);
  svc = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('http'), sealKey: Buffer.alloc(32, 3) });
  app = buildRngApp(svc);
});
afterAll(async () => { await app?.close(); await svc?.shutdown(); await db?.drop(); });

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
const spec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };

describe('rng HTTP', () => {
  it('draws, replays and serves the audit', async () => {
    const a = await post('/v1/draws', { roundId: 'h1', drawSeq: 0, spec });
    expect(a.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ roundId: 'h1', purpose: 'wheel', mode: 'standard' });
    expect((await post('/v1/draws', { roundId: 'h1', drawSeq: 0, spec })).json()).toEqual(a.json());
    expect((await app.inject({ method: 'GET', url: '/v1/audit' })).json()).toMatchObject({ ok: true, chainOk: true, headMatches: true });
  });

  it('runs a provably fair round end to end over HTTP', async () => {
    const c = await post('/v1/rounds/hf/commit', { clientSeed: 'seed1' });
    expect(c.statusCode).toBe(200);
    const { commitment } = c.json();
    const d = (await post('/v1/draws', { roundId: 'hf', drawSeq: 0, spec, mode: 'fair' })).json();
    expect((await post('/v1/rounds/hf/reveal', {})).statusCode).toBe(409);
    expect((await post('/v1/rounds/hf/close', {})).json()).toEqual({ state: 'CLOSED' });
    const r = (await post('/v1/rounds/hf/reveal', {})).json();
    expect(verifyFairDraw({ serverSeedHex: r.serverSeed, commitment, clientSeed: 'seed1', roundId: 'hf', drawSeq: 0, spec: spec as never, claimed: d.value })).toBe(true);
  });

  it('returns typed errors', async () => {
    const bad = await post('/v1/draws', { roundId: 'x', drawSeq: 0, spec: { kind: 'int', purpose: 'p', min: 9, max: 1 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION');
    const clash = await post('/v1/draws', { roundId: 'h1', drawSeq: 0, spec: { ...spec, max: 5 } });
    expect(clash.statusCode).toBe(409);
    expect(clash.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await post('/v1/rounds/nope/close', {})).json().error.code).toBe('NOT_FOUND');
    expect((await post('/v1/rounds/bad id/commit', { clientSeed: 'x' })).statusCode).toBe(400);
    expect((await post('/v1/rounds/ok/commit', { clientSeed: 'has space' })).statusCode).toBe(400);
    const malformed = await app.inject({ method: 'POST', url: '/v1/draws', headers: { 'content-type': 'application/json' }, payload: '{' });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('VALIDATION');
  });

  it('rejects unknown body keys with VALIDATION and logs nothing', async () => {
    const count = async () => (await db.pool.query('select count(*)::int as c from draw_log')).rows[0].c as number;
    const before = await count();
    const res = await post('/v1/draws', { roundId: 'pk', drawSeq: 0, spec, playerId: 'p-1' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
    expect(await count()).toBe(before);
  });

  it('exposes no seed or state through any response', async () => {
    const all = JSON.stringify([
      (await post('/v1/draws', { roundId: 'h9', drawSeq: 0, spec })).json(),
      (await post('/v1/rounds/h9f/commit', { clientSeed: 's' })).json(),
      (await post('/v1/rounds/h9f/close', {})).json(),
      (await app.inject({ method: 'GET', url: '/v1/audit' })).json(),
      (await post('/v1/rounds/nope/close', {})).json(),
      (await post('/v1/rounds/nope/reveal', {})).json(),
    ]);
    expect(all).not.toMatch(/serverSeed|sealed|drbg|seed_material/i);
  });

  it('reveals serverSeed only for a closed round', async () => {
    await post('/v1/rounds/hr/commit', { clientSeed: 'abc' });
    const early = await post('/v1/rounds/hr/reveal', {});
    expect(early.statusCode).toBe(409);
    expect(early.body).not.toMatch(/serverSeed|sealed|seed_material/i);
    await post('/v1/rounds/hr/close', {});
    const ok = await post('/v1/rounds/hr/reveal', {});
    expect(ok.statusCode).toBe(200);
    expect(ok.json().serverSeed).toMatch(/^[0-9a-f]+$/);
    expect(ok.body).not.toMatch(/sealed|seed_material/i);
  });
});

describe('rng HTTP when the engine is unavailable', () => {
  let db2: TestDatabase;
  let svc2: DrawService;
  let app2: ReturnType<typeof buildRngApp>;
  beforeAll(async () => {
    db2 = await createTestDatabase('rng_http_down', [rngMigrations]);
    const good = new DeterministicSeedSource('http-down');
    let calls = 0;
    const flaky: SeedSource = { testOnly: true, getSeed: async (n) => { if (++calls > 1) throw new Error('entropy source down'); return good.getSeed(n); } };
    svc2 = await createDrawService({ pool: db2.pool, seedSource: flaky, sealKey: Buffer.alloc(32, 4), reseedEveryOps: 1 });
    app2 = buildRngApp(svc2);
  });
  afterAll(async () => { await app2?.close(); await svc2?.shutdown(); await db2?.drop(); });

  it('answers 503 RNG_UNAVAILABLE and does not leak the cause', async () => {
    let res;
    for (let i = 0; i < 4; i++) {
      res = await app2.inject({ method: 'POST', url: '/v1/draws', payload: { roundId: 'down', drawSeq: i, spec } });
      if (res.statusCode !== 200) break;
    }
    expect(res!.statusCode).toBe(503);
    expect(res!.json().error.code).toBe('RNG_UNAVAILABLE');
    expect(res!.body).not.toMatch(/entropy source down|serverSeed|sealed|seed_material/i);
  });
});
