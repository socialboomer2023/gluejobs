import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, createServer, type Socket } from 'node:net';
import { fingerprint } from '@gp/idempotency';
import { createPool, createTestDatabase, type Pool, type TestDatabase } from '@gp/db';
import { ErrorCode, PlatformError, type DrawSpec } from '@gp/contracts';
import { AUDIT_PAGE_SIZE, computeHash, createDrawService, GENESIS_HASH, RESEED_ORDER_TOLERANCE_MS, toPlatformError, type CreateDrawServiceOptions, type DrawService } from './draws';
import { EngineFailureError, EngineUnavailableError, type RngEngine } from './engine';
import { seal, sha256Hex, verifyFairDraw } from './fair';
import { rngMigrations } from './migrations';
import type { SeedSource } from './seed';
import { DeterministicSeedSource } from './testing';

let db: TestDatabase;
let svc: DrawService;
const sealKey = Buffer.alloc(32, 5);

beforeAll(async () => {
  db = await createTestDatabase('rng', [rngMigrations]);
  svc = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('draws'), sealKey, reseedEveryOps: 50 });
});
afterAll(async () => { await svc?.shutdown(); await db?.drop(); });

let n = 0;
const round = () => `round-${++n}`;
const wheel: DrawSpec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };

describe('standard draws', () => {
  it('returns values in range for every draw kind', async () => {
    const r = round();
    const spin = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel });
    expect(spin.value).toBeGreaterThanOrEqual(0);
    expect(spin.value).toBeLessThanOrEqual(36);
    const deck = await svc.draw({ roundId: r, drawSeq: 0, spec: { kind: 'shuffle', purpose: 'deck', n: 52 } });
    expect([...(deck.value as number[])].sort((a, b) => a - b)).toEqual(Array.from({ length: 52 }, (_, i) => i));
    const seg = await svc.draw({ roundId: r, drawSeq: 0, spec: { kind: 'weighted', purpose: 'segment', weights: [1, 2, 3] } });
    expect([0, 1, 2]).toContain(seg.value);
    const raw = await svc.draw({ roundId: r, drawSeq: 0, spec: { kind: 'bytes', purpose: 'raw', n: 8 } });
    expect(raw.value).toMatch(/^[0-9a-f]{16}$/);
    expect(deck.seq).toBeGreaterThan(spin.seq);
  });

  it('is idempotent per (round, purpose, drawSeq): a retry returns the stored draw and consumes nothing', async () => {
    const r = round();
    const first = await svc.draw({ roundId: r, drawSeq: 3, spec: wheel });
    const again = await svc.draw({ roundId: r, drawSeq: 3, spec: wheel });
    expect(again).toEqual(first);
    const count = await db.pool.query('select count(*)::int as c from draw_log where round_id = $1', [r]);
    expect(count.rows[0].c).toBe(1);
  });

  it('refuses a different request under the same key', async () => {
    const r = round();
    await svc.draw({ roundId: r, drawSeq: 0, spec: wheel });
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: { ...wheel, max: 37 } })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('keeps different purposes and sequence numbers independent', async () => {
    const r = round();
    const a = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel });
    const b = await svc.draw({ roundId: r, drawSeq: 1, spec: wheel });
    const c = await svc.draw({ roundId: r, drawSeq: 0, spec: { ...wheel, purpose: 'bonus' } });
    expect(new Set([a.drawId, b.drawId, c.drawId]).size).toBe(3);
  });

  it('rejects invalid requests with VALIDATION and writes nothing', async () => {
    const before = (await db.pool.query('select count(*)::int as c from draw_log')).rows[0].c;
    const bad: unknown[] = [
      { roundId: 'has space', drawSeq: 0, spec: wheel },
      { roundId: 'r', drawSeq: -1, spec: wheel },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'int', purpose: 'p', min: 5, max: 1 } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'shuffle', purpose: 'p', n: 0 } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'weighted', purpose: 'p', weights: [] } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'bytes', purpose: 'p', n: 100_000 } },
      { roundId: 'r', drawSeq: 0, spec: { kind: 'nope', purpose: 'p' } },
      { roundId: 'r', drawSeq: 0, spec: { ...wheel, purpose: 'bad purpose' } },
    ];
    for (const req of bad) await expect(svc.draw(req as never)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect((await db.pool.query('select count(*)::int as c from draw_log')).rows[0].c).toBe(before);
  });

  it('chains concurrent draws linearly and the audit is clean', async () => {
    const r = round();
    await Promise.all(Array.from({ length: 40 }, (_, i) => svc.draw({ roundId: r, drawSeq: i, spec: wheel })));
    const rows = (await db.pool.query('select seq, prev_hash, hash from draw_log order by seq')).rows;
    for (let i = 1; i < rows.length; i++) expect(rows[i].prev_hash).toBe(rows[i - 1].hash);
    expect(await svc.audit()).toMatchObject({ chainOk: true, headMatches: true, brokenAtSeq: null, fairMismatches: [] });
  });

  it('records a reseed commitment (a hash) for the initial seed and every scheduled reseed', async () => {
    const before = (await db.pool.query('select count(*)::int as c from reseed_log')).rows[0].c;
    const s = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('reseeds'), sealKey, reseedEveryOps: 3 });
    for (let i = 0; i < 7; i++) await s.draw({ roundId: 'reseed-round', drawSeq: i, spec: wheel });
    await s.shutdown();
    const rows = (await db.pool.query('select reason, commitment from reseed_log order by id offset $1', [before])).rows;
    expect(rows.map((r) => r.reason)).toEqual(['init', 'schedule', 'schedule']); // before ops 1, 4 and 7
    for (const r of rows) expect(r.commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(rows.map((r) => r.commitment)).size).toBe(3);
  });
});

describe('append-only log and audit', () => {
  it('refuses update, delete and truncate on both logs', async () => {
    await svc.draw({ roundId: round(), drawSeq: 0, spec: wheel });
    await expect(db.pool.query("update draw_log set value = '1'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('delete from draw_log')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate draw_log')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query("update reseed_log set reason = 'manual'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate reseed_log')).rejects.toMatchObject({ code: '55000' });
  });

  const withTamperDb = async (label: string, body: (s: DrawService, pool: TestDatabase['pool']) => Promise<void>) => {
    const t = await createTestDatabase(label, [rngMigrations]);
    try {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(label), sealKey });
      for (let i = 0; i < 5; i++) await s.draw({ roundId: 'tr', drawSeq: i, spec: wheel });
      expect(await s.audit()).toMatchObject({ chainOk: true, entries: 5 });
      await t.pool.query('alter table draw_log disable trigger draw_log_immutable'); // what an owner or superuser could do
      await body(s, t.pool);
      await s.shutdown();
    } finally {
      await t.drop();
    }
  };

  it('detects an edited value and an edited link', async () => {
    await withTamperDb('rng_edit', async (s, pool) => {
      await pool.query("update draw_log set value = '99' where seq = 3");
      expect(await s.audit()).toMatchObject({ chainOk: false, brokenAtSeq: 3 });
    });
    await withTamperDb('rng_link', async (s, pool) => {
      await pool.query("update draw_log set prev_hash = repeat('1', 64) where seq = 4");
      expect(await s.audit()).toMatchObject({ chainOk: false, brokenAtSeq: 4 });
    });
  });

  it('detects tail truncation and a deleted middle entry', async () => {
    await withTamperDb('rng_tail', async (s, pool) => {
      await pool.query('delete from draw_log where seq = 5');
      expect(await s.audit()).toMatchObject({ chainOk: false, headMatches: false, brokenAtSeq: null });
      await pool.query('delete from draw_log where seq = 2');
      expect(await s.audit()).toMatchObject({ chainOk: false, brokenAtSeq: 3 });
    });
  });
});

