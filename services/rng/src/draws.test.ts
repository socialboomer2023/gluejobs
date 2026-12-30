import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, createServer, type Socket } from 'node:net';
import { fingerprint } from '@gp/idempotency';
import { createPool as makePool, createTestDatabase, type Pool, type TestDatabase } from '@gp/db';
import { ErrorCode, PlatformError, type DrawSpec } from '@gp/contracts';
import { AUDIT_PAGE_SIZE, computeHash, createDrawService as create, DEFAULT_DRAW_TIMEOUTS, DrawService, GENESIS_HASH, RESEED_ORDER_TOLERANCE_MS, toPlatformError, type CreateDrawServiceOptions } from './draws';
import { EngineFailureError, EngineUnavailableError, type RngEngine } from './engine';
import { open, seal, sha256Hex, verifyFairDraw } from './fair';
import { rngMigrations } from './migrations';
import type { SeedSource } from './seed';
import { DeterministicSeedSource, testSealKey } from './testing';

/** What a test has open on one database, so that it is closed however the test ends. */
interface Opened { services: DrawService[]; pools: Pool[]; drop: () => Promise<void> }
const opened = new Map<string, Opened>();
const openedOn = (pool: Pool): Opened | undefined => opened.get(new URL(pool.options.connectionString!).pathname);

const createPool: typeof makePool = (url, options) => {
  const pool = makePool(url, options);
  openedOn(pool)?.pools.push(pool);
  return pool;
};
const createDrawService: typeof create = async (opts) => {
  const s = await create(opts);
  openedOn(opts.pool)?.services.push(s);
  return s;
};

/** Runs body against its own migrated database, for tests that disable triggers, drop tables or kill connections. */
async function withDb(label: string, body: (t: TestDatabase) => Promise<void>): Promise<void> {
  const t = await createTestDatabase(label, [rngMigrations]);
  const key = new URL(t.url).pathname;
  const mine: Opened = { services: [], pools: [], drop: () => t.drop() };
  opened.set(key, mine);
  try { await body(t); } finally {
    // All of this has normally been done by the body. After a failure a client may still be checked out, and end() would wait for it.
    const closed = Promise.allSettled([...mine.services.map((s) => s.shutdown()), ...mine.pools.filter((p) => !p.ended).map((p) => p.end())]);
    await Promise.race([closed, sleep(5000)]);
    await t.drop();
    opened.delete(key);
  }
}
/** A test that ran into its time limit never reaches the end of withDb. */
afterAll(async () => { await Promise.allSettled([...opened.values()].map((o) => o.drop())); });

const sleep = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); });
/** Polls until `condition` holds. The limit only ends a test that has failed anyway, so it is far above any normal wait. */
async function waitFor(what: string, condition: () => boolean | Promise<boolean>, limitMs = 30_000): Promise<void> {
  const until = performance.now() + limitMs;
  while (!(await condition())) {
    if (performance.now() > until) throw new Error(`still waiting after ${limitMs} ms for: ${what}`);
    await sleep(10);
  }
}
/** Whether some transaction holds the chain head. */
const headHeld = async (pool: Pool): Promise<boolean> => (await pool.query('select 1 from chain_head where id = 1 for update skip locked')).rowCount === 0;
/** How many sessions of this database are waiting for a lock. */
const lockWaiters = async (pool: Pool): Promise<number> => (await pool.query("select 1 from pg_stat_activity where datname = current_database() and backend_type = 'client backend' and wait_event_type = 'Lock'")).rowCount!;
/** The server processes behind the connections to this database, including the one that asks. */
const backends = async (pool: Pool): Promise<number[]> => (await pool.query("select pid from pg_stat_activity where datname = current_database() and backend_type = 'client backend'")).rows.map((r) => r.pid);

let db: TestDatabase;
let svc: DrawService;
const sealKey = testSealKey(5);

beforeAll(async () => {
  db = await createTestDatabase('rng', [rngMigrations]);
  svc = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('draws'), sealKey, reseedEveryOps: 50 });
});
afterAll(async () => { await svc?.shutdown(); await db?.drop(); });

