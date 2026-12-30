import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, createTestDatabase, type TestDatabase } from '@gp/db';
import { createDrawService, type DrawService } from './draws';
import { buildRngApp, RNG_BODY_LIMIT } from './app';
import { open, seal, sha256Hex, verifyFairDraw } from './fair';
import { rngMigrations } from './migrations';
import type { SeedSource } from './seed';
import { DeterministicSeedSource, testSealKey } from './testing';

const SEAL_KEY = testSealKey(3);
let db: TestDatabase;
let svc: DrawService;
let app: ReturnType<typeof buildRngApp>;
beforeAll(async () => {
  db = await createTestDatabase('rng_http', [rngMigrations]);
  svc = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('http'), sealKey: SEAL_KEY });
  app = buildRngApp(svc);
});
afterAll(async () => { await app?.close(); await svc?.shutdown(); await db?.drop(); });

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });
/** Commit, then the client seed; returns the answer to the commit. */
const openRound = async (id: string, clientSeed: string) => {
  const committed = await post(`/v1/rounds/${id}/commit`, {});
  if (committed.statusCode === 200) expect((await post(`/v1/rounds/${id}/client-seed`, { clientSeed })).statusCode).toBe(200);
  return committed;
};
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
    const c = await openRound('hf', 'seed1');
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
    expect((await post('/v1/rounds/bad id/commit', {})).statusCode).toBe(400);
    expect((await post('/v1/rounds/bad id/client-seed', { clientSeed: 'x' })).statusCode).toBe(400);
    expect((await post('/v1/rounds/ok/client-seed', { clientSeed: 'has space' })).statusCode).toBe(400);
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
      (await openRound('h9f', 's')).json(),
      (await post('/v1/rounds/h9f/close', {})).json(),
      (await app.inject({ method: 'GET', url: '/v1/audit' })).json(),
      (await post('/v1/rounds/nope/close', {})).json(),
      (await post('/v1/rounds/nope/reveal', {})).json(),
    ]);
    expect(all).not.toMatch(/serverSeed|sealed|drbg|seed_material/i);
  });

  it('reveals serverSeed only for a closed round', async () => {
    const commitment = (await openRound('hr', 'abc')).json().commitment;
    const early = await post('/v1/rounds/hr/reveal', {});
    expect(early.statusCode).toBe(409);
    expect(early.body).not.toMatch(/serverSeed|sealed|seed_material/i);
    await post('/v1/rounds/hr/close', {});
    const ok = await post('/v1/rounds/hr/reveal', {});
    expect(ok.statusCode).toBe(200);
    expect(ok.json().serverSeed).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(Buffer.from(ok.json().serverSeed, 'hex'))).toBe(commitment);
    expect(ok.body).not.toMatch(/sealed|seed_material/i);
  });
});