describe('provably fair rounds', () => {
  it('commit, draw, close, reveal: every logged fair draw verifies against the commitment', async () => {
    const r = round();
    const { commitment } = await svc.commit(r, 'player-seed');
    expect(commitment).toMatch(/^[0-9a-f]{64}$/);
    expect((await svc.commit(r, 'player-seed')).commitment).toBe(commitment); // idempotent
    const specs: DrawSpec[] = [wheel, { kind: 'shuffle', purpose: 'deck', n: 52 }, { kind: 'weighted', purpose: 'seg', weights: [5, 1, 1] }];
    const draws = [];
    for (const [i, spec] of specs.entries()) draws.push({ spec, drawSeq: i, res: await svc.draw({ roundId: r, drawSeq: i, spec, mode: 'fair' }) });
    expect(draws.every((d) => d.res.mode === 'fair')).toBe(true);
    expect((await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).value).toBe(draws[0]!.res.value); // replay

    await expect(svc.reveal(r)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE }); // not closed yet
    expect(await svc.close(r)).toEqual({ state: 'CLOSED' });
    expect(await svc.close(r)).toEqual({ state: 'CLOSED' });
    const revealed = await svc.reveal(r);
    expect(revealed.commitment).toBe(commitment);
    expect(await svc.reveal(r)).toEqual(revealed);
    for (const d of draws) {
      expect(verifyFairDraw({ serverSeedHex: revealed.serverSeed, commitment, clientSeed: revealed.clientSeed, roundId: r, drawSeq: d.drawSeq, spec: d.spec, claimed: d.res.value })).toBe(true);
    }
    expect(await svc.audit()).toMatchObject({ chainOk: true, fairMismatches: [] });
  });

  it('refuses fair draws without a commitment or after close, but still replays existing ones', async () => {
    const r = round();
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await svc.commit(r, 'cs');
    const first = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await svc.close(r);
    await expect(svc.draw({ roundId: r, drawSeq: 1, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    expect(await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).toEqual(first);
    await expect(svc.close('no-such-round')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(svc.reveal('no-such-round')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('refuses to re-commit a round with another client seed and rejects unsafe seeds', async () => {
    const r = round();
    await svc.commit(r, 'one');
    await expect(svc.commit(r, 'two')).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(svc.commit(round(), 'has space')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(svc.commit('bad id', 'ok')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('concurrent first commits of one round agree on one commitment', async () => {
    const r = round();
    const out = await Promise.all(Array.from({ length: 6 }, () => svc.commit(r, 'same')));
    expect(new Set(out.map((o) => o.commitment)).size).toBe(1);
  });

  it('never stores the server seed in the clear before reveal, and the sealed value is not the seed', async () => {
    const r = round();
    const { commitment } = await svc.commit(r, 'cs');
    const row = (await db.pool.query('select sealed_seed, revealed_seed from rounds where round_id = $1', [r])).rows[0];
    expect(row.revealed_seed).toBeNull();
    expect(Buffer.from(row.sealed_seed).toString('hex')).not.toContain(commitment);
    const { serverSeed } = await (async () => { await svc.close(r); return svc.reveal(r); })();
    expect(Buffer.from(row.sealed_seed).includes(Buffer.from(serverSeed, 'hex'))).toBe(false);
  });

  it('audit flags a revealed seed that does not match its commitment and a fair value that does not re-derive', async () => {
    const t = await createTestDatabase('rng_fairaudit', [rngMigrations]);
    try {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('fa'), sealKey });
      await s.commit('fr', 'cs');
      await s.draw({ roundId: 'fr', drawSeq: 0, spec: wheel, mode: 'fair' });
      await s.close('fr');
      await s.reveal('fr');
      expect((await s.audit()).fairMismatches).toEqual([]);
      await t.pool.query('alter table rounds disable trigger user'); // what an owner or superuser could do
      await t.pool.query("update rounds set revealed_seed = repeat('ab', 32) where round_id = 'fr'");
      expect((await s.audit()).fairMismatches).toEqual([{ roundId: 'fr', seq: null, problem: 'revealed seed does not match its commitment' }]);
      await s.shutdown();
    } finally {
      await t.drop();
    }
  });
});

/** Runs body against its own migrated database, for tests that disable triggers, drop tables or kill connections. */
async function withDb(label: string, body: (t: TestDatabase) => Promise<void>): Promise<void> {
  const t = await createTestDatabase(label, [rngMigrations]);
  try { await body(t); } finally { await t.drop(); }
}
const quietPool = (url: string, opts: { lockTimeoutMs?: number } = {}): Pool => createPool(url, { onError: () => undefined, ...opts });
const sleep = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>((ok) => { resolve = ok; }); return { promise, resolve }; };
const reseedCount = async (pool: Pool): Promise<number> => (await pool.query('select count(*)::int as c from reseed_log')).rows[0].c;

type AnyFn = (...args: any[]) => any;
/** Pool whose clients pass every query through `around(sql, run)`: lets a test delay, fail or observe single statements. */
function interceptedPool(url: string, around: (sql: string, run: () => Promise<any>, params: unknown[]) => Promise<any>): Pool {
  const pool = quietPool(url);
  pool.on('connect', (client) => {
    const run = client.query.bind(client) as AnyFn;
    (client as { query: AnyFn }).query = (...args) => around(String(args[0]?.text ?? args[0]), () => run(...args), args[1] ?? []);
  });
  return pool;
}

describe('reseed persistence', () => {
  it('reseeds while every connection of the draw pool waits for the chain head', async () => {
    await withDb('rng_starve', async (t) => {
      expect(t.pool.options.max).toBe(10);
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('starve'), sealKey, reseedEveryOps: 10 });
      try {
        const out = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => s.draw({ roundId: 'starve', drawSeq: i, spec: wheel })));
        expect(out.filter((o) => o.status === 'rejected')).toEqual([]);
        expect(await reseedCount(t.pool)).toBe(4); // init, then before ops 11, 21 and 31
        await s.draw({ roundId: 'starve', drawSeq: 40, spec: wheel });
        expect((await s.audit()).chainOk).toBe(true);
      } finally { await s.shutdown(); }
    });
  });

  it('survives transient persistence failures by retrying the same commitment', async () => {
    await withDb('rng_transient', async (t) => {
      let failures = 0;
      const reseedPool = interceptedPool(t.url, async (sql, run) => {
        if (/insert into reseed_log/.test(sql) && failures > 0) { failures--; throw new Error('blip'); }
        return run();
      });
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('transient'), sealKey, reseedEveryOps: 1 });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        failures = 3;
        await s.draw({ roundId: 'r', drawSeq: 1, spec: wheel });
        expect(failures).toBe(0);
        expect(await reseedCount(t.pool)).toBe(2);
      } finally { await s.shutdown(); await reseedPool.end(); }
    });
  });

  it('does not log a commitment twice when the outcome of the first insert was lost', async () => {
    await withDb('rng_ambiguous', async (t) => {
      let lose = false;
      const reseedPool = interceptedPool(t.url, async (sql, run) => {
        const res = await run();
        if (/^commit$/i.test(sql) && lose) { lose = false; throw new Error('connection lost after commit'); }
        return res;
      });
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('ambiguous'), sealKey, reseedEveryOps: 1 });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        lose = true;
        await s.draw({ roundId: 'r', drawSeq: 1, spec: wheel });
        expect(lose).toBe(false);
        expect(await reseedCount(t.pool)).toBe(2);
      } finally { await s.shutdown(); await reseedPool.end(); }
    });
  });

  it('refuses a seed that some earlier generator already used', async () => {
    await withDb('rng_reuse', async (t) => {
      const mk = () => createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('same'), sealKey });
      const s = await mk();
      await sleep(5); // the two events must not share a millisecond
      await expect(mk()).rejects.toThrow(/already used/);
      expect(await reseedCount(t.pool)).toBe(1);
      await s.shutdown();
    });
  });

  it('stays failed when the commitment cannot be stored', async () => {
    await withDb('rng_noreseed', async (t) => {
      const reseedPool = quietPool(t.url);
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('noreseed'), sealKey, reseedEveryOps: 1 });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        await t.pool.query('drop table reseed_log');
        const unavailable = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false, cause: 'reseed_hook' } };
        await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(unavailable);
        await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(unavailable);
        expect((await t.pool.query('select count(*)::int as c from draw_log')).rows[0].c).toBe(1);
      } finally { await s.shutdown(); await reseedPool.end(); }
    });
  });

  it('shutdown ends only the pool the service created, and may be called twice', async () => {
    await withDb('rng_shutdown', async (t) => {
      const reseedPool = quietPool(t.url);
      const own = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('own'), sealKey });
      const given = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('given'), sealKey });
      const connections = async () => (await t.pool.query('select count(*)::int as c from pg_stat_activity where datname = current_database()')).rows[0].c;
      const before = await connections();
      await own.shutdown();
      await own.shutdown();
      await given.shutdown();
      await sleep(100);
      expect(await connections()).toBe(before - 1);
      expect((await reseedPool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
      await reseedPool.end();
    });
  });
});

/** A TCP proxy in front of Postgres that can be switched off: an outage as the service sees it, while the test keeps its own access. */
async function flakyDatabase(url: string) {
  const target = new URL(url);
  const sockets = new Set<Socket>();
  let up = true;
  const server = createServer((inbound) => {
    if (!up) { inbound.destroy(); return; }
    const outbound = connect(Number(target.port), target.hostname);
    for (const [a, b] of [[inbound, outbound], [outbound, inbound]] as const) {
      sockets.add(a);
      a.on('error', () => undefined).on('close', () => { sockets.delete(a); b.destroy(); });
      a.pipe(b);
    }
  });
  await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
  const proxied = new URL(url);
  proxied.hostname = '127.0.0.1';
  proxied.port = String((server.address() as { port: number }).port);
  const down = () => { up = false; for (const s of sockets) s.destroy(); };
  return { url: proxied.toString(), down, up: () => { up = true; }, close: async () => { down(); await new Promise((ok) => { server.close(ok); }); } };
}