let n = 0;
const round = () => `round-${++n}`;
const wheel: DrawSpec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };
/** What must happen before the first fair draw: the server commits to its seed, and only then the player supplies theirs. */
const openRound = async (s: DrawService, roundId: string, clientSeed: string): Promise<{ commitment: string }> => {
  const committed = await s.commit(roundId);
  await s.setClientSeed(roundId, clientSeed);
  return committed;
};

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

  const withTamperDb = (label: string, body: (s: DrawService, pool: TestDatabase['pool']) => Promise<void>) => withDb(label, async (t) => {
    const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(label), sealKey });
    for (let i = 0; i < 5; i++) await s.draw({ roundId: 'tr', drawSeq: i, spec: wheel });
    expect(await s.audit()).toMatchObject({ chainOk: true, entries: 5 });
    await t.pool.query('alter table draw_log disable trigger draw_log_immutable'); // what an owner or superuser could do
    await body(s, t.pool);
  });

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
    const { commitment } = await openRound(svc, r, 'player-seed');
    expect(commitment).toMatch(/^[0-9a-f]{64}$/);
    expect((await svc.commit(r)).commitment).toBe(commitment); // idempotent, also once the client seed is set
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
    await openRound(svc, r, 'cs');
    const first = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await svc.close(r);
    await expect(svc.draw({ roundId: r, drawSeq: 1, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    expect(await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).toEqual(first);
    await expect(svc.close('no-such-round')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(svc.reveal('no-such-round')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('commit knows no client seed: it seals the server seed and publishes the commitment, and fair draws wait for the client seed', async () => {
    const r = round();
    const { commitment, ...rest } = await svc.commit(r);
    expect(rest).toEqual({});
    const stored = async () => (await db.pool.query('select state, commitment, client_seed, sealed_seed from rounds where round_id = $1', [r])).rows[0];
    const before = await stored();
    expect(before).toMatchObject({ state: 'COMMITTED', commitment, client_seed: null });
    expect(sha256Hex(open(sealKey, before.sealed_seed, r))).toBe(commitment);
    const fair = () => svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await expect(fair()).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, message: 'client seed not set', detail: { roundId: r } });
    expect((await db.pool.query('select 1 from draw_log where round_id = $1', [r])).rowCount).toBe(0);

    expect(await svc.setClientSeed(r, 'mine')).toEqual({ clientSeed: 'mine' });
    expect(await stored()).toEqual({ ...before, client_seed: 'mine' }); // the server seed was fixed before the client seed existed
    const drawn = await fair();
    await svc.close(r);
    const revealed = await svc.reveal(r);
    expect(revealed).toMatchObject({ commitment, clientSeed: 'mine' });
    expect(verifyFairDraw({ ...revealed, serverSeedHex: revealed.serverSeed, roundId: r, drawSeq: 0, spec: wheel, claimed: drawn.value })).toBe(true);
  });

  it('commit takes only a round id and rejects a bad one', async () => {
    const r = round();
    // @ts-expect-error a client seed is not a parameter of commit
    const { commitment } = await svc.commit(r, 'x');
    expect((await db.pool.query('select client_seed from rounds where round_id = $1', [r])).rows).toEqual([{ client_seed: null }]);
    expect(await svc.commit(r)).toEqual({ commitment });
    await expect(svc.commit('bad id')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('setClientSeed: once per round, idempotent for the same value, only while the round is open', async () => {
    const r = round();
    await expect(svc.setClientSeed(r, 'one')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, detail: { roundId: r } });
    await svc.commit(r);
    for (const bad of ['', 'has space', 'a'.repeat(129), 'é', 'x\n', null, undefined, 5]) await expect(svc.setClientSeed(r, bad as string), String(bad)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(svc.setClientSeed('bad id', 'one')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect(await svc.setClientSeed(r, 'one')).toEqual({ clientSeed: 'one' });
    const again = async () => {
      expect(await svc.setClientSeed(r, 'one')).toEqual({ clientSeed: 'one' });
      await expect(svc.setClientSeed(r, 'two')).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT, detail: { roundId: r } });
    };
    await again();
    await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await again(); // a retry whose first answer was lost may come after the first draw
    await svc.close(r);
    for (const seed of ['one', 'two']) await expect(svc.setClientSeed(r, seed)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { state: 'CLOSED' } });
    await svc.reveal(r);
    await expect(svc.setClientSeed(r, 'one')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { state: 'REVEALED' } });
    expect((await db.pool.query('select client_seed from rounds where round_id = $1', [r])).rows).toEqual([{ client_seed: 'one' }]);
  });

  it('a round without a client seed can be closed and revealed; its client seed is null and nothing verifies against it', async () => {
    const r = round();
    const { commitment } = await svc.commit(r);
    await svc.close(r);
    await expect(svc.setClientSeed(r, 'late')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    const revealed = await svc.reveal(r);
    expect(revealed).toEqual({ serverSeed: expect.stringMatching(/^[0-9a-f]{64}$/), commitment, clientSeed: null });
    expect(await svc.reveal(r)).toEqual(revealed);
    for (let v = 0; v <= 36; v++) expect(verifyFairDraw({ ...revealed, serverSeedHex: revealed.serverSeed, roundId: r, drawSeq: 0, spec: wheel, claimed: v })).toBe(false);
    expect((await svc.audit()).ok).toBe(true);
  });

  it('fair draws that were logged without a client seed on the round: setClientSeed refuses and the audit reports them', async () => {
    await withDb('rng_noclientseed', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('noclientseed'), sealKey });
      await openRound(s, 'r', 'cs');
      await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' });
      await t.pool.query('alter table rounds disable trigger user');
      await t.pool.query('update rounds set client_seed = null, client_seed_at = null');
      await t.pool.query('alter table rounds enable trigger user');
      await expect(s.setClientSeed('r', 'chosen-later')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
      const missing = { ok: false, chainOk: true, fairMismatches: [{ roundId: 'r', seq: 1, problem: 'round has no client seed although a fair draw was logged' }] };
      expect(await s.audit()).toMatchObject(missing);
      await s.close('r');
      expect((await s.reveal('r')).clientSeed).toBeNull();
      expect(await s.audit()).toMatchObject(missing);
    });
  });

  describe('client_seed_at', () => {
    it('is set with the client seed from the service clock, and nothing can change either afterwards', async () => {
      await withDb('rng_seedat', async (t) => {
        const times = [new Date('2026-01-01T00:00:00.000Z'), new Date('2026-01-01T00:00:10.000Z')];
        let i = 0;
        const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('seedat'), sealKey, now: () => times[Math.min(i++, 1)] });
        await s.commit('r'); // created_at = times[0]
        expect((await t.pool.query('select client_seed_at from rounds')).rows[0].client_seed_at).toBeNull();
        await s.setClientSeed('r', 'cs');
        expect((await t.pool.query('select client_seed, client_seed_at from rounds')).rows[0]).toEqual({ client_seed: 'cs', client_seed_at: times[1] });
        await s.setClientSeed('r', 'cs'); // same value again: no change
        expect((await t.pool.query('select client_seed_at from rounds')).rows[0].client_seed_at).toEqual(times[1]);
        await expect(t.pool.query("update rounds set client_seed_at = '2026-01-01T00:00:01Z'")).rejects.toThrow(/immutable|set once/);
        await expect(t.pool.query("update rounds set client_seed_at = null")).rejects.toThrow();
        await expect(t.pool.query("update rounds set client_seed = 'other', client_seed_at = '2026-01-01T00:00:20Z'")).rejects.toThrow(/set once/);
        await s.shutdown();
      });
    });

    it('rejects a client seed without its time, a time without a seed, and inserts that carry either', async () => {
      await withDb('rng_seedat_guard', async (t) => {
        const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('seedat2'), sealKey });
        await s.commit('r');
        await expect(t.pool.query("update rounds set client_seed = 'x'")).rejects.toThrow();
        await expect(t.pool.query('update rounds set client_seed_at = now()')).rejects.toThrow();
        const insert = (cols: string, vals: string) => t.pool.query(`insert into rounds (round_id, state, commitment, sealed_seed, created_at, ${cols}) values ('ins', 'COMMITTED', repeat('a', 64), '\\x00', now(), ${vals})`);
        await expect(insert('client_seed, client_seed_at', "'cs', now()")).rejects.toThrow(/inserted|client seed/i);
        await expect(insert('client_seed', "'cs'")).rejects.toThrow();
        await expect(insert('client_seed_at', 'now()')).rejects.toThrow();
        await s.shutdown();
      });
    });
  });

  it('concurrent first commits of one round agree on one commitment', async () => {
    const r = round();
    const out = await Promise.all(Array.from({ length: 6 }, () => svc.commit(r)));
    expect(new Set(out.map((o) => o.commitment)).size).toBe(1);
  });

  it('never stores the server seed in the clear before reveal, and the sealed value is not the seed', async () => {
    const r = round();
    const { commitment } = await svc.commit(r);
    const row = (await db.pool.query('select sealed_seed, revealed_seed from rounds where round_id = $1', [r])).rows[0];
    expect(row.revealed_seed).toBeNull();
    expect(Buffer.from(row.sealed_seed).toString('hex')).not.toContain(commitment);
    const { serverSeed } = await (async () => { await svc.close(r); return svc.reveal(r); })();
    expect(Buffer.from(row.sealed_seed).includes(Buffer.from(serverSeed, 'hex'))).toBe(false);
  });

  it('audit flags a revealed seed that does not match its commitment and a fair value that does not re-derive', async () => {
    await withDb('rng_fairaudit', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('fa'), sealKey });
      await openRound(s, 'fr', 'cs');
      await s.draw({ roundId: 'fr', drawSeq: 0, spec: wheel, mode: 'fair' });
      await s.close('fr');
      await s.reveal('fr');
      expect((await s.audit()).fairMismatches).toEqual([]);
      await t.pool.query('alter table rounds disable trigger user'); // what an owner or superuser could do
      await t.pool.query("update rounds set revealed_seed = repeat('ab', 32) where round_id = 'fr'");
      expect((await s.audit()).fairMismatches).toEqual([{ roundId: 'fr', seq: null, problem: 'revealed seed does not match its commitment' }]);
    });
  });
});

const quietPool = (url: string, opts: { lockTimeoutMs?: number } = {}): Pool => createPool(url, { onError: () => undefined, ...opts });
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
      const others = await backends(t.pool);
      const own = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('own'), sealKey });
      const ownPids = (await backends(t.pool)).filter((pid) => !others.includes(pid));
      expect(ownPids).toHaveLength(1);
      const given = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('given'), sealKey });
      const givenPid = (await reseedPool.query('select pg_backend_pid() as pid')).rows[0].pid;
      await own.shutdown();
      await own.shutdown();
      await given.shutdown();
      await waitFor('the connection of the own pool to go', async () => !(await backends(t.pool)).includes(ownPids[0]!));
      expect((await reseedPool.query('select pg_backend_pid() as pid')).rows).toEqual([{ pid: givenPid }]); // still open, and the same one
      expect((await t.pool.query('select 1 as one')).rows).toEqual([{ one: 1 }]);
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

/** The tests of the next two groups run side by side: each has its own database, services and proxies. */
const SIDE_BY_SIDE = { concurrent: true, timeout: 60_000 };

