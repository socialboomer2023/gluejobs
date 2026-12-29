import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, createTestDatabase, type Pool, type TestDatabase } from '@gp/db';
import { ErrorCode, PlatformError, type DrawSpec } from '@gp/contracts';
import { createDrawService, type DrawService } from './draws';
import type { RngEngine } from './engine';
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
function interceptedPool(url: string, around: (sql: string, run: () => Promise<any>) => Promise<any>): Pool {
  const pool = quietPool(url);
  pool.on('connect', (client) => {
    const run = client.query.bind(client) as AnyFn;
    (client as { query: AnyFn }).query = (...args) => around(String(args[0]?.text ?? args[0]), () => run(...args));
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