describe('an outage while a reseed must be recorded', () => {
  const pending = { code: ErrorCode.RNG_UNAVAILABLE, message: 'random number generator busy or unavailable', detail: { retryable: true, cause: 'reseed_pending' } };
  const drawCount = async (pool: Pool): Promise<number> => (await pool.query('select count(*)::int as c from draw_log')).rows[0].c;
  /** Draw pool that checks, at the moment a draw is logged, that the reseed it was drawn under is already committed. */
  const checkedPool = (t: TestDatabase, url: string, unrecorded: unknown[]) => interceptedPool(url, async (sql, run, params) => {
    if (/insert into draw_log/.test(sql)) {
      const id = params.find((p) => typeof p === 'string' && /^[0-9a-f]{32}$/.test(p));
      if (!(await t.pool.query('select 1 from reseed_log where event_id = $1', [id])).rowCount) unrecorded.push(params);
    }
    return run();
  });

  it('refuses draws while the reseed pool is exhausted and its connections are killed, then resumes by itself', async () => {
    await withDb('rng_shortage', async (t) => {
      const reseedPool = createPool(t.url, { onError: () => undefined, connectionTimeoutMs: 100 });
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('shortage'), sealKey, reseedEveryOps: 2 });
      try {
        for (let i = 0; i < 2; i++) await s.draw({ roundId: 'r', drawSeq: i, spec: wheel });
        const held = await Promise.all(Array.from({ length: reseedPool.options.max }, async () => { const c = await reseedPool.connect(); c.on('error', () => undefined); return c; }));
        const until = performance.now() + 1000;
        let refused = 0;
        while (performance.now() < until) {
          await expect(s.draw({ roundId: 'r', drawSeq: 2, spec: wheel })).rejects.toMatchObject(pending);
          await expect(s.commit('c', 'cs')).rejects.toMatchObject(pending);
          refused++;
        }
        expect(refused).toBeGreaterThan(0);
        expect([await drawCount(t.pool), await reseedCount(t.pool)]).toEqual([2, 1]);
        for (const c of held) await t.pool.query('select pg_terminate_backend($1)', [(c as unknown as { processID: number }).processID]);
        await sleep(50);
        for (const c of held) c.release(true);
        for (let i = 2; i < 5; i++) await s.draw({ roundId: 'r', drawSeq: i, spec: wheel });
        expect(await reseedCount(t.pool)).toBe(3); // init, before op 3, before op 5
        expect(await s.audit()).toMatchObject({ ok: true, entries: 5 });
      } finally { await s.shutdown(); await reseedPool.end(); }
    });
  });

  it('recognises its own event when the answer to COMMIT was lost and the database stayed away', async () => {
    await withDb('rng_lostcommit', async (t) => {
      let down = false;
      const lost = () => Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
      const reseedPool = interceptedPool(t.url, async (sql, run) => {
        if (down && /^begin$/i.test(sql)) throw lost();
        const res = await run();
        if (armed && /^commit$/i.test(sql)) { armed = false; down = true; throw lost(); }
        return res;
      });
      let armed = false;
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('lostcommit'), sealKey, reseedEveryOps: 1 });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        armed = true;
        await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(pending);
        expect(await reseedCount(t.pool)).toBe(2); // stored, although the generator cannot know it yet
        down = false;
        await s.draw({ roundId: 'r', drawSeq: 1, spec: wheel });
        expect(await reseedCount(t.pool)).toBe(2);
        expect(await s.audit()).toMatchObject({ ok: true, entries: 2 });
      } finally { await s.shutdown(); await reseedPool.end(); }
    });
  });

  it('stays failed when the table refuses the event, even after the cause is gone', async () => {
    await withDb('rng_refused', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('refused'), sealKey, reseedEveryOps: 1 });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        await t.pool.query('alter table reseed_log rename to gone');
        const failed = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false, cause: 'reseed_hook' } };
        await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(failed);
        await t.pool.query('alter table gone rename to reseed_log');
        await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(failed);
        await expect(s.commit('c', 'cs')).rejects.toMatchObject(failed);
        expect([await drawCount(t.pool), await reseedCount(t.pool)]).toEqual([1, 1]);
      } finally { await s.shutdown(); }
    });
  });

  it('20 workers never get a value from an unrecorded seed', async () => {
    await withDb('rng_workers', async (t) => {
      const proxy = await flakyDatabase(t.url);
      const unrecorded: unknown[] = [];
      const pool = checkedPool(t, t.url, unrecorded);
      const reseedPool = quietPool(proxy.url);
      const s = await createDrawService({ pool, reseedPool, seedSource: new DeterministicSeedSource('workers'), sealKey, reseedEveryOps: 5 });
      try {
        let refused = 0;
        let stop = false;
        const worker = async (w: number) => {
          let served = 0;
          while (!stop) {
            try { await s.draw({ roundId: `w-${w}`, drawSeq: served, spec: wheel }); served++; } catch (e) { expect(e).toMatchObject(pending); refused++; await sleep(10); }
          }
          return served;
        };
        const workers = Array.from({ length: 20 }, (_, w) => worker(w));
        await sleep(200);
        proxy.down();
        await sleep(500);
        const during = await drawCount(t.pool);
        const refusedBefore = refused;
        await sleep(500);
        expect(await drawCount(t.pool)).toBe(during); // the seed ran out and nothing more was drawn
        expect(refused).toBeGreaterThan(refusedBefore);
        proxy.up();
        await sleep(300);
        stop = true;
        const served = (await Promise.all(workers)).reduce((a, b) => a + b, 0);
        expect(served).toBeGreaterThan(during);
        expect(await drawCount(t.pool)).toBe(served);
        expect(unrecorded).toEqual([]);
        // At most 5 draws per recorded seed, none before the reseed it was drawn under.
        const rows = (await t.pool.query('select r.id, count(*)::int as n, bool_and(d.created_at >= r.created_at) as after from draw_log d left join reseed_log r on r.event_id = d.reseed_event_id group by r.id')).rows;
        for (const r of rows) { expect(r.id).not.toBeNull(); expect(r.n).toBeLessThanOrEqual(5); expect(r.after).toBe(true); }
        expect(await s.audit()).toMatchObject({ ok: true, entries: served });
      } finally { await s.shutdown(); await pool.end(); await reseedPool.end(); await proxy.close(); }
    });
  });

  it('survives 24 outages of one second', async () => {
    await withDb('rng_outages', async (t) => {
      const drawPath = await flakyDatabase(t.url);
      const reseedPath = await flakyDatabase(t.url);
      const unrecorded: unknown[] = [];
      const pool = checkedPool(t, drawPath.url, unrecorded);
      const reseedPool = quietPool(reseedPath.url);
      const s = await createDrawService({ pool, reseedPool, seedSource: new DeterministicSeedSource('outages'), sealKey, reseedEveryOps: 10 });
      try {
        const causes = new Map<string, number>();
        let served = 0;
        let stop = false;
        const worker = async (w: number) => {
          for (let i = 0; !stop;) {
            try {
              await s.draw({ roundId: `o-${w}`, drawSeq: i, spec: wheel });
              i++; served++;
              await sleep(5);
            } catch (e) {
              expect(e).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } });
              const cause = String((e as PlatformError).detail.cause);
              causes.set(cause, (causes.get(cause) ?? 0) + 1);
              await sleep(20);
            }
          }
        };
        const workers = Promise.all(Array.from({ length: 4 }, (_, w) => worker(w)));
        for (let outage = 0; outage < 24; outage++) {
          const before = served;
          await expect.poll(() => served, { timeout: 5000 }).toBeGreaterThan(before + 10); // working again, and past a reseed
          const reseedOnly = outage % 2 === 0;
          const waited = causes.get('reseed_pending') ?? 0;
          reseedPath.down();
          if (!reseedOnly) drawPath.down();
          await sleep(1000);
          if (reseedOnly) expect(causes.get('reseed_pending') ?? 0).toBeGreaterThan(waited);
          drawPath.up();
          reseedPath.up();
        }
        const last = served;
        await expect.poll(() => served, { timeout: 5000 }).toBeGreaterThan(last + 10);
        stop = true;
        await workers;
        expect(unrecorded).toEqual([]);
        expect(await drawCount(t.pool)).toBe(served);
        expect(await s.audit()).toMatchObject({ ok: true, entries: served });
      } finally { await s.shutdown(); await pool.end(); await reseedPool.end(); await drawPath.close(); await reseedPath.close(); }
    });
  }, 120_000);

  it('accepts a seed exactly once when two generators record it at the same moment (50 times)', async () => {
    await withDb('rng_samerace', async (t) => {
      const now = () => new Date(1_800_000_000_000); // same time and reason: only the event id tells the two apart
      for (let i = 0; i < 50; i++) {
        const before = await reseedCount(t.pool);
        const starting = await Promise.allSettled([0, 1].map(() => createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(`init-${i}`), sealKey, now })));
        for (const o of starting) if (o.status === 'fulfilled') await o.value.shutdown();
        const lost = starting.filter((o) => o.status === 'rejected');
        expect(lost).toHaveLength(1);
        expect(lost[0]!.reason).toBeInstanceOf(EngineFailureError);
        expect(lost[0]!.reason).toMatchObject({ kind: 'seed_reuse' });
        expect(await reseedCount(t.pool)).toBe(before + 1);

        const shared = new DeterministicSeedSource(`shared-${i}`);
        const seed = await shared.getSeed(48);
        const [a, b] = await Promise.all([0, 1].map((k) => {
          const own = new DeterministicSeedSource(`own-${i}-${k}`);
          let calls = 0;
          return createDrawService({ pool: t.pool, seedSource: { getSeed: async (n) => (++calls === 2 ? seed : own.getSeed(n)) }, sealKey, now, reseedEveryOps: 1 });
        })) as [DrawService, DrawService];
        await a.commit(`a-${i}`, 'cs'); await b.commit(`b-${i}`, 'cs');
        const again = () => Promise.allSettled([a.commit(`a2-${i}`, 'cs'), b.commit(`b2-${i}`, 'cs')]);
        const first = await again();
        const loser = first.findIndex((o) => o.status === 'rejected');
        expect(first.filter((o) => o.status === 'rejected')).toHaveLength(1);
        for (const o of [first[loser], (await again())[loser]]) {
          expect(o).toMatchObject({ status: 'rejected', reason: { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false, cause: 'seed_reuse' } } });
        }
        await a.shutdown(); await b.shutdown();
      }
      expect((await t.pool.query('select count(*)::int as c from (select commitment from reseed_log group by commitment having count(*) > 1) x')).rows[0].c).toBe(0);
    });
  }, 60_000);

  it('keeps one reseed connection open however long the generator is idle', async () => {
    await withDb('rng_warm', async (t) => {
      const pool = quietPool(t.url);
      pool.options.idleTimeoutMillis = 50; // what the sibling pool would inherit
      const connections = async (): Promise<number[]> => (await t.pool.query('select pid from pg_stat_activity where datname = current_database()')).rows.map((r) => r.pid);
      const others = await connections();
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('warm'), sealKey, reseedEveryOps: 1 });
      const pids = async () => (await connections()).filter((pid) => !others.includes(pid));
      try {
        await sleep(300);
        const warm = await pids();
        expect(warm).toHaveLength(1);
        await s.commit('a', 'cs');
        await s.commit('b', 'cs');
        await sleep(300);
        expect(await pids()).toEqual(warm);
      } finally { await s.shutdown(); await pool.end(); }
    });
  });

  it('the audit reports a draw whose reseed is not in the log', async () => {
    await withDb('rng_noseed', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('noseed'), sealKey, reseedEveryOps: 1 });
      try {
        for (let i = 0; i < 3; i++) await s.draw({ roundId: 'r', drawSeq: i, spec: wheel });
        expect(await s.audit()).toMatchObject({ ok: true, seedProblems: [] });
        await t.pool.query('alter table reseed_log disable trigger user');
        await t.pool.query('delete from reseed_log where id = (select max(id) from reseed_log)');
        expect(await s.audit()).toMatchObject({ ok: false, chainOk: true, seedProblems: [{ seq: 3, problem: 'drawn under a reseed that is not in the reseed log' }] });
      } finally { await s.shutdown(); }
    });
  });
});

/**
 * A TCP proxy in front of Postgres that can go silent, like a black hole in the network: a frozen connection still accepts
 * writes but nothing is forwarded or answered, and the other side never learns that it was closed. A connection that was
 * frozen once stays dead; `unfreeze` only affects connections made afterwards.
 */
async function freezingDatabase(url: string) {
  const target = new URL(url);
  const connections = new Set<{ dead: boolean; inbound: Socket; outbound?: Socket }>();
  let frozen = false;
  let trigger: string | undefined;
  const freeze = () => { frozen = true; for (const c of connections) c.dead = true; };
  const server = createServer({ allowHalfOpen: true }, (inbound) => {
    const conn: { dead: boolean; inbound: Socket; outbound?: Socket } = { dead: frozen, inbound };
    connections.add(conn);
    inbound.on('error', () => undefined).on('close', () => { if (!conn.dead) connections.delete(conn); });
    if (frozen) { inbound.resume(); return; }
    const outbound = connect({ port: Number(target.port), host: target.hostname, allowHalfOpen: true });
    conn.outbound = outbound.on('error', () => undefined);
    for (const [a, b] of [[inbound, outbound], [outbound, inbound]] as const) {
      a.on('data', (d) => {
        if (trigger !== undefined && a === inbound && d.includes(trigger)) { trigger = undefined; freeze(); }
        if (!conn.dead) b.write(d);
      });
      a.on('end', () => { if (!conn.dead) b.end(); });
      a.on('close', () => { if (!conn.dead) b.destroy(); });
    }
  });
  await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
  const proxied = new URL(url);
  proxied.hostname = '127.0.0.1';
  proxied.port = String((server.address() as { port: number }).port);
  return {
    url: proxied.toString(),
    freeze,
    /** Goes silent as soon as a client sends something that contains `text`; that message is not forwarded either. */
    freezeOn: (text: string) => { trigger = text; },
    unfreeze: () => { frozen = false; },
    /** How many client sockets still exist: a destroyed one answers any byte with a reset, which the next write notices. */
    openClients: async () => {
      for (let i = 0; i < 3; i++) {
        for (const c of connections) if (!c.inbound.destroyed) c.inbound.write('N');
        await sleep(50);
      }
      return [...connections].filter((c) => !c.inbound.destroyed).length;
    },
    close: async () => {
      for (const c of connections) { c.inbound.destroy(); c.outbound?.destroy(); }
      await new Promise((ok) => { server.close(ok); });
    },
  };
}