describe('an outage while a reseed must be recorded', SIDE_BY_SIDE, () => {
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
      const reseedPool = quietPool(t.url);
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('shortage'), sealKey, reseedEveryOps: 2 });
      try {
        for (let i = 0; i < 2; i++) await s.draw({ roundId: 'r', drawSeq: i, spec: wheel });
        const held = await Promise.all(Array.from({ length: reseedPool.options.max }, async () => { const c = await reseedPool.connect(); c.on('error', () => undefined); return c; }));
        const { connectionTimeoutMillis } = reseedPool.options;
        reseedPool.options.connectionTimeoutMillis = 100; // the pool is empty now, so this limit cannot end a healthy attempt
        for (let i = 0; i < 4; i++) { // the first refusal comes after four attempts, each later one after one
          await expect(s.draw({ roundId: 'r', drawSeq: 2, spec: wheel })).rejects.toMatchObject(pending);
          await expect(s.commit('c')).rejects.toMatchObject(pending);
        }
        reseedPool.options.connectionTimeoutMillis = connectionTimeoutMillis;
        expect([await drawCount(t.pool), await reseedCount(t.pool)]).toEqual([2, 1]);
        const pids = held.map((c) => (c as unknown as { processID: number }).processID);
        for (const pid of pids) await t.pool.query('select pg_terminate_backend($1)', [pid]);
        await waitFor('the killed connections to go', async () => !(await backends(t.pool)).some((pid) => pids.includes(pid)));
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
        await expect(s.commit('c')).rejects.toMatchObject(failed);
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
      let stop = false;
      try {
        const refused = Array<number>(20).fill(0);
        const servedBy = Array<number>(20).fill(0);
        const total = (counts: number[]) => counts.reduce((a, b) => a + b, 0);
        const worker = async (w: number) => {
          let served = 0;
          while (!stop) {
            try { await s.draw({ roundId: `w-${w}`, drawSeq: served, spec: wheel }); servedBy[w] = ++served; } catch (e) { expect(e).toMatchObject(pending); refused[w]!++; await sleep(10); }
          }
          return served;
        };
        const workers = refused.map((_, w) => worker(w));
        await waitFor('some draws', () => total(servedBy) >= 40);
        proxy.down();
        const eachRefusedAgain = async (times: number) => { const from = [...refused]; await waitFor('every worker to be refused', () => refused.every((r, w) => r >= from[w]! + times)); };
        await eachRefusedAgain(1); // so no draw from before the outage is still running
        const during = await drawCount(t.pool);
        await eachRefusedAgain(5);
        expect(await drawCount(t.pool)).toBe(during); // the seed ran out and nothing more was drawn
        proxy.up();
        await waitFor('draws after the outage', () => total(servedBy) > during + 20);
        stop = true;
        const served = (await Promise.all(workers)).reduce((a, b) => a + b, 0);
        expect(served).toBeGreaterThan(during);
        expect(await drawCount(t.pool)).toBe(served);
        expect(unrecorded).toEqual([]);
        // At most 5 draws per recorded seed, none before the reseed it was drawn under.
        const rows = (await t.pool.query('select r.id, count(*)::int as n, bool_and(d.created_at >= r.created_at) as after from draw_log d left join reseed_log r on r.event_id = d.reseed_event_id group by r.id')).rows;
        for (const r of rows) { expect(r.id).not.toBeNull(); expect(r.n).toBeLessThanOrEqual(5); expect(r.after).toBe(true); }
        expect(await s.audit()).toMatchObject({ ok: true, entries: served });
      } finally { stop = true; await s.shutdown(); await pool.end(); await reseedPool.end(); await proxy.close(); }
    });
  });

  it('survives 24 outages', async () => {
    await withDb('rng_outages', async (t) => {
      const drawPath = await flakyDatabase(t.url);
      const reseedPath = await flakyDatabase(t.url);
      const unrecorded: unknown[] = [];
      const pool = checkedPool(t, drawPath.url, unrecorded);
      const reseedPool = quietPool(reseedPath.url);
      const s = await createDrawService({ pool, reseedPool, seedSource: new DeterministicSeedSource('outages'), sealKey, reseedEveryOps: 10 });
      let stop = false;
      try {
        const causes = new Map<string, number>();
        const refusals = () => [...causes.values()].reduce((a, b) => a + b, 0);
        let served = 0;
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
          await waitFor('draws after the outage', () => served > before + 10); // working again, and past a reseed
          const reseedOnly = outage % 2 === 0;
          const waited = causes.get('reseed_pending') ?? 0;
          const refused = refusals();
          reseedPath.down();
          if (!reseedOnly) drawPath.down();
          // Every outage outlasts all attempts of one operation to record a reseed, which take 350 ms.
          await Promise.all([sleep(400), waitFor('refused draws', () => (reseedOnly ? (causes.get('reseed_pending') ?? 0) >= waited + 4 : refusals() >= refused + 4))]);
          drawPath.up();
          reseedPath.up();
        }
        const last = served;
        await waitFor('draws after the last outage', () => served > last + 10);
        stop = true;
        await workers;
        expect(unrecorded).toEqual([]);
        expect(await drawCount(t.pool)).toBe(served);
        expect(await s.audit()).toMatchObject({ ok: true, entries: served });
      } finally { stop = true; await s.shutdown(); await pool.end(); await reseedPool.end(); await drawPath.close(); await reseedPath.close(); }
    });
  });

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
        await a.commit(`a-${i}`); await b.commit(`b-${i}`);
        const again = () => Promise.allSettled([a.commit(`a2-${i}`), b.commit(`b2-${i}`)]);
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
  });

  it('keeps one reseed connection open however long the generator is idle', async () => {
    await withDb('rng_warm', async (t) => {
      const pool = quietPool(t.url);
      pool.options.idleTimeoutMillis = 50; // what the sibling pool would inherit
      const others = await backends(t.pool);
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('warm'), sealKey, reseedEveryOps: 1 });
      const pids = async () => (await backends(t.pool)).filter((pid) => !others.includes(pid));
      try {
        const warm = await pids();
        expect(warm).toHaveLength(1);
        await sleep(200); // four times the idle limit
        expect(await pids()).toEqual(warm);
        await s.commit('a');
        await s.commit('b');
        await waitFor('the idle draw connection to go', async () => (await pids()).length === 1);
        await sleep(200);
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
  let swallowed = 0;
  let trigger: string | undefined;
  const freeze = () => { frozen = true; for (const c of connections) c.dead = true; };
  const server = createServer({ allowHalfOpen: true }, (inbound) => {
    const conn: { dead: boolean; inbound: Socket; outbound?: Socket } = { dead: frozen, inbound };
    connections.add(conn);
    inbound.on('error', () => undefined).on('close', () => { if (!conn.dead) connections.delete(conn); });
    if (frozen) { inbound.on('data', () => { swallowed++; }); return; }
    const outbound = connect({ port: Number(target.port), host: target.hostname, allowHalfOpen: true });
    conn.outbound = outbound.on('error', () => undefined);
    for (const [a, b] of [[inbound, outbound], [outbound, inbound]] as const) {
      a.on('data', (d) => {
        if (trigger !== undefined && a === inbound && d.includes(trigger)) { trigger = undefined; freeze(); }
        if (!conn.dead) b.write(d); else if (a === inbound) swallowed++;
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
    /** How many messages of clients got lost so far. */
    swallowed: () => swallowed,
    /** Waits until no client socket exists any more: a destroyed one answers any byte with a reset, which the next write notices. */
    noOpenClients: () => waitFor('the client sockets to be destroyed', () => {
      const alive = [...connections].filter((c) => !c.inbound.destroyed);
      for (const c of alive) c.inbound.write('N');
      return alive.length === 0;
    }),
    close: async () => {
      for (const c of connections) { c.inbound.destroy(); c.outbound?.destroy(); }
      await new Promise((ok) => { server.close(ok); });
    },
  };
}

/**
 * Short limits for a silent connection. Healthy statements take a few ms, so each limit is still more than a hundred times that.
 * They keep the order of the defaults: connect and statement < query < deadline.
 */
const SHORT = { reseedDeadlineMs: 1500, reseedConnectMs: 750, reseedLockMs: 500, reseedStatementMs: 750, reseedQueryMs: 1000, shutdownGraceMs: 500 };
/** How much later than its time limit an operation may end on a busy machine. Without the limit it would never end. */
const SLACK_MS = 4000;

describe('a reseed connection that goes silent', SIDE_BY_SIDE, () => {
  const pending = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true, cause: 'reseed_pending' } };
  type Proxy = Awaited<ReturnType<typeof freezingDatabase>>;
  /** Service A keeps its draw connections direct and has its own (default) reseed pool behind the proxy; B is all direct. */
  const withFrozen = (label: string, everyA: number, body: (x: { t: TestDatabase; a: DrawService; b: DrawService; proxy: Proxy; headLocks: () => number }) => Promise<void>, everyB = 1000) => withDb(label, async (t) => {
    const proxy = await freezingDatabase(t.url);
    let headLocks = 0; // how often a draw of A has asked for the chain head
    const pool = interceptedPool(t.url, async (sql, run) => { if (/chain_head where id = 1 for update/.test(sql)) headLocks++; return run(); });
    pool.options.connectionString = proxy.url; // copied by the reseed pool, which is made now
    const a = await createDrawService({ pool, seedSource: new DeterministicSeedSource(`${label}-a`), sealKey, reseedEveryOps: everyA, timeouts: SHORT });
    pool.options.connectionString = t.url;
    const b = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource(`${label}-b`), sealKey, reseedEveryOps: everyB, timeouts: SHORT });
    try { await body({ t, a, b, proxy, headLocks: () => headLocks }); } finally { await a.shutdown(); await b.shutdown(); await pool.end(); await proxy.close(); }
  });
  const timed = async <T>(p: Promise<T>) => { const from = performance.now(); const result = await p.then((value) => ({ value }), (error: unknown) => ({ error })); return { ...result, ms: performance.now() - from }; };

  it('the draw fails as retryable within the deadline, frees the chain head, and recovers once the network is back', async () => {
    await withFrozen('rng_frozen', 1, async ({ t, a, b, proxy }) => {
      await a.draw({ roundId: 'a', drawSeq: 0, spec: wheel });
      proxy.freeze();
      const drawing = timed(a.draw({ roundId: 'a', drawSeq: 1, spec: wheel }));
      await waitFor('A to hold the chain head', () => headHeld(t.pool));
      const waiting = timed(b.draw({ roundId: 'b', drawSeq: 0, spec: wheel }));
      const failed = await drawing;
      expect(failed).toMatchObject({ error: pending });
      expect(failed.ms).toBeLessThan(SHORT.reseedDeadlineMs + SLACK_MS);
      expect(await waiting).toHaveProperty('value'); // even the draw that was queued behind A
      const next = await timed(b.draw({ roundId: 'b', drawSeq: 1, spec: wheel }));
      expect(next).toHaveProperty('value');
      expect(next.ms).toBeLessThan(2000); // nothing to wait for
      expect(await headHeld(t.pool)).toBe(false);
      const again = await timed(a.draw({ roundId: 'a', drawSeq: 1, spec: wheel })); // now on a new connection, which gets no answer either
      expect(again).toMatchObject({ error: pending });
      expect(again.ms).toBeLessThan(SHORT.reseedDeadlineMs + SLACK_MS);
      proxy.unfreeze();
      await a.draw({ roundId: 'a', drawSeq: 1, spec: wheel });
      expect(await a.audit()).toMatchObject({ ok: true, entries: 4 });
    });
  });

  it('under load the silent instance blocks the others once, not for the whole outage', async () => {
    await withFrozen('rng_convoy', 5, async ({ t, a, b, proxy, headLocks }) => {
      for (let i = 0; i < 5; i++) await a.draw({ roundId: 'a', drawSeq: i, spec: wheel });
      proxy.freeze();
      let stop = false;
      const refused = Array<number>(20).fill(0);
      const allRefused = (times: number) => refused.every((r) => r >= times);
      const workers = Promise.all(refused.map(async (_, w) => {
        while (!stop) { await expect(a.draw({ roundId: `a-${w}`, drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } }); refused[w]!++; }
      }));
      try {
        await waitFor('A to hold the chain head', () => headHeld(t.pool));
        const first = await timed(b.draw({ roundId: 'b', drawSeq: 0, spec: wheel })); // behind the draws of A that already queue for the chain head
        expect(first).toHaveProperty('value');
        expect(first.ms).toBeLessThan(SHORT.reseedDeadlineMs + 3000); // one attempt of A; an attempt for each of the 20 would take 15 s or more
        await waitFor('the draws of A that began before the outage was noticed', () => allRefused(1));
        const locksBefore = headLocks();
        let served = 0;
        while (!allRefused(5)) { // B draws while A makes four more attempts at least
          const o = await timed(b.draw({ roundId: 'b', drawSeq: ++served, spec: wheel }));
          expect(o).toHaveProperty('value');
          expect(o.ms).toBeLessThan(3000);
          await sleep(5);
        }
        expect(headLocks()).toBe(locksBefore); // none of these attempts held up B, not even for a moment
        expect(served).toBeGreaterThanOrEqual(4); // one for each attempt; normally hundreds
        // What A has already drawn can still be replayed, and a changed request is still a conflict.
        const replay = await timed(a.draw({ roundId: 'a', drawSeq: 0, spec: wheel }));
        expect(replay).toMatchObject({ value: { seq: 1 } });
        expect(headLocks()).toBe(locksBefore); // it was answered before the chain head and the generator, which would have refused it
        await expect(a.draw({ roundId: 'a', drawSeq: 0, spec: { ...wheel, max: 5 } })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
      } finally { stop = true; }
      await workers;
      proxy.unfreeze();
      await a.draw({ roundId: 'a', drawSeq: 5, spec: wheel });
      expect(await a.audit()).toMatchObject({ ok: true });
    });
  });

  it('a transaction cut off in the middle does not keep the reseed log locked for the other instances', async () => {
    await withFrozen('rng_cutoff', 1, async ({ t, a, b, proxy }) => {
      await a.draw({ roundId: 'a', drawSeq: 0, spec: wheel });
      await b.draw({ roundId: 'b', drawSeq: 0, spec: wheel });
      proxy.freezeOn('insert into reseed_log'); // the server never hears of A again, while A's session holds both reseed locks
      await expect(a.draw({ roundId: 'a', drawSeq: 1, spec: wheel })).rejects.toMatchObject(pending);
      const from = performance.now();
      await waitFor('the server to free the reseed log', () => b.draw({ roundId: 'b', drawSeq: 1, spec: wheel }).then(() => true, () => false));
      expect(performance.now() - from).toBeLessThan(SHORT.reseedDeadlineMs + SLACK_MS); // the idle limit of A's session is the deadline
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
      if (drawing) await waitFor('the reseed to be under way', () => proxy.swallowed() > 0);
      const { ms } = await timed(a.shutdown());
      expect(ms).toBeLessThan(SHORT.shutdownGraceMs + SLACK_MS);
      await proxy.noOpenClients();
      if (drawing) expect(await drawing).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
    });
  });

  it('the deadline holds for a reseed pool without any timeouts of its own, and the silent connection is discarded', async () => {
    await withDb('rng_deadline', async (t) => {
      const proxy = await freezingDatabase(t.url);
      const reseedPool = createPool(proxy.url, { onError: () => undefined, statementTimeoutMs: 0, lockTimeoutMs: 0, connectionTimeoutMs: 0 });
      const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('deadline'), sealKey, reseedEveryOps: 1, timeouts: { reseedDeadlineMs: SHORT.reseedDeadlineMs } });
      try {
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        proxy.freeze();
        const o = await timed(s.draw({ roundId: 'r', drawSeq: 1, spec: wheel }));
        expect(o).toMatchObject({ error: pending });
        expect(o.ms).toBeGreaterThan(SHORT.reseedDeadlineMs - 100);
        expect(o.ms).toBeLessThan(SHORT.reseedDeadlineMs + SLACK_MS);
        await waitFor('the silent connection to be discarded', () => reseedPool.totalCount === 0);
        await proxy.noOpenClients();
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
      const o = await timed(createDrawService({ pool, seedSource: new DeterministicSeedSource('frozenstart'), sealKey, timeouts: SHORT }));
      expect(o).toMatchObject({ error: expect.any(EngineUnavailableError) });
      expect(o.ms).toBeLessThan(SHORT.reseedDeadlineMs + SLACK_MS);
      await pool.end(); await proxy.close();
    });
  });

  it.each([
    ['by default', undefined, { statement: '2s', lock: '1s', idle: '4s' }, 3000, 2000, '15s'],
    ['as given', { ...SHORT, idleInTransactionMs: 1234 }, { statement: '750ms', lock: '500ms', idle: '1500ms' }, 1000, 750, '1234ms'],
  ] as const)('gives the reseed connection short limits, and every writing transaction of the draw pool an idle limit: %s', async (_name, timeouts, reseedLimits, queryMs, connectMs, idle) => {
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
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('limits'), sealKey, ...(timeouts ? { timeouts } : {}) });
      try {
        expect(reseeds).toHaveLength(1);
        expect((await reseeds[0]!.query(limits)).rows).toEqual([reseedLimits]);
        expect(reseeds[0]!.options).toMatchObject({ query_timeout: queryMs, connectionTimeoutMillis: connectMs, keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
        expect(pool.options).toMatchObject({ keepAlive: true, keepAliveInitialDelayMillis: 30_000 });
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        expect(seen).toEqual([{ statement: '10s', lock: '5s', idle }]);
        expect((await pool.query(limits)).rows[0].idle).toBe('0'); // only inside the service's transactions
      } finally { await s.shutdown(); await pool.end(); }
    });
  });

  it('has the documented default limits, and refuses limits that are not positive integers', async () => {
    expect(DEFAULT_DRAW_TIMEOUTS).toEqual({
      idleInTransactionMs: 15_000, reseedDeadlineMs: 4000, reseedConnectMs: 2000, reseedLockMs: 1000, reseedStatementMs: 2000, reseedQueryMs: 3000, shutdownGraceMs: 2000,
    });
    for (const name of Object.keys(DEFAULT_DRAW_TIMEOUTS)) {
      for (const bad of [0, -1, 1.5, NaN, Infinity]) {
        await expect(createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('bad'), sealKey, timeouts: { [name]: bad } })).rejects.toThrow(`timeouts.${name}`);
      }
    }
  });

  it('a draw client that hangs inside its transaction loses the chain head', async () => {
    await withDb('rng_hungclient', async (t) => {
      const idleInTransactionMs = 1500;
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('hungclient'), sealKey, timeouts: { idleInTransactionMs } });
      const other = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('hungother'), sealKey });
      const engine = (s as unknown as { engine: RngEngine }).engine;
      const reached = deferred();
      const gate = deferred();
      engine.evaluate = async () => { reached.resolve(); await gate.promise; return 0; };
      try {
        const hung = s.draw({ roundId: 'h', drawSeq: 0, spec: wheel }).catch((e: unknown) => e);
        await reached.promise; // it holds the chain head now; without this wait the other draw can be first and find it free
        const from = performance.now();
        expect(await headHeld(t.pool)).toBe(true);
        await waitFor('the server to free the chain head', async () => !(await headHeld(t.pool)));
        expect(performance.now() - from).toBeLessThan(idleInTransactionMs + SLACK_MS);
        await other.draw({ roundId: 'o', drawSeq: 0, spec: wheel });
        gate.resolve();
        expect(await hung).toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } });
        expect(await other.audit()).toMatchObject({ ok: true, entries: 1 });
      } finally { gate.resolve(); await s.shutdown(); await other.shutdown(); }
    });
  });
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
      await expect(s.commit('c')).rejects.toMatchObject(reused);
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
        await openRound(s, 'r', 'cs');
        const drawing = slow.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' });
        await reached.promise; // the draw has seen COMMITTED and has not inserted yet
        let closed = false;
        const closing = s.close('r').then((r) => { closed = true; return r; });
        await waitFor('close to wait for the lock on the round', async () => await lockWaiters(t.pool) === 1);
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
      await openRound(svc, r, 'cs');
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
    await openRound(svc, r, 'cs');
    const first = await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
    await svc.close(r);
    await svc.reveal(r);
    await expect(svc.draw({ roundId: r, drawSeq: 1, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    expect(await svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' })).toEqual(first);
  });
});