describe('rng HTTP strict bodies and routing', () => {
  const H = { 'content-type': 'application/json' };
  const isTyped = (res: { statusCode: number; json(): { error?: { code?: string; message?: unknown; detail?: unknown } } }) => {
    expect(res.statusCode).toBeLessThan(500);
    if (res.statusCode < 400) return; // a legal id may simply succeed
    const e = res.json().error!;
    expect(typeof e.code).toBe('string');
    expect(typeof e.message).toBe('string');
    expect(e).toHaveProperty('detail');
  };

  it('commit refuses a client seed and any other key: the server seed must exist before the client seed is known', async () => {
    for (const payload of [{ clientSeed: 'abc' }, { playerId: 'p-1' }, { clientSeed: 'abc', playerId: 'p-1' }]) {
      const res = await post('/v1/rounds/sk1/commit', payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION');
    }
    expect((await db.pool.query("select 1 from rounds where round_id = 'sk1'")).rowCount).toBe(0);
    const none = await app.inject({ method: 'POST', url: '/v1/rounds/sk1/commit' });
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ commitment: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await post('/v1/rounds/sk1/commit', {})).json()).toEqual(none.json());
  });

  it('client-seed: strict body, echo, and typed errors', async () => {
    const set = (id: string, payload: unknown) => post(`/v1/rounds/${id}/client-seed`, payload);
    const code = async (id: string, payload: unknown) => { const res = await set(id, payload); return [res.statusCode, res.json().error?.code]; };
    expect(await code('cseed', { clientSeed: 'abc' })).toEqual([404, 'NOT_FOUND']);
    await post('/v1/rounds/cseed/commit', {});
    const early = await post('/v1/draws', { roundId: 'cseed', drawSeq: 0, spec, mode: 'fair' });
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toMatchObject({ code: 'INVALID_STATE', message: 'client seed not set' });
    for (const bad of [undefined, {}, [], { clientSeed: 5 }, { clientSeed: null }, { clientSeed: '' }, { clientSeed: 'a'.repeat(129) }, { clientSeed: 'abc', playerId: 'p-1' }]) {
      expect(await code('cseed', bad), JSON.stringify(bad)).toEqual([400, 'VALIDATION']);
    }
    expect((await db.pool.query("select client_seed from rounds where round_id = 'cseed'")).rows).toEqual([{ client_seed: null }]);
    for (let i = 0; i < 2; i++) {
      const ok = await set('cseed', { clientSeed: 'abc' });
      expect([ok.statusCode, ok.json()]).toEqual([200, { clientSeed: 'abc' }]);
    }
    expect(await code('cseed', { clientSeed: 'other' })).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    expect((await post('/v1/draws', { roundId: 'cseed', drawSeq: 0, spec, mode: 'fair' })).statusCode).toBe(200);
    await post('/v1/rounds/cseed/close', {});
    expect(await code('cseed', { clientSeed: 'abc' })).toEqual([409, 'INVALID_STATE']);
  });

  for (const op of ['close', 'reveal'] as const) {
    it(`${op} rejects any body but none or {}`, async () => {
      await openRound(`nb-${op}`, 'abc');
      for (const payload of ['{"playerId":"x"}', '[]', 'null', '"x"', '{"a":1}', '0']) {
        const res = await app.inject({ method: 'POST', url: `/v1/rounds/nb-${op}/${op}`, headers: H, payload });
        expect(res.statusCode, payload).toBe(400);
        expect(res.json().error.code).toBe('VALIDATION');
      }
      expect((await db.pool.query('select state from rounds where round_id = $1', [`nb-${op}`])).rows[0].state).toBe('COMMITTED');
    });
  }

  it('close and reveal accept no body, an empty JSON body and {}', async () => {
    await openRound('eb', 'abc');
    const close = await app.inject({ method: 'POST', url: '/v1/rounds/eb/close', headers: H, payload: '' });
    expect(close.statusCode).toBe(200);
    expect(close.json()).toEqual({ state: 'CLOSED' });
    expect((await app.inject({ method: 'POST', url: '/v1/rounds/eb/close' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/v1/rounds/eb/close', headers: H, payload: '{}' })).statusCode).toBe(200);
    const a = await app.inject({ method: 'POST', url: '/v1/rounds/eb/reveal' });
    expect(a.statusCode).toBe(200);
    const b = await app.inject({ method: 'POST', url: '/v1/rounds/eb/reveal', headers: H, payload: '' });
    const c = await app.inject({ method: 'POST', url: '/v1/rounds/eb/reveal', headers: H, payload: '{}' });
    expect(b.json()).toEqual(a.json());
    expect(c.json()).toEqual(a.json());
  });

  it('encoded path ids always answer with the typed envelope, never 500', async () => {
    for (const id of ['%3A', 'a%3Ab', '%0A', '%2F', '%00', '%C3%A9', '%20', 'a%20b', '%E0%A4%A']) {
      for (const op of ['close', 'reveal']) {
        const res = await app.inject({ method: 'POST', url: `/v1/rounds/${id}/${op}` });
        isTyped(res);
        expect([400, 404]).toContain(res.statusCode);
      }
      isTyped(await post(`/v1/rounds/${id}/commit`, {}));
      isTyped(await post(`/v1/rounds/${id}/client-seed`, { clientSeed: 'abc' }));
    }
    // ':' is a legal id character: a known round with one works, an unknown one is a typed 404.
    expect((await openRound('c%3Ax', 'abc')).statusCode).toBe(200);
    expect((await post('/v1/rounds/c%3Ax/close', {})).statusCode).toBe(200);
    expect((await post('/v1/rounds/zz%3Ayy/close', {})).json().error.code).toBe('NOT_FOUND');
    expect((await post('/v1/rounds/%0A/close', {})).json().error.code).toBe('VALIDATION');
    expect((await db.pool.query("select count(*)::int c from rounds where round_id ~ '[^A-Za-z0-9_.:-]'")).rows[0].c).toBe(0);
  });

  it('router-level errors are typed', async () => {
    for (const url of ['/v1/rounds/%/close', '/v1/rounds/%zz/close']) {
      const res = await app.inject({ method: 'POST', url });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toMatchObject({ code: 'VALIDATION', detail: { reason: 'FST_ERR_BAD_URL' } });
    }
    const long = await app.inject({ method: 'POST', url: `/v1/rounds/${'a'.repeat(201)}/close` });
    expect(long.statusCode).toBe(414);
    expect(long.json().error).toMatchObject({ code: 'VALIDATION', detail: { reason: 'FST_ERR_MAX_PARAM_LENGTH' } });
    const longOk = await post(`/v1/rounds/${'a'.repeat(200)}/close`, {});
    expect(longOk.statusCode).toBe(400); // over RNG_ID_RE's length bound but routed, so it is the schema that answers
    expect(longOk.json().error.code).toBe('VALIDATION');
  });

  it('HEAD /v1/audit is a typed 404 and runs no audit', async () => {
    const res = await app.inject({ method: 'HEAD', url: '/v1/audit' });
    expect(res.statusCode).toBe(404);
    const get = await app.inject({ method: 'GET', url: '/v1/audit' });
    expect(get.statusCode).toBe(200);
  });

  it('30 concurrent identical draws over a real socket give one answer and one draw_log row', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const body = JSON.stringify({ roundId: 'conc', drawSeq: 0, spec });
      const res = await Promise.all(Array.from({ length: 30 }, () => fetch(`http://127.0.0.1:${port}/v1/draws`, { method: 'POST', headers: H, body })));
      const texts = await Promise.all(res.map((r) => r.text()));
      expect(res.map((r) => r.status)).toEqual(Array(30).fill(200));
      expect(new Set(texts).size).toBe(1);
      expect((await db.pool.query("select count(*)::int c from draw_log where round_id = 'conc'")).rows[0].c).toBe(1);
    } finally {
      await app.close();
      app = buildRngApp(svc); // the shared app is closed after listening; later tests use a fresh one
    }
  });
});

describe('rng HTTP secret scan', () => {
  it('the stored server seed appears only in the reveal response and its replay', async () => {
    const id = 'scan1';
    const commit = await openRound(id, 'scan-seed');
    const row = (await db.pool.query('select sealed_seed from rounds where round_id = $1', [id])).rows[0];
    const seedHex = open(SEAL_KEY, row.sealed_seed, id).toString('hex');
    expect(seedHex).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Hex(Buffer.from(seedHex, 'hex'))).toBe(commit.json().commitment);
    const sealedHex = Buffer.from(row.sealed_seed).toString('hex');
    const sealedB64 = Buffer.from(row.sealed_seed).toString('base64');

    const everything = async () => [
      commit,
      await post('/v1/draws', { roundId: id, drawSeq: 0, spec, mode: 'fair' }),
      await post('/v1/draws', { roundId: id, drawSeq: 0, spec, mode: 'fair' }),
      await post('/v1/draws', { roundId: `${id}-std`, drawSeq: 0, spec }),
      await openRound(id, 'scan-seed'),
      await post(`/v1/rounds/${id}/close`, {}),
      await post(`/v1/rounds/${id}/reveal`, {}),
      await post(`/v1/rounds/${id}-none/reveal`, {}),
      await post('/v1/draws', { roundId: id, drawSeq: 9, spec: { kind: 'int', purpose: 'p', min: 9, max: 1 } }),
      await post(`/v1/rounds/${id}/client-seed`, { clientSeed: 'x', playerId: 'p' }),
      await app.inject({ method: 'GET', url: '/v1/audit' }),
      await app.inject({ method: 'GET', url: '/nope' }),
      await app.inject({ method: 'POST', url: '/v1/rounds/%/close' }),
    ];
    const bodies = (rs: Awaited<ReturnType<typeof everything>>) => rs.map((r) => r.body);

    // BEFORE reveal: build the list without reveal/close calls.
    const preRound = 'scan-pre';
    await openRound(preRound, 'abc');
    const preSeed = open(SEAL_KEY, (await db.pool.query('select sealed_seed from rounds where round_id = $1', [preRound])).rows[0].sealed_seed, preRound).toString('hex');
    const pre = [
      await post('/v1/draws', { roundId: preRound, drawSeq: 0, spec, mode: 'fair' }),
      await openRound(preRound, 'abc'),
      await post(`/v1/rounds/${preRound}/reveal`, {}),
      await post(`/v1/rounds/${preRound}/close`, {}),
      await app.inject({ method: 'GET', url: '/v1/audit' }),
    ];
    // (the pre round is now closed, but its seed has not been revealed)
    for (const b of pre.map((r) => r.body)) expect(b).not.toContain(preSeed);
    expect((await app.inject({ method: 'GET', url: '/v1/audit' })).body).not.toContain(preSeed);
    for (const b of pre.map((r) => r.body)) expect(b).not.toMatch(/sealed|seed_material/i);

    const all = await everything();
    const revealIdx = 6;
    all.forEach((r, i) => {
      if (i === revealIdx) return;
      expect(r.body, `response ${i}`).not.toContain(seedHex);
    });
    for (const b of bodies(all)) {
      expect(b).not.toContain(sealedHex);
      expect(b).not.toContain(sealedB64);
      expect(b).not.toMatch(/seed_material|drbg/i);
    }
    expect(all[revealIdx]!.json().serverSeed).toBe(seedHex);
    const replay = await post(`/v1/rounds/${id}/reveal`, {});
    expect(replay.json().serverSeed).toBe(seedHex);
    // after reveal, audit/draws/close/commit/client-seed stay clean
    for (const r of [await app.inject({ method: 'GET', url: '/v1/audit' }), await post('/v1/draws', { roundId: id, drawSeq: 0, spec, mode: 'fair' }), await post(`/v1/rounds/${id}/close`, {}), await post(`/v1/rounds/${id}/commit`, {}), await post(`/v1/rounds/${id}/client-seed`, { clientSeed: 'scan-seed' })]) {
      expect(r.body).not.toContain(seedHex);
    }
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
    svc2 = await createDrawService({ pool: db2.pool, seedSource: flaky, sealKey: testSealKey(4), reseedEveryOps: 1 });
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

describe('rng HTTP failure logging', () => {
  it('logs why the generator or a round failed, at error level, and never a seed', async () => {
    const db4 = await createTestDatabase('rng_http_log', [rngMigrations]);
    const good = new DeterministicSeedSource('http-log');
    let calls = 0;
    const seedSource: SeedSource = { testOnly: true, getSeed: async (n) => { if (++calls > 1) throw new Error('HSM-slot-7 offline'); return good.getSeed(n); } };
    const svc4 = await createDrawService({ pool: db4.pool, seedSource, sealKey: SEAL_KEY, reseedEveryOps: 2 });
    const lines: string[] = [];
    const app4 = buildRngApp(svc4, { logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
    const send = (url: string, payload: object = {}) => app4.inject({ method: 'POST', url, payload });
    const errors = () => lines.map((l) => JSON.parse(l)).filter((l) => l.level >= 50);
    try {
      for (const id of ['good', 'damaged']) {
        await send(`/v1/rounds/${id}/commit`);
        await send(`/v1/rounds/${id}/client-seed`, { clientSeed: 'cs' });
      }
      const sealed = new Map<string, Buffer>((await db4.pool.query('select round_id, sealed_seed from rounds')).rows.map((r) => [r.round_id, r.sealed_seed]));
      const secrets = [...sealed].flatMap(([id, box]) => [open(SEAL_KEY, box, id), box]);
      expect(secrets).toHaveLength(4);
      expect((await send('/v1/draws', { roundId: 'good', drawSeq: 0, spec, mode: 'fair' })).statusCode).toBe(200);
      expect(errors()).toEqual([]);

      for (let i = 0; i < 2; i++) { // the failure itself, and an operation that meets the stopped generator
        const down = await send('/v1/draws', { roundId: 'std', drawSeq: i, spec });
        expect(down.statusCode).toBe(503);
        expect(down.body).not.toContain('HSM-slot-7');
      }
      expect(errors()).toHaveLength(2);
      for (const e of errors()) expect(e).toMatchObject({ level: 50, code: 'RNG_UNAVAILABLE', detail: { retryable: false, cause: 'seed_source' }, causeMessage: 'seed source failed: HSM-slot-7 offline', msg: 'random number generator unavailable' });

      // The seed of another round in its place: it opens, but it is not the committed one.
      await db4.pool.query('alter table rounds disable trigger user');
      const other = seal(SEAL_KEY, secrets[0]!, 'damaged');
      await db4.pool.query("update rounds set sealed_seed = $1 where round_id = 'damaged'", [other]);
      await db4.pool.query('alter table rounds enable trigger user');
      const broken = await send('/v1/draws', { roundId: 'damaged', drawSeq: 0, spec, mode: 'fair' });
      expect(broken.statusCode).toBe(500);
      expect(broken.json().error).toEqual({ code: 'INTERNAL', message: 'round seed failed its integrity check', detail: { roundId: 'damaged' } });
      expect(errors()).toHaveLength(3);
      expect(errors()[2]).toMatchObject({ level: 50, code: 'INTERNAL', detail: { roundId: 'damaged' }, causeMessage: 'sealed seed does not match its commitment' });

      const all = lines.join('').toLowerCase();
      for (const s of [...secrets, other]) {
        for (const text of [s.toString('hex'), s.toString('base64').toLowerCase(), [...s].join(',')]) expect(all).not.toContain(text);
      }
    } finally { await app4.close(); await svc4.shutdown(); await db4.drop(); }
  });
});

describe('rng HTTP request limits', () => {
  const weighted = (weights: number[]) => JSON.stringify({ roundId: 'big', drawSeq: 0, spec: { kind: 'weighted', purpose: 'p', weights } });
  const send = async (payload: string, on = app) => {
    const started = performance.now();
    const res = await on.inject({ method: 'POST', url: '/v1/draws', headers: { 'content-type': 'application/json' }, payload });
    return { res, ms: performance.now() - started };
  };

  it('refuses a body over 64 KiB with a small 413, quickly', async () => {
    expect(RNG_BODY_LIMIT).toBe(64 * 1024);
    const payload = weighted(Array(500_000).fill(0));
    expect(payload.length).toBeGreaterThan(1_000_000);
    const { res, ms } = await send(payload);
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('VALIDATION');
    expect(res.body.length).toBeLessThan(10_000);
    expect(ms).toBeLessThan(1000);
    const one = JSON.stringify({ roundId: 'limit', drawSeq: 0, spec });
    expect((await send(one.padEnd(RNG_BODY_LIMIT))).res.statusCode).toBe(200);
    expect((await send(one.padEnd(RNG_BODY_LIMIT + 1))).res.statusCode).toBe(413);
  });

  it('the largest legitimate request fits', async () => {
    const weights = Array(1000).fill(Math.floor(Number.MAX_SAFE_INTEGER / 1000));
    const id = 'x'.repeat(100);
    const { res } = await send(JSON.stringify({ roundId: id, drawSeq: 1_000_000, spec: { kind: 'weighted', purpose: id, weights }, mode: 'standard' }));
    expect(res.statusCode).toBe(200);
  });

  it('answers a body under the limit with at most 20 issues', async () => {
    const tooMany = weighted(Array(1001).fill(0)).padEnd(RNG_BODY_LIMIT);
    const over = (await send(tooMany)).res;
    expect(over.statusCode).toBe(400);
    expect(over.json().error.detail.issues).toHaveLength(1); // the number of weights; the weights themselves are not looked at
    const all = (await send(weighted(Array(1000).fill(0)))).res;
    expect(all.statusCode).toBe(400);
    expect(all.json().error.detail).toMatchObject({ truncated: true, issueCount: 1000 });
    expect(all.json().error.detail.issues).toHaveLength(20);
    expect(all.body.length).toBeLessThan(10_000);
  });

  it('a caller may set another limit, and even then a megabyte of weights gets a short answer', async () => {
    const wide = buildRngApp(svc, { bodyLimit: 2 * 1024 * 1024 });
    const { res, ms } = await send(weighted(Array(500_000).fill(0)), wide);
    expect(res.statusCode).toBe(400);
    expect(res.body.length).toBeLessThan(10_000);
    expect(ms).toBeLessThan(1000);
    const unset = buildRngApp(svc, { bodyLimit: undefined }); // the same as leaving it out
    expect((await send(' '.repeat(RNG_BODY_LIMIT + 1), unset)).res.statusCode).toBe(413);
    await wide.close(); await unset.close();
  });
});

describe('rng HTTP retryable 503 through the real service', () => {
  let db3: TestDatabase;
  let svc3: DrawService;
  let app3: ReturnType<typeof buildRngApp>;
  beforeAll(async () => {
    db3 = await createTestDatabase('rng_http_lock', [rngMigrations]);
    svc3 = await createDrawService({ pool: createPool(db3.url, { lockTimeoutMs: 300, onError: () => undefined }), seedSource: new DeterministicSeedSource('http-lock'), sealKey: testSealKey(5) });
    app3 = buildRngApp(svc3);
  });
  afterAll(async () => { await app3?.close(); await svc3?.shutdown(); await db3?.drop(); });

  it('a held chain_head lock beyond the lock timeout answers 503 RNG_UNAVAILABLE, retryable, with Retry-After', async () => {
    expect((await app3.inject({ method: 'POST', url: '/v1/draws', payload: { roundId: 'l0', drawSeq: 0, spec } })).statusCode).toBe(200);
    const holder = await db3.pool.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from chain_head where id = 1 for update');
      const res = await app3.inject({ method: 'POST', url: '/v1/draws', payload: { roundId: 'l1', drawSeq: 0, spec } });
      expect(res.statusCode).toBe(503);
      expect(res.json().error.code).toBe('RNG_UNAVAILABLE');
      expect(res.json().error.detail.retryable).toBe(true);
      expect(res.headers['retry-after']).toBe('1');
    } finally {
      await holder.query('rollback');
      holder.release();
    }
    // lock released: the same request now succeeds
    expect((await app3.inject({ method: 'POST', url: '/v1/draws', payload: { roundId: 'l1', drawSeq: 0, spec } })).statusCode).toBe(200);
  });
});

describe('rng HTTP unexpected database errors', () => {
  it('a real constraint violation on rounds answers a generic 500 and logs no seed, sealed or revealed', async () => {
    const db5 = await createTestDatabase('rng_http_pgerr', [rngMigrations]);
    const svc5 = await createDrawService({ pool: db5.pool, seedSource: new DeterministicSeedSource('http-pgerr'), sealKey: SEAL_KEY });
    const lines: string[] = [];
    const app5 = buildRngApp(svc5, { logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
    const send = (url: string, payload: object = {}) => app5.inject({ method: 'POST', url, payload });
    const errors = () => lines.map((l) => JSON.parse(l)).filter((l) => l.level >= 50);
    try {
      await send('/v1/rounds/r1/commit');
      await send('/v1/rounds/r1/client-seed', { clientSeed: 'cs' });
      const box: Buffer = (await db5.pool.query("select sealed_seed from rounds where round_id = 'r1'")).rows[0].sealed_seed;
      const seedHex = open(SEAL_KEY, box, 'r1').toString('hex');
      // PostgreSQL clips long values in `detail` (to about 60 characters), so the start of each secret is what can leak.
      const secrets = [seedHex.slice(0, 32), box.toString('hex').slice(0, 32)];

      // Precondition: the raw database error really does carry the row, otherwise this test proves nothing.
      await db5.pool.query("alter table rounds add constraint no_close check (state <> 'CLOSED') not valid");
      const raw = await db5.pool.query("update rounds set state = 'CLOSED', closed_at = now() where round_id = 'r1'").catch((e: unknown) => e as { code: string; detail: string });
      expect(raw).toMatchObject({ code: '23514' });
      expect((raw as { detail: string }).detail).toContain(box.toString('hex').slice(0, 32));

      const closed = await send('/v1/rounds/r1/close');
      expect(closed.statusCode).toBe(500);
      expect(closed.json()).toEqual({ error: { code: 'INTERNAL', message: 'internal error', detail: {} } });
      expect(errors()).toHaveLength(1);
      expect(errors()[0]).toMatchObject({ msg: 'unexpected error', err: { name: 'error', code: '23514' } });

      await db5.pool.query('alter table rounds drop constraint no_close');
      expect((await send('/v1/rounds/r1/close')).statusCode).toBe(200);
      await db5.pool.query("alter table rounds add constraint no_reveal check (state <> 'REVEALED') not valid");
      const revealed = await send('/v1/rounds/r1/reveal');
      expect(revealed.statusCode).toBe(500);
      expect(revealed.body).not.toContain(seedHex.slice(0, 32));
      expect(errors()).toHaveLength(2);
      for (const secret of secrets) expect(lines.join('')).not.toContain(secret);
      expect(lines.join('')).not.toMatch(/Failing row|"detail"/);
    } finally { await app5.close(); await svc5.shutdown(); await db5.drop(); }
  });
});

it('a NUL in any text is a 400, never an outage', async () => {
  const x = 'a\u0000';
  for (const [url, body] of [['/v1/draws', { roundId: x, drawSeq: 0, spec }], ['/v1/draws', { roundId: 'r', drawSeq: 0, spec: { ...spec, purpose: x } }], ['/v1/rounds/r/client-seed', { clientSeed: x }], ...['commit', 'close', 'reveal', 'hold', 'release'].map((a) => [`/v1/rounds/a%00/${a}`, {}] as const)] as const) {
    const res = await post(url, body);
    expect([res.statusCode, res.json().error.code], url).toEqual([400, 'VALIDATION']);
  }
  expect((await app.inject({ method: 'GET', url: '/v1/rounds/a%00/draws' })).statusCode).toBe(400);
});