describe('a reseed connection that goes silent', () => {
  const pending = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true, cause: 'reseed_pending' } };
  type Proxy = Awaited<ReturnType<typeof freezingDatabase>>;
  /** Service A keeps its draw connections direct and has its own (default) reseed pool behind the proxy; B is all direct. */
  const withFrozen = (label: string, everyA: number, body: (x: { t: TestDatabase; a: DrawService; b: DrawService; proxy: Proxy }) => Promise<void>, everyB = 1000) => withDb(label, async (t) => {
    const proxy = await freezingDatabase(t.url);
    const pool = quietPool(t.url);
    pool.options.connectionString = proxy.url; // copied by the reseed pool, which is made now
    const a = await createDrawService({ pool, seedSource: new DeterministicSeedSource(`${label}-a`), sealKey, reseedEveryOps: everyA });
    pool.options.connectionString = t.url;
    const b = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(`${label}-b`), sealKey, reseedEveryOps: everyB });
    try { await body({ t, a, b, proxy }); } finally { await a.shutdown(); await b.shutdown(); await pool.end(); await proxy.close(); }
  });
  const timed = async <T>(p: Promise<T>) => { const from = performance.now(); const result = await p.then((value) => ({ value }), (error: unknown) => ({ error })); return { ...result, ms: performance.now() - from }; };

  it('the draw fails as retryable within the deadline, frees the chain head, and recovers once the network is back', async () => {
    await withFrozen('rng_frozen', 1, async ({ a, b, proxy }) => {
      await a.draw({ roundId: 'a', drawSeq: 0, spec: wheel });
      proxy.freeze();
      const drawing = timed(a.draw({ roundId: 'a', drawSeq: 1, spec: wheel }));
      await sleep(200); // A holds the chain head by now
      const waiting = timed(b.draw({ roundId: 'b', drawSeq: 0, spec: wheel }));
      const failed = await drawing;
      expect(failed).toMatchObject({ error: pending });
      expect(failed.ms).toBeLessThan(6000);
      expect(await waiting).toHaveProperty('value'); // even the draw that was queued behind A
      const next = await timed(b.draw({ roundId: 'b', drawSeq: 1, spec: wheel }));
      expect(next).toHaveProperty('value');
      expect(next.ms).toBeLessThan(2000);
      const again = await timed(a.draw({ roundId: 'a', drawSeq: 1, spec: wheel })); // now on a new connection, which gets no answer either
      expect(again).toMatchObject({ error: pending });
      expect(again.ms).toBeLessThan(6000);
      proxy.unfreeze();
      await a.draw({ roundId: 'a', drawSeq: 1, spec: wheel });
      expect(await a.audit()).toMatchObject({ ok: true, entries: 4 });
    });
  });

  it('under load the silent instance blocks the others once, not for the whole outage', async () => {
    await withFrozen('rng_convoy', 5, async ({ a, b, proxy }) => {
      for (let i = 0; i < 5; i++) await a.draw({ roundId: 'a', drawSeq: i, spec: wheel });
      proxy.freeze();
      let stop = false;
      let refused = 0;
      const workers = Array.from({ length: 20 }, async (_, w) => {
        while (!stop) { await expect(a.draw({ roundId: `a-${w}`, drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } }); refused++; }
      });
      try {
        await sleep(200);
        const first = await timed(b.draw({ roundId: 'b', drawSeq: 0, spec: wheel })); // behind the draws of A that already queue for the chain head
        expect(first).toHaveProperty('value');
        expect(first.ms).toBeLessThan(5000);
        const slow: number[] = [];
        const until = performance.now() + 6000;
        let served = 0;
        while (performance.now() < until) {
          const o = await timed(b.draw({ roundId: 'b', drawSeq: ++served, spec: wheel }));
          expect(o).toHaveProperty('value');
          if (o.ms > 1000) slow.push(o.ms);
          await sleep(5);
        }
        expect(slow).toEqual([]);
        // What A has already drawn can still be replayed, and a changed request is still a conflict.
        const replay = await timed(a.draw({ roundId: 'a', drawSeq: 0, spec: wheel }));
        expect(replay).toMatchObject({ value: { seq: 1 } });
        expect(replay.ms).toBeLessThan(1000);
        await expect(a.draw({ roundId: 'a', drawSeq: 0, spec: { ...wheel, max: 5 } })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
      } finally { stop = true; }
      await Promise.all(workers);
      expect(refused).toBeGreaterThan(20);
      proxy.unfreeze();
      await a.draw({ roundId: 'a', drawSeq: 5, spec: wheel });
      expect(await a.audit()).toMatchObject({ ok: true });
    });
  }, 60_000);

  it('a transaction cut off in the middle does not keep the reseed log locked for the other instances', async () => {
    await withFrozen('rng_cutoff', 1, async ({ t, a, b, proxy }) => {
      await a.draw({ roundId: 'a', drawSeq: 0, spec: wheel });
      await b.draw({ roundId: 'b', drawSeq: 0, spec: wheel });
      proxy.freezeOn('insert into reseed_log'); // the server never hears of A again, while A's session holds both reseed locks
      await expect(a.draw({ roundId: 'a', drawSeq: 1, spec: wheel })).rejects.toMatchObject(pending);
      const from = performance.now();
      await expect.poll(() => b.draw({ roundId: 'b', drawSeq: 1, spec: wheel }).then(() => true, () => false), { timeout: 8000 }).toBe(true);
      expect(performance.now() - from).toBeLessThan(6000);
      proxy.unfreeze();
      await a.draw({ roundId: 'a', drawSeq: 1, spec: wheel });
      expect(await reseedCount(t.pool)).toBe(4);
      expect(await a.audit()).toMatchObject({ ok: true, entries: 4 });
    }, 1);
  });

  it.each(['idle', 'busy'])('shutdown ends quickly and leaves no socket behind when the connection is %s', async (state) => {
    await withFrozen(`rng_frozenstop_${state}`, 1, async ({ a, proxy }) => {
      await a.draw({ roundId: 'a', drawSeq: 0, spec: wheel });
      proxy.freeze();
      const drawing = state === 'busy' ? a.draw({ roundId: 'a', drawSeq: 1, spec: wheel }).catch((e: unknown) => e) : undefined;
      await sleep(100);
      const { ms } = await timed(a.shutdown());
      expect(ms).toBeLessThan(5000);
      expect(await proxy.openClients()).toBe(0);
      if (drawing) expect(await drawing).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
    });
  });

  it('the deadline holds for a reseed pool without any timeouts of its own, and the silent connection is discarded', async () => {
    await withDb('rng_deadline', async (t) => {
      const proxy = await freezingDatabase(t.url);
      const reseedPool = createPool(proxy.url, { onError: () => undefined, statementTimeoutMs: 0, lockTimeoutMs: 0, connectionTimeoutMs: 0 });
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('deadline'), sealKey, reseedEveryOps: 1 });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        proxy.freeze();
        const o = await timed(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel }));
        expect(o).toMatchObject({ error: pending });
        expect(o.ms).toBeGreaterThan(3900);
        expect(o.ms).toBeLessThan(5000);
        await expect.poll(() => reseedPool.totalCount).toBe(0);
        expect(await proxy.openClients()).toBe(0);
        proxy.unfreeze();
        await s.draw({ roundId: 'r', drawSeq: 1, spec: wheel });
        expect(await s.audit()).toMatchObject({ ok: true, entries: 2 });
      } finally { await s.shutdown(); await reseedPool.end(); await proxy.close(); }
    });
  });

  it('refuses to start, quickly and as retryable, when the reseed connection gets no answer', async () => {
    await withDb('rng_frozenstart', async (t) => {
      const proxy = await freezingDatabase(t.url);
      proxy.freeze();
      const pool = quietPool(proxy.url);
      const o = await timed(createDrawService({ pool, seedSource: new DeterministicSeedSource('frozenstart'), sealKey }));
      expect(o).toMatchObject({ error: expect.any(EngineUnavailableError) });
      expect(o.ms).toBeLessThan(6000);
      await pool.end(); await proxy.close();
    });
  });

  it('gives the reseed connection short limits, and every writing transaction of the draw pool an idle limit', async () => {
    await withDb('rng_limits', async (t) => {
      const seen: Record<string, unknown>[] = [];
      const pool = quietPool(t.url);
      const limits = "select current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock, current_setting('idle_in_transaction_session_timeout') as idle";
      pool.on('connect', (client) => {
        const query = client.query.bind(client) as AnyFn;
        (client as { query: AnyFn }).query = async (...args) => {
          if (/chain_head where id = 1 for update/.test(String(args[0]))) seen.push((await query(limits)).rows[0]);
          return query(...args);
        };
      });
      const reseeds: Pool[] = [];
      const PoolClass = pool.constructor as new (o: Pool['options']) => Pool;
      Object.defineProperty(pool, 'constructor', { value: class extends PoolClass { constructor(o: Pool['options']) { super(o); reseeds.push(this); } } });
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('limits'), sealKey });
      try {
        expect(reseeds).toHaveLength(1);
        expect((await reseeds[0]!.query(limits)).rows).toEqual([{ statement: '2s', lock: '1s', idle: '4s' }]);
        expect(reseeds[0]!.options).toMatchObject({ query_timeout: 3000, keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
        expect(pool.options).toMatchObject({ keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        expect(seen).toEqual([{ statement: '10s', lock: '5s', idle: '15s' }]);
        expect((await pool.query(limits)).rows[0].idle).toBe('0'); // only inside the service's transactions
      } finally { await s.shutdown(); await pool.end(); }
    });
  });

  it('a draw client that hangs inside its transaction loses the chain head', async () => {
    await withDb('rng_hungclient', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('hungclient'), sealKey });
      const other = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('hungother'), sealKey });
      const engine = (s as unknown as { engine: RngEngine }).engine;
      const gate = deferred();
      engine.evaluate = async () => { await gate.promise; return 0; };
      try {
        const hung = s.draw({ roundId: 'h', drawSeq: 0, spec: wheel }).catch((e: unknown) => e);
        const from = performance.now();
        await expect.poll(() => other.draw({ roundId: 'o', drawSeq: 0, spec: wheel }).then(() => true, () => false), { timeout: 20_000 }).toBe(true);
        expect(performance.now() - from).toBeLessThan(18_000);
        gate.resolve();
        expect(await hung).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } });
        expect(await other.audit()).toMatchObject({ ok: true, entries: 1 });
      } finally { gate.resolve(); await s.shutdown(); await other.shutdown(); }
    });
  }, 30_000);
});