describe('setClientSeed racing the first fair draw', () => {
  it('either the draw is refused or it uses the client seed that is stored (50 rounds, two rival client seeds)', async () => {
    let drawnCount = 0;
    for (let i = 0; i < 50; i++) {
      const r = round();
      await svc.commit(r);
      const draw = () => svc.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
      // Storing the client seed is quicker than drawing, so in most rounds it starts up to 4.5 ms later: both orders occur.
      const set = async (clientSeed: string) => { if (i % 10) await sleep((i % 10) / 2); return svc.setClientSeed(r, clientSeed); };
      const ops = [() => set('a'), () => set('b'), draw, draw];
      const order = [...ops.slice(i % 4), ...ops.slice(0, i % 4)];
      const out = await Promise.allSettled<any>(order.map((op) => op()));
      const seeds = out.filter((o) => o.status === 'fulfilled' && 'clientSeed' in o.value);
      const draws = out.filter((o) => o.status === 'fulfilled' && 'drawId' in o.value);
      expect(seeds).toHaveLength(1);
      const { clientSeed } = (seeds[0] as PromiseFulfilledResult<any>).value;
      const refusals = out.filter((o) => o.status === 'rejected').map((o) => (o as PromiseRejectedResult).reason);
      expect(refusals.filter((e) => e.code === ErrorCode.IDEMPOTENCY_CONFLICT)).toHaveLength(1);
      for (const e of refusals) if (e.code !== ErrorCode.IDEMPOTENCY_CONFLICT) expect(e).toMatchObject({ code: ErrorCode.INVALID_STATE, message: 'client seed not set' });
      const rows = (await db.pool.query('select client_seed from draw_log where round_id = $1', [r])).rows;
      expect(rows).toEqual(draws.length ? [{ client_seed: clientSeed }] : []);
      drawnCount += rows.length;

      const { value } = await draw();
      await svc.close(r);
      const revealed = await svc.reveal(r);
      expect(revealed.clientSeed).toBe(clientSeed);
      expect(verifyFairDraw({ ...revealed, serverSeedHex: revealed.serverSeed, roundId: r, drawSeq: 0, spec: wheel, claimed: value })).toBe(true);
    }
    console.info(`setClientSeed race: ${drawnCount} of 50 rounds had their first draw after the client seed, in the others it was refused`);
    expect((await svc.audit()).ok).toBe(true);
  });

  it('a draw that arrives while the client seed is being stored waits for it and uses it', async () => {
    await withDb('rng_seedrace', async (t) => {
      const reached = deferred();
      const gate = deferred();
      const slowPool = interceptedPool(t.url, async (sql, run) => {
        const res = await run();
        if (/update rounds set client_seed/.test(sql)) { reached.resolve(); await gate.promise; }
        return res;
      });
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('seedrace-a'), sealKey });
      const slow = await createDrawService({ pool: slowPool, seedSource: new DeterministicSeedSource('seedrace-b'), sealKey });
      try {
        await s.commit('r');
        const setting = slow.setClientSeed('r', 'cs');
        await reached.promise; // stored, but not committed yet
        const drawing = s.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' });
        await waitFor('the draw to wait for the lock on the round', async () => await lockWaiters(t.pool) === 1);
        gate.resolve();
        expect(await setting).toEqual({ clientSeed: 'cs' });
        await drawing;
        expect((await t.pool.query('select client_seed from draw_log')).rows).toEqual([{ client_seed: 'cs' }]);
        expect((await s.audit()).ok).toBe(true);
      } finally { gate.resolve(); await s.shutdown(); await slow.shutdown(); await slowPool.end(); }
    });
  });
});

describe('rounds are immutable commitments', () => {
  const refused = async (sql: string, args: unknown[] = []) => { await expect(db.pool.query(sql, args), sql).rejects.toMatchObject({ code: '55000' }); };
  const toClosed = "update rounds set state = 'CLOSED', closed_at = now() where round_id = $1";
  const toRevealed = "update rounds set state = 'REVEALED', revealed_seed = repeat('ab', 32), revealed_at = now() where round_id = $1";

  it('refuses to change what was committed, in every state and also during a legitimate transition', async () => {
    const r = round();
    await openRound(svc, r, 'cs');
    const changes = ["commitment = repeat('a', 64)", "client_seed = 'other'", "sealed_seed = '\\x00'", "round_id = 'renamed'", "created_at = created_at + interval '1 second'"];
    for (const next of [toClosed, toRevealed, null]) {
      for (const change of changes) {
        await refused(`update rounds set ${change} where round_id = $1`, [r]);
        if (next) await refused(next.replace(' where', `, ${change} where`), [r]);
      }
      if (next) await db.pool.query(next, [r]);
    }
  });

  it('lets the client seed go from null to a value once, while the round is COMMITTED, and changes nothing else with it', async () => {
    const setSeed = (value: string, also = '') => `update rounds set client_seed = ${value}, client_seed_at = ${value === 'null' ? 'null' : 'now()'}${also} where round_id = $1`;
    const r = round();
    await svc.commit(r);
    for (const also of [", commitment = repeat('a', 64)", ", sealed_seed = '\\x00'", ", created_at = created_at + interval '1 second'", ', closed_at = now()', ", state = 'CLOSED', closed_at = now()"]) await refused(setSeed("'a'", also), [r]);
    await refused(setSeed('null'), [r]);
    await db.pool.query(setSeed("'a'"), [r]);
    for (const value of ["'b'", "'a'", 'null']) await refused(setSeed(value), [r]);
    await db.pool.query(toClosed, [r]);
    for (const value of ["'b'", 'null']) await refused(setSeed(value), [r]);

    const late = round(); // closed, then revealed, without a client seed
    await svc.commit(late);
    for (const next of [toClosed, toRevealed]) {
      await db.pool.query(next, [late]);
      await refused(setSeed("'a'"), [late]);
    }
    expect((await db.pool.query('select client_seed from rounds where round_id = any($1) order by created_at', [[r, late]])).rows).toEqual([{ client_seed: 'a' }, { client_seed: null }]);
  });

  it('allows only COMMITTED -> CLOSED -> REVEALED', async () => {
    const r = round();
    await openRound(svc, r, 'cs');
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
    await openRound(svc, r, 'cs');
    await refused('delete from rounds where round_id = $1', [r]);
    await refused('truncate rounds');
  });

  it('refuses inconsistent timestamps even when inserted directly', async () => {
    const insert = (state: string, closed: string, seed: string, revealed: string) => db.pool.query(
      `insert into rounds (round_id, state, commitment, sealed_seed, created_at, closed_at, revealed_seed, revealed_at)
       values ($1, $2, repeat('a', 64), '\\x00', now(), ${closed}, ${seed}, ${revealed})`, [round(), state]);
    const bad: [string, string, string, string][] = [
      ['COMMITTED', 'now()', 'null', 'null'], ['CLOSED', 'null', 'null', 'null'], ['CLOSED', 'now()', 'null', 'now()'],
      ['REVEALED', 'null', "repeat('a', 64)", 'now()'], ['REVEALED', 'now()', "repeat('a', 64)", 'null'],
    ];
    for (const b of bad) await expect(insert(...b), b.join()).rejects.toMatchObject({ code: '23514' });
  });
});