describe('a reseed event id that is already in the log', () => {
  /** Runs draw 1, which must record a reseed, after `row` (derived from that very event) was stored by somebody else. */
  const collide = (label: string, change: { commitment?: string; reason?: string; laterMs?: number }, check: (s: DrawService, pool: Pool) => Promise<void>) => withDb(label, async (t) => {
    let armed = false;
    const reseedPool = interceptedPool(t.url, async (sql, run, params) => {
      if (armed && /insert into reseed_log/.test(sql)) {
        armed = false;
        const [eventId, reason, commitment, prev, hash, createdAt] = params as [string, string, string, string, string, Date];
        await t.pool.query('insert into reseed_log (event_id, reason, commitment, prev_hash, hash, created_at) values ($1, $2, $3, $4, $5, $6)',
          [eventId, change.reason ?? reason, change.commitment ?? commitment, prev, hash, new Date(createdAt.getTime() + (change.laterMs ?? 0))]);
      }
      return run();
    });
    const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource(label), sealKey, reseedEveryOps: 1 });
    try {
      await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
      armed = true;
      await check(s, t.pool);
      expect(armed).toBe(false);
    } finally { await s.shutdown(); await reseedPool.end(); }
  });

  it.each([
    ['another commitment', { commitment: 'c'.repeat(64) }],
    ['another time', { laterMs: 1 }],
    ['another reason', { reason: 'manual' }],
  ] as const)('with %s: the generator stops for good and gives nothing from the unrecorded seed', async (_name, change) => {
    await collide('rng_idclash', change, async (s, pool) => {
      const reused = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false, cause: 'seed_reuse' } };
      await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(reused);
      await expect(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })).rejects.toMatchObject(reused);
      await expect(s.commit('c', 'cs')).rejects.toMatchObject(reused);
      expect((await pool.query('select (select count(*) from draw_log)::int as draws, (select count(*) from rounds)::int as rounds')).rows).toEqual([{ draws: 1, rounds: 0 }]);
    });
  });

  it('with the same commitment, reason and time it is the same event, stored by an earlier attempt', async () => {
    await collide('rng_idsame', {}, async (s, pool) => {
      await s.draw({ roundId: 'r', drawSeq: 1, spec: wheel });
      expect(await reseedCount(pool)).toBe(2);
    });
  });
});

describe('fair draws racing close and reveal', () => {
  it('close waits for a fair draw that has already read the round', async () => {
    await withDb('rng_race', async (t) => {
      const reached = deferred();
      const gate = deferred();
      const slowPool = interceptedPool(t.url, async (sql, run) => {
        const res = await run();
        if (/from rounds/.test(sql)) { reached.resolve(); await gate.promise; }
        return res;
      });
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('race-a'), sealKey });
      const slow = await createDrawService({ pool: slowPool, seedSource: new DeterministicSeedSource('race-b'), sealKey });
      try {
        await s.commit('r', 'cs');
        const drawing = slow.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' });
        await reached.promise; // the draw has seen COMMITTED and has not inserted yet
        let closed = false;
        const closing = s.close('r').then((r) => { closed = true; return r; });
        await sleep(300);
        expect(closed).toBe(false);
        gate.resolve();
        const drawn = await drawing;
        expect(await closing).toEqual({ state: 'CLOSED' });
        const row = (await t.pool.query('select d.draw_id, d.created_at <= r.closed_at as before_close from draw_log d join rounds r using (round_id)')).rows;
        expect(row).toEqual([{ draw_id: drawn.drawId, before_close: true }]);
      } finally { gate.resolve(); await s.shutdown(); await slow.shutdown(); await slowPool.end(); }
    });
  });

  it('never logs a fair draw after close has returned (100 rounds, 4 draws racing 1 close)', async () => {
    const race = async (r: string) => {
      await svc.commit(r, 'cs');
      const logged = async () => (await db.pool.query('select count(*)::int as c from draw_log where round_id = $1', [r])).rows[0].c;
      const closing = svc.close(r).then(logged);
      const draws = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => svc.draw({ roundId: r, drawSeq: i, spec: wheel, mode: 'fair' })));
      const atClose = await closing;
      const ok = draws.filter((d) => d.status === 'fulfilled').length;
      for (const d of draws) if (d.status === 'rejected') expect(d.reason).toMatchObject({ code: ErrorCode.INVALID_STATE });
      expect(await logged()).toBe(atClose);
      expect(ok).toBe(atClose);
      expect((await db.pool.query('select 1 from draw_log d join rounds r using (round_id) where round_id = $1 and d.created_at > r.closed_at', [r])).rowCount).toBe(0);
    };
    for (let batch = 0; batch < 25; batch++) await Promise.all(Array.from({ length: 4 }, () => race(round())));
  });

  it('refuses new fair draws after reveal but still replays the logged ones', async () => {
    const r = round();
    await svc.commit(r, 'cs');
    const first = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await svc.close(r);
    await svc.reveal(r);
    await expect(svc.draw({ roundId: r, drawSeq: 1, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    expect(await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).toEqual(first);
  });
});

describe('rounds are immutable commitments', () => {
  const refused = async (sql: string, args: unknown[] = []) => { await expect(db.pool.query(sql, args), sql).rejects.toMatchObject({ code: '55000' }); };
  const toClosed = "update rounds set state = 'CLOSED', closed_at = now() where round_id = $1";
  const toRevealed = "update rounds set state = 'REVEALED', revealed_seed = repeat('ab', 32), revealed_at = now() where round_id = $1";

  it('refuses to change what was committed, in every state and also during a legitimate transition', async () => {
    const r = round();
    await svc.commit(r, 'cs');
    const changes = ["commitment = repeat('a', 64)", "client_seed = 'other'", "sealed_seed = '\\x00'", "round_id = 'renamed'", "created_at = created_at + interval '1 second'"];
    for (const next of [toClosed, toRevealed, null]) {
      for (const change of changes) {
        await refused(`update rounds set ${change} where round_id = $1`, [r]);
        if (next) await refused(next.replace(' where', `, ${change} where`), [r]);
      }
      if (next) await db.pool.query(next, [r]);
    }
  });

  it('allows only COMMITTED -> CLOSED -> REVEALED', async () => {
    const r = round();
    await svc.commit(r, 'cs');
    await refused(toRevealed, [r]);
    await refused(toRevealed.replace(' where', ', closed_at = now() where'), [r]);
    await refused("update rounds set closed_at = now() where round_id = $1", [r]);
    await refused("update rounds set state = 'CLOSED' where round_id = $1", [r]);
    await refused('update rounds set state = state where round_id = $1', [r]);
    await refused(toClosed.replace(' where', ', revealed_at = now() where'), [r]);
    await svc.close(r);
    await refused("update rounds set state = 'COMMITTED', closed_at = null where round_id = $1", [r]);
    await refused("update rounds set closed_at = now() + interval '1 day' where round_id = $1", [r]);
    await refused("update rounds set state = 'REVEALED', revealed_at = now() where round_id = $1", [r]);
    await refused("update rounds set state = 'REVEALED', revealed_seed = repeat('ab', 32) where round_id = $1", [r]);
    await refused(toRevealed.replace(' where', ", closed_at = now() + interval '1 day' where"), [r]);
    await svc.reveal(r);
    await refused("update rounds set state = 'COMMITTED', closed_at = null, revealed_seed = null, revealed_at = null where round_id = $1", [r]);
    await refused("update rounds set state = 'CLOSED', revealed_seed = null, revealed_at = null where round_id = $1", [r]);
    await refused("update rounds set revealed_seed = repeat('cd', 32) where round_id = $1", [r]);
    expect((await db.pool.query('select state from rounds where round_id = $1', [r])).rows).toEqual([{ state: 'REVEALED' }]);
  });

  it('refuses delete and truncate', async () => {
    const r = round();
    await svc.commit(r, 'cs');
    await refused('delete from rounds where round_id = $1', [r]);
    await refused('truncate rounds');
  });

  it('refuses inconsistent timestamps even when inserted directly', async () => {
    const insert = (state: string, closed: string, seed: string, revealed: string) => db.pool.query(
      `insert into rounds (round_id, state, commitment, client_seed, sealed_seed, created_at, closed_at, revealed_seed, revealed_at)
       values ($1, $2, repeat('a', 64), 'cs', '\\x00', now(), ${closed}, ${seed}, ${revealed})`, [round(), state]);
    const bad: [string, string, string, string][] = [
      ['COMMITTED', 'now()', 'null', 'null'], ['CLOSED', 'null', 'null', 'null'], ['CLOSED', 'now()', 'null', 'now()'],
      ['REVEALED', 'null', "repeat('a', 64)", 'now()'], ['REVEALED', 'now()', "repeat('a', 64)", 'null'],
    ];
    for (const b of bad) await expect(insert(...b), b.join()).rejects.toMatchObject({ code: '23514' });
  });
});

describe('a sealed seed that does not match its commitment', () => {
  it('is neither used for draws nor revealed', async () => {
    await withDb('rng_badseal', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('badseal'), sealKey });
      await s.commit('r', 'cs');
      const wrong = Buffer.alloc(32, 0xab);
      await t.pool.query('alter table rounds disable trigger user');
      await t.pool.query('update rounds set sealed_seed = $1', [seal(sealKey, wrong, 'r')]);
      await t.pool.query('alter table rounds enable trigger user');
      await expect(s.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INTERNAL });
      await s.close('r');
      const err = await s.reveal('r').catch((e: unknown) => e) as PlatformError;
      expect(err).toBeInstanceOf(PlatformError);
      expect(err.code).toBe(ErrorCode.INTERNAL);
      expect(`${err.message} ${JSON.stringify(err.detail)}`).not.toMatch(new RegExp(`${wrong.toString('hex')}|${sha256Hex(wrong)}`));
      expect((await t.pool.query('select state, revealed_seed from rounds')).rows).toEqual([{ state: 'CLOSED', revealed_seed: null }]);
      await s.shutdown();
    });
  });
});

describe('a sealed seed that cannot be opened', () => {
  it.each([
    ['corrupted', async (pool: Pool) => { await pool.query("update rounds set sealed_seed = set_byte(sealed_seed, 20, get_byte(sealed_seed, 20) # 1)"); }],
    ['empty', async (pool: Pool) => { await pool.query("update rounds set sealed_seed = ''"); }],
    ['sealed with another key', async (pool: Pool) => { await pool.query('update rounds set sealed_seed = $1', [seal(Buffer.alloc(32, 6), Buffer.alloc(32, 0xab), 'r')]); }],
  ] as const)('%s: draw and reveal give the same error as a mismatch and leave the round unchanged', async (_name, damage) => {
    await withDb('rng_unopenable', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('unopenable'), sealKey });
      try {
        await s.commit('r', 'cs');
        await t.pool.query('alter table rounds disable trigger user');
        await damage(t.pool);
        await t.pool.query('alter table rounds enable trigger user');
        const state = async () => (await t.pool.query('select * from rounds')).rows;
        const expectIntegrityError = async (op: () => Promise<unknown>) => {
          const before = await state();
          const e = await op().catch((x: unknown) => x) as PlatformError;
          expect(e).toBeInstanceOf(PlatformError);
          expect(e).toMatchObject({ code: ErrorCode.INTERNAL, message: 'round seed failed its integrity check' });
          expect(e.detail).toEqual({ roundId: 'r' });
          expect((e as Error).cause).toBeUndefined();
          expect(await state()).toEqual(before);
        };
        await expectIntegrityError(() => s.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' }));
        await s.close('r');
        await expectIntegrityError(() => s.reveal('r'));
        expect((await t.pool.query('select count(*)::int as c from draw_log')).rows[0].c).toBe(0);
      } finally { await s.shutdown(); }
    });
  });
});

describe('typed, fail-closed errors', () => {
  const engineOf = (s: DrawService) => (s as unknown as { engine: RngEngine }).engine;
  const busy = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } };
  /** Kills the connection that is inside a transaction and returns how many were killed. */
  const killOpenTransactions = async (pool: Pool) => (await pool.query(
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state = 'idle in transaction'")).rowCount;

  it('reports a failed generator as RNG_UNAVAILABLE without leaking details, writes nothing and releases the chain head', async () => {
    await withDb('rng_failed', async (t) => {
      const good = new DeterministicSeedSource('failed');
      let calls = 0;
      const seedSource: SeedSource = { getSeed: async (n) => { if (++calls > 1) throw new Error('hsm-secret-detail'); return good.getSeed(n); } };
      const s = await createDrawService({ pool: t.pool, seedSource, sealKey, reseedEveryOps: 1 });
      const other = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('other'), sealKey });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        for (const op of [() => s.draw({ roundId: 'r', drawSeq: 1, spec: wheel }), () => s.commit('c', 'cs'), () => s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })]) {
          const e = await op().catch((x: unknown) => x) as PlatformError;
          expect(e).toBeInstanceOf(PlatformError);
          expect(e).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, message: 'random number generator unavailable', detail: { retryable: false, cause: 'seed_source' } });
          expect(`${e.message} ${JSON.stringify(e)}`).not.toContain('hsm-secret-detail');
        }
        expect((await t.pool.query('select (select count(*) from draw_log)::int as draws, (select count(*) from rounds)::int as rounds')).rows).toEqual([{ draws: 1, rounds: 0 }]);
        await t.pool.query('select * from chain_head where id = 1 for update nowait');
        expect((await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).seq).toBe(1); // replays need no randomness
        await other.draw({ roundId: 'r', drawSeq: 1, spec: wheel });
        expect((await s.audit()).chainOk).toBe(true);
      } finally { await s.shutdown(); await other.shutdown(); }
    });
  });

  it('reports a held chain head as retryable once lock_timeout expires', async () => {
    await withDb('rng_lock', async (t) => {
      const pool = quietPool(t.url, { lockTimeoutMs: 300 });
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('lock'), sealKey });
      const holder = await t.pool.connect();
      try {
        await holder.query('begin');
        await holder.query('select * from chain_head for update');
        await expect(s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, message: 'random number generator busy or unavailable', detail: { retryable: true, cause: '55P03' } });
        await holder.query('rollback');
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
      } finally { holder.release(true); await s.shutdown(); await pool.end(); }
    });
  });

  it('reports a held round as retryable from commit, close and reveal', async () => {
    await withDb('rng_roundlock', async (t) => {
      const pool = quietPool(t.url, { lockTimeoutMs: 100 });
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('roundlock'), sealKey });
      await s.commit('r', 'cs');
      const holder = await t.pool.connect();
      try {
        await holder.query('begin');
        await holder.query('select * from rounds for update');
        for (const op of [() => s.commit('r', 'cs'), () => s.close('r'), () => s.reveal('r'), () => s.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' })]) {
          await expect(op()).rejects.toMatchObject(busy);
        }
      } finally { holder.release(true); await s.shutdown(); await pool.end(); }
    });
  });

  it('reports a connection killed mid-draw as retryable, and the retry succeeds', async () => {
    await withDb('rng_killed', async (t) => {
      const pool = quietPool(t.url);
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('killed'), sealKey });
      const engine = engineOf(s);
      const evaluate = engine.evaluate.bind(engine);
      try {
        // 1: the connection dies while the generator is running, so the next statement finds it closed.
        engine.evaluate = async (spec) => { expect(await killOpenTransactions(t.pool)).toBe(1); await sleep(100); return evaluate(spec); };
        await expect(s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).rejects.toMatchObject(busy);
        engine.evaluate = evaluate;
        // 2: it dies while a statement is running (here: waiting for the chain head).
        const holder = await t.pool.connect();
        await holder.query('begin');
        await holder.query('select * from chain_head for update');
        const waiting = s.draw({ roundId: 'r', drawSeq: 0, spec: wheel }).catch((e: unknown) => e);
        await sleep(200);
        expect((await t.pool.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount).toBe(1);
        expect(await waiting).toMatchObject({ ...busy, detail: { retryable: true, cause: '57P01' } });
        await holder.query('rollback');
        holder.release();

        const drawn = await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        expect(await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).toEqual(drawn);
        expect((await s.audit())).toMatchObject({ chainOk: true, entries: 1 });
      } finally { engine.evaluate = evaluate; await s.shutdown(); await pool.end(); }
    });
  });

  it('reports an unreachable database and an exhausted pool as retryable', async () => {
    await withDb('rng_exhausted', async (t) => {
      const pool = createPool(t.url, { onError: () => undefined, connectionTimeoutMs: 200 });
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('exhausted'), sealKey });
      const held = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
      try {
        await expect(s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ ...busy, detail: { retryable: true, cause: 'CONNECT_TIMEOUT' } });
        await expect(s.audit()).rejects.toMatchObject(busy);
      } finally { for (const c of held) c.release(); }
      const nowhere = createPool('postgres://postgres@127.0.0.1:1/none', () => undefined);
      const lost = await createDrawService({ pool: nowhere, reseedPool: t.pool, seedSource: new DeterministicSeedSource('nowhere'), sealKey });
      await expect(lost.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ ...busy, detail: { retryable: true, cause: 'ECONNREFUSED' } });
      await s.shutdown(); await pool.end(); await nowhere.end();
    });
  });

  describe('classification of database errors', () => {
    const retryable = [
      '08000', '08001', '08003', '08004', '08006', '08007', '08P01', // connection exceptions
      '53000', '53100', '53200', '53300', '53400', // insufficient resources
      '57P01', '57P02', '57P03', '57P05', // shutdown, crash, starting up, idle session timeout
      '25006', '25P03', '40001', '40P01', '55P03', '57014',
      'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED',
      'EADDRNOTAVAIL', 'EMFILE', 'ENFILE', 'ENETDOWN', 'EHOSTDOWN', 'ENETRESET',
    ];
    it.each(retryable)('%s is retryable and shows nothing but the code', (code) => {
      const original = Object.assign(new Error('secret-host 10.0.0.7 is gone'), { code, address: 'secret-address' });
      const e = toPlatformError(original) as PlatformError;
      expect(e).toBeInstanceOf(PlatformError);
      expect(e.code).toBe(ErrorCode.RNG_UNAVAILABLE);
      expect(e.detail).toEqual({ retryable: true, cause: code });
      expect(`${e.message} ${JSON.stringify(e)}`).not.toMatch(/secret|10\.0/);
    });

    it.each([
      ['timeout exceeded when trying to connect', 'CONNECT_TIMEOUT'],
      ['Connection terminated due to connection timeout', 'CONNECT_TIMEOUT'],
      ['Connection terminated unexpectedly', 'CONNECTION_LOST'],
      ['Connection terminated', 'CONNECTION_LOST'],
      ['Client has encountered a connection error and is not queryable', 'CONNECTION_LOST'],
      ['Client was closed and is not queryable', 'CONNECTION_LOST'],
      ['Query read timeout', 'QUERY_TIMEOUT'],
    ])('the code-less pg error "%s" is retryable', (message, cause) => {
      expect(toPlatformError(new Error(message))).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true, cause } });
    });

    it.each(['28P01', '28000', '23505', '23514', '42P01', '42501', '22P02', '55000', '57000', '57P04', '25001', '25P02', '08', '530000', 'ENOENT', 'EACCES'])('%s stays untyped', (code) => {
      const original = Object.assign(new Error('bug'), { code });
      expect(toPlatformError(original)).toBe(original);
    });

    it('leaves plain, type and range errors and non-errors as they are', () => {
      for (const e of [new Error('x'), new TypeError('x is not a function'), new RangeError('n must be positive'), 'text', null, undefined, { code: '08006' }]) {
        expect(toPlatformError(e)).toBe(e);
      }
    });
  });

  it('reports a read-only database (a standby after failover) as retryable, and recovers', async () => {
    await withDb('rng_readonly', async (t) => {
      const pool = quietPool(t.url);
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('readonly'), sealKey });
      await s.commit('old', 'cs');
      const admin = await t.pool.connect(); // its own session stays writable
      const setReadOnly = async (value: 'on' | 'off') => {
        await admin.query(`do $$ begin execute format('alter database %I set default_transaction_read_only = ${value}', current_database()); end $$`);
        await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()');
        await sleep(100);
      };
      try {
        await setReadOnly('on');
        const readOnly = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true, cause: '25006' } };
        for (const op of [() => s.draw({ roundId: 'r', drawSeq: 0, spec: wheel }), () => s.commit('r', 'cs'), () => s.close('old'), () => s.reveal('old')]) {
          await expect(op()).rejects.toMatchObject(readOnly);
        }
        await setReadOnly('off');
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        await s.commit('r', 'cs');
        expect(await s.audit()).toMatchObject({ ok: true, entries: 1 });
      } finally { admin.release(true); await s.shutdown(); await pool.end(); }
    });
  });

  it('leaves programming errors untyped', async () => {
    const engine = engineOf(svc);
    const evaluate = engine.evaluate;
    const bug = new TypeError('x is not a function');
    engine.evaluate = async () => { throw bug; };
    try {
      expect(await svc.draw({ roundId: round(), drawSeq: 0, spec: wheel }).catch((e: unknown) => e)).toBe(bug);
    } finally { engine.evaluate = evaluate; }
  });
});