describe('the seal key', () => {
  const bytes = (f: (i: number) => number, length = 32) => Uint8Array.from({ length }, (_, i) => f(i));

  it.each<[string, unknown, RegExp]>([
    ['missing', undefined, /Uint8Array/], ['null', null, /Uint8Array/], ['a hex string', 'ab'.repeat(16), /Uint8Array/], ['a plain array', Array.from({ length: 32 }, (_, i) => i), /Uint8Array/],
    ['empty', new Uint8Array(0), /32 bytes/], ['too short', bytes((i) => i, 31), /32 bytes/], ['too long', bytes((i) => i, 33), /32 bytes/],
    ['all zero', new Uint8Array(32), /constant/], ['constant', Buffer.alloc(32, 5), /constant/], ['of 7 different bytes', bytes((i) => i % 7), /distinct/],
  ])('%s is refused before anything is recorded', async (_name, bad, message) => {
    const before = await reseedCount(db.pool);
    await expect(create({ pool: db.pool, seedSource: new DeterministicSeedSource('badkey'), sealKey: bad as Uint8Array })).rejects.toThrow(message);
    expect(await reseedCount(db.pool)).toBe(before);
    const { engine } = svc as unknown as { engine: RngEngine };
    expect(() => new DrawService({ pool: db.pool, engine, sealKey: bad as Uint8Array })).toThrow(message);
  });

  it('does not appear in the error', async () => {
    const e = await create({ pool: db.pool, seedSource: new DeterministicSeedSource('badkey'), sealKey: Buffer.from('hunter2'.repeat(4)) }).catch((x: unknown) => x) as Error;
    expect(e.message).not.toMatch(/hunter2|68756e74/);
  });

  it('of 8 different bytes is accepted', async () => {
    const s = await create({ pool: db.pool, seedSource: new DeterministicSeedSource('key8'), sealKey: bytes((i) => i % 8) });
    await s.shutdown();
  });

  it('is copied: the caller may erase or change its own', async () => {
    const mine = testSealKey(77);
    const starting = create({ pool: db.pool, seedSource: new DeterministicSeedSource('copiedkey'), sealKey: mine });
    mine.fill(0); // at once, while the service is still being created
    const s = await starting;
    const r = round();
    try {
      const { commitment } = await openRound(s, r, 'cs');
      const sealed = (await db.pool.query('select sealed_seed from rounds where round_id = $1', [r])).rows[0].sealed_seed;
      expect(sha256Hex(open(testSealKey(77), sealed, r))).toBe(commitment);
      const { engine } = s as unknown as { engine: RngEngine };
      const again = testSealKey(77);
      const direct = new DrawService({ pool: db.pool, engine, sealKey: again });
      again.fill(0);
      await direct.draw({ roundId: r, drawSeq: 0, spec: wheel, mode: 'fair' });
      await direct.close(r);
      expect((await direct.reveal(r)).commitment).toBe(commitment);
    } finally { await s.shutdown(); }
  });
});