describe('audit', () => {
  /** A clean log with standard draws (seq 1-2), an open (3-4), a closed (5) and a revealed (6-7) fair round; triggers disabled. */
  const withLog = async (label: string, body: (s: DrawService, pool: Pool) => Promise<void>, opts: Partial<CreateDrawServiceOptions> = {}) => withDb(label, async (t) => {
    const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(label), sealKey, reseedEveryOps: 1, ...opts });
    try {
      const fair = (roundId: string, drawSeq: number) => s.draw({ roundId, drawSeq, spec: wheel, mode: 'fair' });
      for (const r of ['open', 'closed', 'revealed']) await s.commit(r, `seed-${r}`);
      await s.draw({ roundId: 'std', drawSeq: 0, spec: wheel });
      await s.draw({ roundId: 'std', drawSeq: 1, spec: wheel });
      await fair('open', 0); await fair('open', 1);
      await fair('closed', 0);
      await fair('revealed', 0); await fair('revealed', 1);
      await s.close('closed');
      await s.close('revealed'); await s.reveal('revealed');
      expect(await s.audit()).toEqual({
        ok: true, entries: 7, chainOk: true, headMatches: true, brokenAtSeq: null, fairMismatches: [], roundProblems: [], seedProblems: [], reseedChainOk: true, reseedHeadMatches: true, reseedBrokenAtId: null,
      });
      for (const table of ['draw_log', 'rounds', 'reseed_log']) await t.pool.query(`alter table ${table} disable trigger user`);
      await body(s, t.pool);
    } finally { await s.shutdown(); }
  });

  it('logs the commitment and client seed with every fair draw and binds both into the hash', async () => {
    await withLog('rng_material', async (s, pool) => {
      const rows = (await pool.query('select d.*, r.commitment from draw_log d left join rounds r using (round_id) order by seq')).rows;
      let prevHash = GENESIS_HASH;
      for (const r of rows) {
        const fair = r.mode === 'fair';
        expect([r.round_commitment, r.client_seed]).toEqual(fair ? [r.commitment, `seed-${r.round_id}`] : [null, null]);
        expect(r.reseed_event_id).toEqual(fair ? null : expect.stringMatching(/^[0-9a-f]{32}$/));
        expect(r.request_hash).toBe(fingerprint({ roundId: r.round_id, drawSeq: r.draw_seq, spec: r.request, mode: r.mode }));
        const material = [prevHash, r.draw_id, r.round_id, r.purpose, r.draw_seq, r.mode, r.request_hash, r.value, r.round_commitment, r.client_seed, r.reseed_event_id, r.created_at.toISOString()];
        expect(r.hash).toBe(sha256Hex(JSON.stringify(material)));
        expect(r.hash).toBe(computeHash({
          prevHash, drawId: r.draw_id, roundId: r.round_id, purpose: r.purpose, drawSeq: r.draw_seq, mode: r.mode, requestHash: r.request_hash,
          value: r.value, roundCommitment: r.round_commitment, clientSeed: r.client_seed, reseedEventId: r.reseed_event_id, createdAt: r.created_at,
        }));
        prevHash = r.hash;
      }
      for (const change of ["round_commitment = repeat('a', 64)", "client_seed = 'x'"]) {
        const before = (await pool.query('select round_commitment, client_seed from draw_log where seq = 3')).rows[0];
        await pool.query(`update draw_log set ${change} where seq = 3`);
        expect(await s.audit()).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: 3 });
        await pool.query('update draw_log set round_commitment = $1, client_seed = $2 where seq = 3', [before.round_commitment, before.client_seed]);
      }
      const { reseed_event_id } = (await pool.query("update draw_log set reseed_event_id = (select event_id from reseed_log where id = 1) where seq = 1 returning (select reseed_event_id from draw_log where seq = 1)")).rows[0];
      expect(await s.audit()).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: 1 });
      await pool.query('update draw_log set reseed_event_id = $1 where seq = 1', [reseed_event_id]);
      await expect(pool.query("update draw_log set reseed_event_id = repeat('a', 32) where seq = 3")).rejects.toMatchObject({ code: '23514' });
      await expect(pool.query("update draw_log set client_seed = 'x' where seq = 1")).rejects.toMatchObject({ code: '23514' });
      expect((await s.audit()).ok).toBe(true);
    });
  });

  it('detects an edited request on standard, unrevealed fair and revealed fair draws, even if the value still fits', async () => {
    await withLog('rng_request', async (s, pool) => {
      for (const [seq, change] of [[1, { max: 37 }], [3, { max: 37 }], [6, { max: 37 }], [2, { purpose: 'other' }], [7, { min: -1 }]] as const) {
        await pool.query('update draw_log set request = request || $2::jsonb where seq = $1', [seq, JSON.stringify(change)]);
        const report = await s.audit();
        expect(report).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: seq });
        expect(report.brokenReason).toMatch('purpose' in change ? /purpose/ : /request/);
        await pool.query('update draw_log set request = $2::jsonb where seq = $1', [seq, JSON.stringify(wheel)]);
      }
      expect((await s.audit()).ok).toBe(true);
    });
  });

  it('reports malformed rows instead of throwing', async () => {
    await withLog('rng_malformed', async (s, pool) => {
      const huge = { kind: 'shuffle', purpose: 'wheel', n: 4_000_000_000 };
      for (const seq of [1, 3, 6]) {
        for (const request of [{ kind: 'nope' }, null, [], 'text', huge, { ...wheel, extra: { $bigint: '1' } }]) {
          await pool.query('update draw_log set request = $2::jsonb where seq = $1', [seq, JSON.stringify(request)]);
          expect(await s.audit(), JSON.stringify(request)).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: seq, brokenReason: expect.stringMatching(/malformed/) });
        }
        await pool.query('update draw_log set request = $2::jsonb where seq = $1', [seq, JSON.stringify(wheel)]);
      }
      expect((await s.audit()).ok).toBe(true);
      await pool.query("update draw_log set created_at = 'infinity' where seq = 4");
      expect(await s.audit()).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: 4 });
      await pool.query("update reseed_log set created_at = 'infinity' where id = 2");
      await pool.query("update rounds set sealed_seed = '' where round_id = 'open'");
      expect(await s.audit()).toMatchObject({ ok: false, reseedChainOk: false, reseedBrokenAtId: 2, roundProblems: [{ roundId: 'open' }] });
    });
  });

  it('detects a commitment or client seed edited after fair draws, and a deleted round', async () => {
    await withLog('rng_rounds', async (s, pool) => {
      for (const [id, seqs] of [['open', [3, 4]], ['closed', [5]], ['revealed', [6, 7]]] as const) {
        const original = (await pool.query('select * from rounds where round_id = $1', [id])).rows[0];
        const forRows = (problem: RegExp) => seqs.map((seq) => ({ roundId: id, seq, problem: expect.stringMatching(problem) }));

        await pool.query("update rounds set client_seed = 'forged' where round_id = $1", [id]);
        expect(await s.audit()).toMatchObject({ ok: false, chainOk: true, fairMismatches: forRows(/client seed/), roundProblems: [] });
        await pool.query('update rounds set client_seed = $2, commitment = $3 where round_id = $1', [id, original.client_seed, 'a'.repeat(64)]);
        const edited = await s.audit();
        expect(edited).toMatchObject({ ok: false, chainOk: true });
        expect(edited.fairMismatches.filter((m) => m.seq !== null)).toEqual(forRows(/commitment/));
        expect(edited.roundProblems.map((p) => p.roundId)).toEqual(id === 'revealed' ? [] : [id]);

        await pool.query('delete from rounds where round_id = $1', [id]);
        expect(await s.audit()).toMatchObject({ ok: false, chainOk: true, fairMismatches: forRows(/missing/), roundProblems: [] });
        await pool.query(
          'insert into rounds select * from jsonb_populate_record(null::rounds, $1::jsonb)',
          [JSON.stringify({ ...original, sealed_seed: `\\x${original.sealed_seed.toString('hex')}` })],
        );
        expect((await s.audit()).ok).toBe(true);
      }
    });
  });

  it('detects swapped or replaced sealed seeds before any reveal', async () => {
    await withLog('rng_sealed', async (s, pool) => {
      await pool.query(`update rounds r set sealed_seed = o.sealed_seed from rounds o
        where (r.round_id, o.round_id) in (('open', 'closed'), ('closed', 'open'))`);
      const swapped = await s.audit();
      expect(swapped).toMatchObject({ ok: false, chainOk: true, fairMismatches: [] });
      expect(swapped.roundProblems).toEqual([
        { roundId: 'closed', problem: 'sealed seed cannot be opened' },
        { roundId: 'open', problem: 'sealed seed cannot be opened' },
      ]);
      await pool.query("update rounds set sealed_seed = $1 where round_id = 'open'", [seal(sealKey, Buffer.alloc(32, 7), 'open')]);
      expect((await s.audit()).roundProblems).toContainEqual({ roundId: 'open', problem: 'sealed seed does not match its commitment' });
    });
  });

  it('detects tampering with the reseed log', async () => {
    await withLog('rng_reseedlog', async (s, pool) => {
      const rows = (await pool.query('select * from reseed_log order by id')).rows;
      expect(rows.length).toBeGreaterThan(3);
      let prev = GENESIS_HASH;
      for (const r of rows) {
        expect(r.prev_hash).toBe(prev);
        expect(r.hash).toBe(sha256Hex(JSON.stringify([prev, r.event_id, r.reason, r.commitment, r.created_at.toISOString()])));
        prev = r.hash;
      }
      const id = Number(rows[2].id);
      const broken = (at: number) => ({ ok: false, chainOk: true, reseedChainOk: false, reseedBrokenAtId: at });
      for (const change of ["commitment = repeat('a', 64)", "event_id = repeat('a', 32)", "reason = 'manual'", "created_at = created_at + interval '1 second'", "hash = repeat('b', 64)", "prev_hash = repeat('b', 64)"]) {
        await pool.query(`update reseed_log set ${change} where id = $1`, [id]);
        expect(await s.audit(), change).toMatchObject(broken(id));
        await pool.query('update reseed_log set reason = $2, commitment = $3, created_at = $4, prev_hash = $5, hash = $6, event_id = $7 where id = $1',
          [id, rows[2].reason, rows[2].commitment, rows[2].created_at, rows[2].prev_hash, rows[2].hash, rows[2].event_id]);
      }
      expect((await s.audit()).ok).toBe(true);
      await pool.query('delete from reseed_log where id = $1', [id]);
      expect(await s.audit()).toMatchObject(broken(Number(rows[3].id)));
    });
  });

  it('reports a draw that was made before its reseed, with a tolerance for clock steps', async () => {
    expect(RESEED_ORDER_TOLERANCE_MS).toBe(5000);
    await withLog('rng_order', async (s, pool) => {
      const { reseed_event_id: id, created_at: drawn } = (await pool.query('select * from draw_log where seq = 2')).rows[0];
      const original = (await pool.query('select created_at from reseed_log where event_id = $1', [id])).rows[0].created_at;
      const move = (ms: number) => pool.query('update reseed_log set created_at = $2 where event_id = $1', [id, new Date(drawn.getTime() + ms)]);
      await move(RESEED_ORDER_TOLERANCE_MS + 1);
      expect(await s.audit()).toMatchObject({ ok: false, chainOk: true, reseedChainOk: false, seedProblems: [{ seq: 2, problem: 'drawn before its reseed' }] });
      await move(RESEED_ORDER_TOLERANCE_MS);
      expect((await s.audit()).seedProblems).toEqual([]);
      await pool.query("update reseed_log set created_at = 'infinity' where event_id = $1", [id]);
      expect((await s.audit()).seedProblems).toHaveLength(1);
      await pool.query('update reseed_log set created_at = $2 where event_id = $1', [id, original]);
      expect((await s.audit()).ok).toBe(true);
    });
  });

  it('refuses a revealed seed that is not 64 lowercase hex digits', async () => {
    const r = round();
    await svc.commit(r, 'cs');
    await svc.close(r);
    for (const bad of ['', 'ab', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), `${'a'.repeat(63)}g`, `${'a'.repeat(64)}\n`]) {
      await expect(db.pool.query("update rounds set state = 'REVEALED', revealed_seed = $2, revealed_at = now() where round_id = $1", [r, bad]), JSON.stringify(bad)).rejects.toMatchObject({ code: '23514' });
    }
    await svc.reveal(r);
  });

  it('reports missing or malformed revealed seeds and unknown states, even without any constraint', async () => {
    await withLog('rng_garbage', async (s, pool) => {
      await pool.query(`do $$ declare c record; begin
        for c in select conname from pg_constraint where conrelid = 'rounds'::regclass and contype = 'c' loop execute format('alter table rounds drop constraint %I', c.conname); end loop;
      end $$`);
      await pool.query('alter table rounds alter state drop not null, alter commitment drop not null, alter client_seed drop not null, alter sealed_seed drop not null');
      const good = (await pool.query("select revealed_seed from rounds where round_id = 'revealed'")).rows[0].revealed_seed as string;
      const setSeed = (v: string | null) => pool.query("update rounds set revealed_seed = $1 where round_id = 'revealed'", [v]);
      // `good` followed by anything decodes to the right bytes when the decoder stops at the first bad digit or ignores the case.
      for (const bad of [null, '', 'garbage', `${good}zz`, `${good}a`, good.toUpperCase(), good.slice(0, 62)]) {
        await setSeed(bad);
        const report = await s.audit();
        expect(report, String(bad)).toMatchObject({ ok: false, chainOk: true, roundProblems: [{ roundId: 'revealed', problem: 'revealed seed is missing or malformed' }] });
        await expect(s.reveal('revealed'), String(bad)).rejects.toMatchObject({ code: ErrorCode.INTERNAL, detail: { roundId: 'revealed' } });
      }
      await setSeed(good);
      expect((await s.audit()).ok).toBe(true);
      for (const state of ['BOGUS', '', 'revealed', null]) {
        await pool.query("update rounds set state = $1 where round_id = 'closed'", [state]);
        expect(await s.audit(), String(state)).toMatchObject({ ok: false, chainOk: true, roundProblems: [{ roundId: 'closed', problem: 'unknown round state' }] });
        await expect(s.reveal('closed')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
      }
      await pool.query('update rounds set commitment = null, client_seed = null, sealed_seed = null, revealed_seed = null, state = null');
      const report = await s.audit();
      expect(report).toMatchObject({ ok: false, chainOk: true });
      expect(report.roundProblems.map((p) => p.roundId)).toEqual(['closed', 'open', 'revealed']);
    });
  });

  it('detects reseed entries deleted from the end, also after the generator has gone on', async () => {
    await withDb('rng_reseedtail', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('reseedtail'), sealKey, reseedEveryOps: 1 });
      try {
        for (let i = 0; i < 4; i++) await s.commit(`r-${i}`, 'cs'); // reseed ids 1 to 4, and no draw that refers to them
        const head = (await t.pool.query('select * from reseed_head')).rows;
        expect(head).toEqual([{ id: 1, last_id: '4', last_hash: (await t.pool.query('select hash from reseed_log where id = 4')).rows[0].hash }]);
        expect(await s.audit()).toMatchObject({ ok: true, reseedChainOk: true, reseedHeadMatches: true });
        const cut = { ok: false, chainOk: true, reseedChainOk: false, reseedHeadMatches: false };

        await t.pool.query('update reseed_head set last_id = 3');
        expect(await s.audit()).toMatchObject({ ...cut, reseedBrokenAtId: null });
        await t.pool.query('update reseed_head set last_id = 4');

        await t.pool.query('alter table reseed_log disable trigger user');
        await t.pool.query('delete from reseed_log where id > 2');
        await t.pool.query('alter table reseed_log enable trigger user');
        expect(await s.audit()).toMatchObject({ ...cut, reseedBrokenAtId: null });
        await s.commit('r-4', 'cs');
        expect(await s.audit()).toMatchObject({ ...cut, reseedBrokenAtId: 5 }); // the new entry links to the deleted one

        await t.pool.query('delete from reseed_head');
        expect(await s.audit()).toMatchObject(cut);
        await expect(s.commit('r-5', 'cs')).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false } });
      } finally { await s.shutdown(); }
    });
  });

  it('detects a reseed log that was emptied', async () => {
    await withDb('rng_reseedempty', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('reseedempty'), sealKey });
      await t.pool.query('alter table reseed_log disable trigger user');
      await t.pool.query('delete from reseed_log');
      expect(await s.audit()).toMatchObject({ ok: false, chainOk: true, reseedChainOk: false, reseedHeadMatches: false, reseedBrokenAtId: null });
      await s.shutdown();
    });
  });

  it('keeps the reseed chain linear when several generators reseed at once', async () => {
    await withDb('rng_multi', async (t) => {
      const services = await Promise.all(Array.from({ length: 4 }, (_, i) => createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(`multi-${i}`), sealKey, reseedEveryOps: 1 })));
      await Promise.all(services.flatMap((s, i) => Array.from({ length: 5 }, (_, k) => s.commit(`m-${i}-${k}`, 'cs'))));
      expect(await reseedCount(t.pool)).toBe(4 * 5); // one init each, then one before every operation but the first
      expect((await services[0]!.audit()).ok).toBe(true);
      await Promise.all(services.map((s) => s.shutdown()));
    });
  });

  it('checks every row across page boundaries', async () => {
    await withDb('rng_pages', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('pages'), sealKey, auditPageSize: 5, reseedEveryOps: 1 });
      const add = async (from: number, to: number) => {
        for (let i = from; i <= to; i++) { await s.commit(`p-${i}`, 'cs'); await s.draw({ roundId: `p-${i}`, drawSeq: 0, spec: wheel, mode: 'fair' }); }
      };
      let have = 0;
      for (const n of [0, 1, 4, 5, 6, 10, 11]) {
        await add(have + 1, n);
        have = n;
        expect(await s.audit(), String(n)).toMatchObject({ ok: true, entries: n });
      }
      await t.pool.query('alter table draw_log disable trigger user; alter table rounds disable trigger user');
      await t.pool.query("update rounds set client_seed = 'forged'");
      expect((await s.audit()).fairMismatches.map((m) => m.seq)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
      await t.pool.query("update rounds set sealed_seed = '\\x00'");
      expect((await s.audit()).roundProblems).toHaveLength(11);
      for (const seq of [11, 10, 6, 5, 1]) {
        await t.pool.query("update draw_log set value = '99' where seq = $1", [seq]);
        expect(await s.audit()).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: seq, entries: seq - 1 });
      }
      await s.shutdown();
      for (const auditPageSize of [0, 1.5, -1]) {
        await expect(createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(`bad${auditPageSize}`), sealKey, auditPageSize })).rejects.toThrow(/auditPageSize/);
      }
    });
  });

  it('is clean at exactly one page, one page plus one and two pages of the default size', async () => {
    expect(AUDIT_PAGE_SIZE).toBe(500);
    await withDb('rng_page500', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('page500'), sealKey });
      let have = 0;
      for (const n of [500, 501, 1000]) {
        for (; have < n; have++) await s.draw({ roundId: 'big', drawSeq: have, spec: wheel });
        expect(await s.audit()).toMatchObject({ ok: true, entries: n });
      }
      await s.shutdown();
    });
  }, 60_000);

  it('returns clean reports while draws, rounds and reseeds are being written', async () => {
    await withDb('rng_live', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('live'), sealKey, reseedEveryOps: 3, auditPageSize: 4 });
      const writes = Promise.all(Array.from({ length: 30 }, async (_, i) => {
        if (i % 3 === 0) {
          await s.commit(`l-${i}`, 'cs');
          await s.draw({ roundId: `l-${i}`, drawSeq: 0, spec: wheel, mode: 'fair' });
          await s.close(`l-${i}`);
          await s.reveal(`l-${i}`);
        } else await s.draw({ roundId: 'live', drawSeq: i, spec: wheel });
      }));
      const reports = await Promise.all(Array.from({ length: 20 }, (_, i) => sleep(i * 5).then(() => s.audit())));
      await writes;
      for (const r of reports) expect(r).toMatchObject({ ok: true, fairMismatches: [], roundProblems: [] });
      expect(new Set(reports.map((r) => r.entries)).size).toBeGreaterThan(1); // the audits really overlapped the writes
      expect(await s.audit()).toMatchObject({ ok: true, entries: 30 });
      await s.shutdown();
    });
  });
});