describe('a sealed seed that does not match its commitment', () => {
  it('is neither used for draws nor revealed', async () => {
    await withDb('rng_badseal', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('badseal'), sealKey });
      await openRound(s, 'r', 'cs');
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
    ['sealed with another key', async (pool: Pool) => { await pool.query('update rounds set sealed_seed = $1', [seal(testSealKey(6), Buffer.alloc(32, 0xab), 'r')]); }],
  ] as const)('%s: draw and reveal give the same error as a mismatch and leave the round unchanged', async (_name, damage) => {
    await withDb('rng_unopenable', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('unopenable'), sealKey });
      try {
        await openRound(s, 'r', 'cs');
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
          expect(JSON.stringify(e)).not.toContain('cause'); // for the service's own logs only
          expect((e as Error).cause).toBeInstanceOf(Error);
          expect(((e as Error).cause as Error).message).toMatch(/^sealed seed cannot be opened/);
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
        for (const op of [() => s.draw({ roundId: 'r', drawSeq: 1, spec: wheel }), () => s.commit('c'), () => s.draw({ roundId: 'r', drawSeq: 1, spec: wheel })]) {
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
      await openRound(s, 'r', 'cs');
      const holder = await t.pool.connect();
      try {
        await holder.query('begin');
        await holder.query('select * from rounds for update');
        for (const op of [() => s.commit('r'), () => s.setClientSeed('r', 'cs'), () => s.close('r'), () => s.reveal('r'), () => s.draw({ roundId: 'r', drawSeq: 0, spec: wheel, mode: 'fair' })]) {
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
      let dead = 0;
      pool.on('connect', (client) => { client.once('end', () => { dead++; }); });
      const holder = await t.pool.connect();
      try {
        // 1: the connection dies while the generator is running, so the next statement finds it closed.
        engine.evaluate = async (spec) => {
          expect(await killOpenTransactions(t.pool)).toBe(1);
          await waitFor('the pool to lose the connection', () => dead > 0);
          return evaluate(spec);
        };
        await expect(s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).rejects.toMatchObject(busy);
        engine.evaluate = evaluate;
        // 2: it dies while a statement is running (here: waiting for the chain head).
        await holder.query('begin');
        await holder.query('select * from chain_head for update');
        const waiting = s.draw({ roundId: 'r', drawSeq: 0, spec: wheel }).catch((e: unknown) => e);
        await waitFor('the draw to wait for the chain head', async () => await lockWaiters(t.pool) === 1);
        expect((await t.pool.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount).toBe(1);
        expect(await waiting).toMatchObject({ ...busy, detail: { retryable: true, cause: '57P01' } });
        await holder.query('rollback');

        const drawn = await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        expect(await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).toEqual(drawn);
        expect((await s.audit())).toMatchObject({ chainOk: true, entries: 1 });
      } finally { engine.evaluate = evaluate; holder.release(true); await s.shutdown(); await pool.end(); }
    });
  });

  it('reports an unreachable database and an exhausted pool as retryable', async () => {
    await withDb('rng_exhausted', async (t) => {
      const pool = quietPool(t.url);
      const s = await createDrawService({ pool, seedSource: new DeterministicSeedSource('exhausted'), sealKey });
      const held = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
      pool.options.connectionTimeoutMillis = 200; // set now, so that it cannot end the attempts above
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
      await s.commit('old');
      const admin = await t.pool.connect(); // its own session stays writable
      const setReadOnly = async (value: 'on' | 'off') => {
        await admin.query(`do $$ begin execute format('alter database %I set default_transaction_read_only = ${value}', current_database()); end $$`);
        await admin.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()');
        await waitFor('the pool to lose its connections', () => pool.totalCount === 0);
      };
      try {
        await setReadOnly('on');
        const readOnly = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true, cause: '25006' } };
        for (const op of [() => s.draw({ roundId: 'r', drawSeq: 0, spec: wheel }), () => s.commit('r'), () => s.setClientSeed('old', 'cs'), () => s.close('old'), () => s.reveal('old')]) {
          await expect(op()).rejects.toMatchObject(readOnly);
        }
        await setReadOnly('off');
        await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel });
        await s.commit('r');
        expect(await s.audit()).toMatchObject({ ok: true, entries: 1 });
      } finally { admin.release(true); await s.shutdown(); await pool.end(); }
    });
  });

  it('limits the validation issues it reports', async () => {
    const e = await svc.draw({ roundId: 'r', drawSeq: 0, spec: { kind: 'weighted', purpose: 'p', weights: Array(1000).fill(0) } }).catch((x: unknown) => x) as PlatformError;
    expect(e).toMatchObject({ code: ErrorCode.VALIDATION, detail: { truncated: true, issueCount: 1000 } });
    expect(e.detail.issues).toHaveLength(20);
  });

  describe('onFailure', () => {
    /** A generator whose entropy source fails from its second seed on, and a round 'old' whose sealed seed is damaged. */
    const withFailures = (label: string, onFailure: CreateDrawServiceOptions['onFailure'], body: (s: DrawService, pool: Pool) => Promise<void>) => withDb(label, async (t) => {
      const good = new DeterministicSeedSource(label);
      let calls = 0;
      const seedSource: SeedSource = { getSeed: async (n) => { if (++calls > 1) throw new Error('HSM-slot-7 offline'); return good.getSeed(n); } };
      const s = await createDrawService({ pool: t.pool, seedSource, sealKey, reseedEveryOps: 1, ...(onFailure ? { onFailure } : {}) });
      try {
        await openRound(s, 'old', 'cs');
        await t.pool.query("alter table rounds disable trigger user; update rounds set sealed_seed = ''; alter table rounds enable trigger user");
        await body(s, t.pool);
      } finally { await s.shutdown(); }
    });

    it('is told about every RNG_UNAVAILABLE and INTERNAL, with the message of the cause, and about nothing else', async () => {
      const seen: unknown[] = [];
      await withFailures('rng_onfailure', (info) => { seen.push(info); }, async (s, pool) => {
        await expect(s.close('none')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
        await expect(s.commit('bad id')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
        expect(seen).toEqual([]);
        await expect(s.draw({ roundId: 'r', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
        await expect(s.commit('new')).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
        await expect(s.draw({ roundId: 'old', drawSeq: 0, spec: wheel, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.INTERNAL });
        await s.close('old');
        await expect(s.reveal('old')).rejects.toMatchObject({ code: ErrorCode.INTERNAL });
        const generator = { code: 'RNG_UNAVAILABLE', retryable: false, causeMessage: 'seed source failed: HSM-slot-7 offline' };
        const seed = { code: 'INTERNAL', causeMessage: expect.stringMatching(/^sealed seed cannot be opened/) };
        expect(seen).toEqual([{ operation: 'draw', ...generator }, { operation: 'commit', ...generator }, { operation: 'draw', ...seed }, { operation: 'reveal', ...seed }]);

        seen.length = 0;
        await pool.query('alter table rounds rename to gone');
        await expect(s.close('old')).rejects.toMatchObject({ code: '42P01' }); // unknown errors reach the caller as they are
        expect(seen).toEqual([]);
      });
    });

    it('reports a database failure as retryable, and why a pending reseed could not be recorded', async () => {
      await withDb('rng_onfailuredb', async (t) => {
        const seen: any[] = [];
        let down = false;
        const reseedPool = interceptedPool(t.url, async (sql, run) => {
          if (down && /^begin$/i.test(sql)) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
          return run();
        });
        const s = await createDrawService({ pool: t.pool, reseedPool, seedSource: new DeterministicSeedSource('onfailuredb'), sealKey, reseedEveryOps: 1, onFailure: (info) => { seen.push(info); } });
        try {
          await s.commit('a');
          down = true;
          await expect(s.commit('b')).rejects.toMatchObject(busy);
          expect(seen).toEqual([{ operation: 'commit', code: 'RNG_UNAVAILABLE', retryable: true, causeMessage: 'the latest reseed has not been recorded yet: connect ECONNREFUSED' }]);
        } finally { await s.shutdown(); await reseedPool.end(); }
      });
    });

    it.each([
      ['throws', () => { throw new Error('logger down'); }],
      ['rejects', async () => { throw new Error('logger down'); }],
    ])('one that %s changes nothing for the caller', async (_name, onFailure) => {
      const outcome = async (label: string, hook: CreateDrawServiceOptions['onFailure']) => {
        let e!: PlatformError;
        await withFailures(label, hook, async (s) => { e = await s.draw({ roundId: 'r', drawSeq: 0, spec: wheel }).catch((x: unknown) => x) as PlatformError; });
        return { type: e.constructor, code: e.code, message: e.message, detail: e.detail, cause: ((e as Error).cause as Error).message };
      };
      expect(await outcome('rng_badhook', onFailure)).toEqual(await outcome('rng_nohook', undefined));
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
      for (const r of ['open', 'closed', 'revealed']) await openRound(s, r, `seed-${r}`);
      await s.draw({ roundId: 'std', drawSeq: 0, spec: wheel });
      await s.draw({ roundId: 'std', drawSeq: 1, spec: wheel });
      await fair('open', 0); await fair('open', 1);
      await fair('closed', 0);
      await fair('revealed', 0); await fair('revealed', 1);
      await s.close('closed');
      await s.close('revealed'); await s.reveal('revealed');
      expect(await s.audit()).toEqual({
        ok: true, entries: 7, chainOk: true, headMatches: true, brokenAtSeq: null, fairMismatches: [], roundProblems: [], seedProblems: [], reseedChainOk: true, reseedHeadMatches: true, reseedBrokenAtId: null,
        gateChainOk: true, gateHeadMatches: true, gateBrokenAtId: null, gateProblems: [],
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

  /**
   * What a writer who knows the hash recipe can do: replaces the request and value of one row, then recomputes request_hash and the hash chain
   * from that row to the end (and the chain head), so that ONLY the check that the value fits its request can notice.
   */
  async function forgeConsistently(pool: Pool, seq: number, spec: unknown, value: unknown): Promise<void> {
    const row = (await pool.query('select * from draw_log where seq = $1', [seq])).rows[0];
    await pool.query('update draw_log set request = $2::jsonb, value = $3::jsonb, request_hash = $4 where seq = $1', [
      seq, JSON.stringify(spec), JSON.stringify(value), fingerprint({ roundId: row.round_id, drawSeq: row.draw_seq, spec, mode: row.mode }),
    ]);
    let prevHash = (await pool.query('select hash from draw_log where seq < $1 order by seq desc limit 1', [seq])).rows[0]?.hash ?? GENESIS_HASH;
    for (const r of (await pool.query('select * from draw_log where seq >= $1 order by seq', [seq])).rows) {
      const hash = computeHash({
        prevHash, drawId: r.draw_id, roundId: r.round_id, purpose: r.purpose, drawSeq: r.draw_seq, mode: r.mode, requestHash: r.request_hash,
        value: r.value, roundCommitment: r.round_commitment, clientSeed: r.client_seed, reseedEventId: r.reseed_event_id, createdAt: r.created_at,
      });
      await pool.query('update draw_log set prev_hash = $2, hash = $3 where seq = $1', [r.seq, prevHash, hash]);
      prevHash = hash;
    }
    await pool.query('update chain_head set last_hash = $1 where id = 1', [prevHash]);
  }

  it('detects a consistently re-hashed value that does not fit its request, on standard and fair draws', async () => {
    await withLog('rng_fits', async (s, pool) => {
      const specs = {
        int: { kind: 'int', purpose: 'wheel', min: 0, max: 36 },
        shuffle: { kind: 'shuffle', purpose: 'wheel', n: 5 },
        weighted: { kind: 'weighted', purpose: 'wheel', weights: [1, 2, 3] },
        bytes: { kind: 'bytes', purpose: 'wheel', n: 4 },
      };
      const cases: [string, unknown, unknown, unknown][] = [
        ['int out of range', specs.int, 99, 7],
        ['int below range', specs.int, -1, 7],
        ['int not an integer', specs.int, 1.5, 7],
        ['int as text', specs.int, '5', 7],
        ['shuffle with a repeat', specs.shuffle, [0, 1, 2, 3, 3], [4, 3, 2, 1, 0]],
        ['shuffle too short', specs.shuffle, [0, 1, 2, 3], [4, 3, 2, 1, 0]],
        ['shuffle with an out-of-range element', specs.shuffle, [0, 1, 2, 3, 5], [4, 3, 2, 1, 0]],
        ['weighted index out of range', specs.weighted, 3, 1],
        ['weighted index negative', specs.weighted, -1, 1],
        ['bytes too short', specs.bytes, 'abcdef', 'abcdef01'],
        ['bytes too long', specs.bytes, 'abcdef0123', 'abcdef01'],
        ['bytes not hex', specs.bytes, 'abcdefgh', 'abcdef01'],
        ['bytes upper case', specs.bytes, 'ABCDEF01', 'abcdef01'],
        ['bytes as a number', specs.bytes, 12345678, 'abcdef01'],
      ];
      expect((await s.audit()).ok).toBe(true);
      for (const seq of [1, 3, 5]) { // standard, fair of an open round, fair of a closed round
        for (const [name, spec, bad, good] of cases) {
          await forgeConsistently(pool, seq, spec, good);
          expect(await s.audit(), `${name} (control, seq ${seq})`).toMatchObject({ chainOk: true, headMatches: true, brokenAtSeq: null });
          await forgeConsistently(pool, seq, spec, bad);
          expect(await s.audit(), `${name} (seq ${seq})`).toMatchObject({ ok: false, chainOk: false, brokenAtSeq: seq, brokenReason: 'value does not fit its request' });
        }
        await forgeConsistently(pool, seq, wheel, 5);
      }
    });
  });

  it('a replay re-validates the stored value: a forged out-of-range value is INTERNAL, without echoing it, and the audit reports it', async () => {
    await withLog('rng_replay_check', async (s, pool) => {
      const lines: unknown[] = [];
      const causes: unknown[] = [];
      for (const seq of [1, 3]) { // standard, fair
        const row = (await pool.query('select round_id, draw_seq, mode from draw_log where seq = $1', [seq])).rows[0];
        const again = () => s.draw({ roundId: row.round_id, drawSeq: row.draw_seq, spec: wheel, mode: row.mode });
        const before = await again(); // a normal replay returns the stored draw
        expect(before.value).toEqual(expect.any(Number));
        await forgeConsistently(pool, seq, wheel, 123456789);
        const err = await again().then(() => null, (e) => e);
        expect(err).toMatchObject({ code: ErrorCode.INTERNAL, message: 'stored draw failed its integrity check', detail: {} });
        expect(JSON.stringify(err)).not.toContain('123456789');
        lines.push(err); causes.push((err as { cause?: unknown }).cause);
        expect(await s.audit()).toMatchObject({ ok: false, brokenAtSeq: seq, brokenReason: 'value does not fit its request' });
        await forgeConsistently(pool, seq, wheel, before.value);
        expect(await again()).toEqual(before);
      }
      expect(causes.every((c) => c instanceof Error && !String(c.message).includes('123456789'))).toBe(true);
      expect(lines).toHaveLength(2);
    });
  });

  it('the audit reports a fair draw dated more than 5 s before its round got a client seed', async () => {
    await withLog('rng_seedat_audit', async (s, pool) => {
      const stamp = async (id: string) => (await pool.query('select client_seed_at from rounds where round_id = $1', [id])).rows[0].client_seed_at as Date;
      const at = await stamp('open');
      expect(at).toBeInstanceOf(Date);
      // the draws of 'open' are seq 3 and 4: date them 6 s before the seed, then re-hash consistently
      await pool.query("update rounds set client_seed_at = $1 where round_id = 'open'", [new Date(Date.now() + 3_600_000)]);
      expect(await s.audit()).toMatchObject({ ok: false, chainOk: true, fairMismatches: [3, 4].map((seq) => ({ roundId: 'open', seq, problem: 'fair draw is dated before its round got its client seed' })) });
      await pool.query("update rounds set client_seed_at = $1 where round_id = 'open'", [new Date(Date.now() + 3_000)]);
      expect((await s.audit()).ok).toBe(true); // within the 5 s tolerance
      await pool.query("update rounds set client_seed_at = $1 where round_id = 'open'", [at]);
      expect((await s.audit()).ok).toBe(true);
    });
  });

  it('a value that fits its request passes the value check, even when it was forged (documented limit)', async () => {
    await withLog('rng_fits_ok', async (s, pool) => {
      await forgeConsistently(pool, 1, wheel, 36);
      expect(await s.audit()).toMatchObject({ ok: true, chainOk: true, brokenAtSeq: null });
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
    await svc.commit(r);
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
        for (let i = 0; i < 4; i++) await s.commit(`r-${i}`); // reseed ids 1 to 4, and no draw that refers to them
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
        await s.commit('r-4');
        expect(await s.audit()).toMatchObject({ ...cut, reseedBrokenAtId: 5 }); // the new entry links to the deleted one

        await t.pool.query('delete from reseed_head');
        expect(await s.audit()).toMatchObject(cut);
        await expect(s.commit('r-5')).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false } });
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
      await Promise.all(services.flatMap((s, i) => Array.from({ length: 5 }, (_, k) => s.commit(`m-${i}-${k}`))));
      expect(await reseedCount(t.pool)).toBe(4 * 5); // one init each, then one before every operation but the first
      expect((await services[0]!.audit()).ok).toBe(true);
      await Promise.all(services.map((s) => s.shutdown()));
    });
  });

  it('checks every row across page boundaries', async () => {
    await withDb('rng_pages', async (t) => {
      const s = await createDrawService({ pool: t.pool, seedSource: new DeterministicSeedSource('pages'), sealKey, auditPageSize: 5, reseedEveryOps: 1 });
      const add = async (from: number, to: number) => {
        for (let i = from; i <= to; i++) { await openRound(s, `p-${i}`, 'cs'); await s.draw({ roundId: `p-${i}`, drawSeq: 0, spec: wheel, mode: 'fair' }); }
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
      const entries = new Set<number>();
      // The second half of the writes begins after the first report, and the last write after a report with another number of
      // entries, so that audits are certain to run between the writes.
      const writes = Promise.all(Array.from({ length: 30 }, async (_, i) => {
        if (i >= 15) await waitFor('a report', () => entries.size >= (i === 29 ? 2 : 1));
        if (i % 3 === 0) {
          await openRound(s, `l-${i}`, 'cs');
          await s.draw({ roundId: `l-${i}`, drawSeq: 0, spec: wheel, mode: 'fair' });
          await s.close(`l-${i}`);
          await s.reveal(`l-${i}`);
        } else await s.draw({ roundId: 'live', drawSeq: i, spec: wheel });
      }));
      let writing = true;
      const auditor = async () => {
        while (writing) {
          const r = await s.audit();
          expect(r).toMatchObject({ ok: true, fairMismatches: [], roundProblems: [] });
          entries.add(r.entries);
        }
      };
      await Promise.all([writes.finally(() => { writing = false; }), auditor(), auditor(), auditor(), auditor()]);
      expect(entries.size).toBeGreaterThan(1);
      expect(await s.audit()).toMatchObject({ ok: true, entries: 30 });
      await s.shutdown();
    });
  });
});

describe('idempotency under concurrency', () => {
  const rowsOf = async (r: string) => (await db.pool.query('select value from draw_log where round_id = $1', [r])).rows;

  it.each(['standard', 'fair'] as const)('20 concurrent identical %s draws give one row and one value', async (mode) => {
    const r = round();
    if (mode === 'fair') await openRound(svc, r, 'cs');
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
    await openRound(svc, r, 'cs');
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