describe('idempotency under concurrency', () => {
  const rowsOf = async (r: string) => (await db.pool.query('select value from draw_log where round_id = $1', [r])).rows;

  it.each(['standard', 'fair'] as const)('20 concurrent identical %s draws give one row and one value', async (mode) => {
    const r = round();
    if (mode === 'fair') await svc.commit(r, 'cs');
    const spec: DrawSpec = { ...wheel, max: 1_000_000_000 };
    const out = await Promise.all(Array.from({ length: 20 }, () => svc.draw({ roundId: r, drawSeq: 0, spec, mode })));
    for (const o of out) expect(o).toEqual(out[0]);
    expect(await rowsOf(r)).toEqual([{ value: out[0]!.value }]);
  });

  it('20 concurrent conflicting draws give one success and one row', async () => {
    const r = round();
    const out = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => svc.draw({ roundId: r, drawSeq: 0, spec: { ...wheel, max: 100 + i } })));
    const won = out.filter((o) => o.status === 'fulfilled');
    expect(won).toHaveLength(1);
    for (const o of out) if (o.status === 'rejected') expect(o.reason).toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(await rowsOf(r)).toEqual([{ value: won[0]!.value.value }]);
  });

  it('replays a fair draw after reveal, for concurrent callers too, and still refuses a different request', async () => {
    const r = round();
    await svc.commit(r, 'cs');
    const first = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await svc.close(r);
    const { serverSeed, commitment, clientSeed } = await svc.reveal(r);
    for (const again of await Promise.all(Array.from({ length: 5 }, () => svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })))) expect(again).toEqual(first);
    expect(verifyFairDraw({ serverSeedHex: serverSeed, commitment, clientSeed, roundId: r, drawSeq: 0, spec: wheel, claimed: first.value })).toBe(true);
    await expect(svc.draw({ roundId: r, drawSeq: 0, spec: { ...wheel, max: 37 }, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(await rowsOf(r)).toHaveLength(1);
  });

  it('leaves a gap in seq when a draw rolls back, and the audit stays clean', async () => {
    await withDb('rng_gap', async (t) => {
      let fail = false;
      const pool = interceptedPool(t.url, async (sql, run) => {
        if (/update chain_head/.test(sql) && fail) { fail = false; throw new Error('crash after insert'); }
        return run();
      });
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('gap'), sealKey });
      await s.draw({ roundId: 'g', drawSeq: 0, spec: wheel });
      fail = true;
      await expect(s.draw({ roundId: 'g', drawSeq: 1, spec: wheel })).rejects.toThrow('crash after insert');
      expect((await s.draw({ roundId: 'g', drawSeq: 1, spec: wheel })).seq).toBe(3);
      expect(await s.audit()).toMatchObject({ ok: true, entries: 2 });
      await s.shutdown();
      await pool.end();
    });
  });
});
