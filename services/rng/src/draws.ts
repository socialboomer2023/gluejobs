import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { withClient, withTx, type Pool } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { DrawRequestSchema, ErrorCode, PlatformError, RNG_ID_RE, type DrawRequest, type DrawResult, type DrawSpec, type DrawValue } from '@gp/contracts';
import { EngineFailureError, RngEngine, type ReseedEvent } from './engine';
import { CLIENT_SEED_RE, evaluateSpec, fairByteSource, open, seal, sha256Hex } from './fair';
import type { SeedSource } from './seed';

/*
 * Lock order: `chain_head` first, then `rounds`. `draw` takes both (the round FOR SHARE); `commit`, `close` and `reveal` take
 * only the `rounds` row. Nothing may lock `rounds` and then `chain_head`: that would deadlock against `draw`.
 *
 * The FOR SHARE lock is what orders fair draws against `close` (FOR UPDATE): a draw that saw COMMITTED commits before `close`
 * can proceed, and a draw that comes later sees CLOSED. So no fair draw is ever logged after its round was closed.
 */

export const GENESIS_HASH = '0'.repeat(64);

export interface HashInput {
  prevHash: string;
  drawId: string;
  roundId: string;
  purpose: string;
  drawSeq: number;
  mode: 'standard' | 'fair';
  requestHash: string;
  value: DrawValue;
  createdAt: Date;
}

/** SHA-256 over a JSON array of the entry's fields and the previous hash (injective: no delimiter ambiguity). */
export function computeHash(i: HashInput): string {
  return sha256Hex(JSON.stringify([i.prevHash, i.drawId, i.roundId, i.purpose, i.drawSeq, i.mode, i.requestHash, i.value, i.createdAt.toISOString()]));
}

export interface DrawServiceOptions {
  pool: Pool;
  engine: RngEngine;
  /** 32-byte key that seals server seeds at rest; provided by the environment or a KMS. */
  sealKey: Uint8Array;
  now?: () => Date;
  /** Pools that belong to this service; `shutdown()` ends them. */
  ownedPools?: Pool[];
}

export interface AuditReport {
  entries: number;
  chainOk: boolean;
  headMatches: boolean;
  brokenAtSeq: number | null;
  /** Fair rounds whose revealed seed does not match its commitment, or whose logged draws do not re-derive. */
  fairMismatches: { roundId: string; seq: number | null; problem: string }[];
}

const AUDIT_PAGE = 500;

const rowToResult = (r: any): DrawResult => ({
  drawId: r.draw_id, roundId: r.round_id, drawSeq: r.draw_seq, purpose: r.purpose, mode: r.mode, value: r.value, seq: Number(r.seq),
});

const validation = (message: string, detail: Record<string, unknown> = {}): PlatformError => new PlatformError(ErrorCode.VALIDATION, message, detail);

/** Postgres and socket errors that mean "the database is busy or unreachable": nothing was logged, or a retry replays it. */
const RETRYABLE_CODES = new Set([
  '55P03', '57014', '40P01', '40001', '53300', // lock timeout, statement timeout, deadlock, serialization failure, too many connections
  '57P01', '57P02', '57P03', '08000', '08001', '08003', '08004', '08006', // server shutdown or restart, connection failures
  'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE',
]);

/** pg reports pool exhaustion and connections that died between two statements as plain errors without a code. */
const RETRYABLE_MESSAGES: [RegExp, string][] = [
  [/timeout exceeded when trying to connect|^timeout expired$|terminated due to connection timeout/, 'CONNECT_TIMEOUT'],
  [/^Connection terminated|^Client (has encountered a connection error|was closed) and is not queryable/, 'CONNECTION_LOST'],
];

function retryableCause(e: unknown): string | undefined {
  if (!(e instanceof Error)) return undefined;
  const code = (e as { code?: unknown }).code;
  if (typeof code === 'string') return RETRYABLE_CODES.has(code) ? code : undefined;
  return RETRYABLE_MESSAGES.find(([re]) => re.test(e.message))?.[1];
}

/**
 * The one place where failures of this service get their public type. A failed generator needs an operator (not retryable);
 * a busy or unreachable database is retryable, and always with the same key: a draw whose commit was in doubt is replayed.
 * Anything unknown is returned as it is, so a bug stays a 500. Only codes go into `detail`, which callers can see; the
 * original error is kept as `cause` for the service's own logs.
 */
export function toPlatformError(e: unknown): unknown {
  if (e instanceof PlatformError) return e;
  if (e instanceof ZodError) return validation('invalid draw request', { issues: e.issues });
  const unavailable = (message: string, detail: Record<string, unknown>): PlatformError => {
    const err = new PlatformError(ErrorCode.RNG_UNAVAILABLE, message, detail);
    Object.defineProperty(err, 'cause', { value: e, enumerable: false, configurable: true, writable: true });
    return err;
  };
  if (e instanceof EngineFailureError) return unavailable('random number generator unavailable', { retryable: false, cause: e.kind });
  const cause = retryableCause(e);
  if (cause !== undefined) return unavailable('random number generator busy or unavailable', { retryable: true, cause });
  return e;
}

const typed = async <T>(op: () => Promise<T>): Promise<T> => {
  try {
    return await op();
  } catch (e) {
    throw toPlatformError(e);
  }
};

const seedMismatch = (roundId: string): PlatformError => new PlatformError(ErrorCode.INTERNAL, 'round seed failed its integrity check', { roundId });

/**
 * Draw service: all outcome randomness goes through here. Every draw is appended to a hash-chained, append-only log.
 * Standard draws come from the DRBG; fair draws are derived from a committed server seed so players can verify them.
 * The service never receives bet, player or money data: only round ids, purposes and ranges.
 */
export class DrawService {
  private readonly pool: Pool;
  private readonly engine: RngEngine;
  private readonly sealKey: Uint8Array;
  private readonly now: () => Date;
  private ownedPools: Pool[];

  constructor(opts: DrawServiceOptions) {
    if (opts.sealKey.length !== 32) throw new Error('sealKey must be 32 bytes');
    this.pool = opts.pool;
    this.engine = opts.engine;
    this.sealKey = opts.sealKey;
    this.now = opts.now ?? (() => new Date());
    this.ownedPools = opts.ownedPools ?? [];
  }

  /** Ends the pools this service created (never the ones it was given). Call it once no operation is running. Idempotent. */
  async shutdown(): Promise<void> {
    const pools = this.ownedPools;
    this.ownedPools = [];
    await Promise.all(pools.map((p) => p.end()));
  }

  // ---- draws ----

  /** Idempotent per (roundId, purpose, drawSeq): a retry returns the stored value and never draws again. */
  draw(raw: DrawRequest): Promise<DrawResult> {
    return typed(() => this.drawTx(raw));
  }

  private async drawTx(raw: DrawRequest): Promise<DrawResult> {
    const req: DrawRequest = DrawRequestSchema.parse(raw);
    const mode = req.mode ?? 'standard';
    const requestHash = fingerprint({ roundId: req.roundId, drawSeq: req.drawSeq, spec: req.spec, mode });

    return withTx(this.pool, async (c) => {
      const head = (await c.query('select last_hash from chain_head where id = 1 for update')).rows[0];
      const existing = await c.query('select * from draw_log where round_id = $1 and purpose = $2 and draw_seq = $3', [req.roundId, req.spec.purpose, req.drawSeq]);
      if (existing.rowCount) {
        if (existing.rows[0].request_hash !== requestHash) {
          throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'draw key reused with a different request', { roundId: req.roundId, purpose: req.spec.purpose, drawSeq: req.drawSeq });
        }
        return rowToResult(existing.rows[0]);
      }

      let value: DrawValue;
      try {
        if (mode === 'fair') {
          const round = (await c.query('select * from rounds where round_id = $1 for share', [req.roundId])).rows[0];
          if (!round) throw new PlatformError(ErrorCode.NOT_FOUND, 'round has no commitment', { roundId: req.roundId });
          if (round.state !== 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round is closed to new fair draws', { roundId: req.roundId, state: round.state });
          const seed = this.openSeed(round);
          value = evaluateSpec(req.spec, fairByteSource(seed, round.client_seed, req.roundId, req.spec.purpose, req.drawSeq));
        } else {
          value = await this.engine.evaluate(req.spec);
        }
      } catch (e) {
        if (e instanceof RangeError) throw validation(e.message);
        throw e;
      }

      const drawId = randomUUID();
      const createdAt = this.now();
      const hash = computeHash({ prevHash: head.last_hash, drawId, roundId: req.roundId, purpose: req.spec.purpose, drawSeq: req.drawSeq, mode, requestHash, value, createdAt });
      const ins = await c.query(
        `insert into draw_log (draw_id, round_id, purpose, draw_seq, mode, request_hash, request, value, prev_hash, hash, created_at)
         values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11) returning seq`,
        [drawId, req.roundId, req.spec.purpose, req.drawSeq, mode, requestHash, JSON.stringify(req.spec), JSON.stringify(value), head.last_hash, hash, createdAt],
      );
      const seq = Number(ins.rows[0].seq);
      await c.query('update chain_head set last_hash = $1, last_seq = $2 where id = 1', [hash, seq]);
      return { drawId, roundId: req.roundId, drawSeq: req.drawSeq, purpose: req.spec.purpose, mode, value, seq };
    });
  }

  // ---- provably fair rounds ----

  /** Unseals a round's server seed and checks it against the published commitment, so a wrong seed is never used or shown. */
  private openSeed(round: { round_id: string; sealed_seed: Buffer; commitment: string }): Buffer {
    const seed = open(this.sealKey, round.sealed_seed, round.round_id);
    if (sha256Hex(seed) !== round.commitment) throw seedMismatch(round.round_id);
    return seed;
  }

  /** Creates the round's server seed and returns only its SHA-256 commitment. Idempotent for the same client seed. */
  commit(roundId: string, clientSeed: string): Promise<{ commitment: string }> {
    return typed(() => this.commitTx(roundId, clientSeed));
  }

  private async commitTx(roundId: string, clientSeed: string): Promise<{ commitment: string }> {
    if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
    if (!CLIENT_SEED_RE.test(clientSeed)) throw validation('invalid client seed');
    for (let attempt = 0; ; attempt++) {
      try {
        return await withTx(this.pool, async (c) => {
          const existing = await c.query('select client_seed, commitment from rounds where round_id = $1 for update', [roundId]);
          if (existing.rowCount) {
            if (existing.rows[0].client_seed !== clientSeed) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'round already committed with a different client seed', { roundId });
            return { commitment: existing.rows[0].commitment };
          }
          const serverSeed = await this.engine.bytes(32);
          const commitment = sha256Hex(serverSeed);
          await c.query(
            "insert into rounds (round_id, state, commitment, client_seed, sealed_seed, created_at) values ($1, 'COMMITTED', $2, $3, $4, $5)",
            [roundId, commitment, clientSeed, seal(this.sealKey, serverSeed, roundId), this.now()],
          );
          return { commitment };
        });
      } catch (e: any) {
        // Two first-time commits of one round race on the primary key; the retry sees the winner and replays it.
        if (e?.code === '23505' && attempt === 0) continue;
        throw e;
      }
    }
  }

  /** Stops new fair draws for the round; required before the seed can be revealed. Idempotent. */
  close(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    return typed(() => this.closeTx(roundId));
  }

  private async closeTx(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    return withTx(this.pool, async (c) => {
      const r = (await c.query('select state from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state === 'COMMITTED') await c.query("update rounds set state = 'CLOSED', closed_at = $2 where round_id = $1", [roundId, this.now()]);
      return { state: r.state === 'REVEALED' ? 'REVEALED' : 'CLOSED' };
    });
  }

  /** Publishes the server seed of a closed round so every fair draw can be re-derived. Idempotent. */
  reveal(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string }> {
    return typed(() => this.revealTx(roundId));
  }

  private async revealTx(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string }> {
    return withTx(this.pool, async (c) => {
      const r = (await c.query('select * from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state === 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round must be closed before its seed is revealed', { roundId, state: r.state });
      if (r.state === 'REVEALED' && sha256Hex(Buffer.from(r.revealed_seed, 'hex')) !== r.commitment) throw seedMismatch(roundId);
      if (r.state === 'REVEALED') return { serverSeed: r.revealed_seed, commitment: r.commitment, clientSeed: r.client_seed };
      const serverSeed = this.openSeed(r).toString('hex');
      await c.query("update rounds set state = 'REVEALED', revealed_seed = $2, revealed_at = $3 where round_id = $1", [roundId, serverSeed, this.now()]);
      return { serverSeed, commitment: r.commitment, clientSeed: r.client_seed };
    });
  }

  // ---- audit ----

  /** Re-verifies the whole chain against its head, and every revealed fair round, in one REPEATABLE READ snapshot. */
  audit(): Promise<AuditReport> {
    return typed(() => this.auditTx());
  }

  private async auditTx(): Promise<AuditReport> {
    return withClient(this.pool, async (c, discard) => {
      try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await c.query('set local statement_timeout = 0');
        const revealed = new Map<string, { seed: Buffer; clientSeed: string }>();
        const fairMismatches: AuditReport['fairMismatches'] = [];
        for (const r of (await c.query("select round_id, commitment, client_seed, revealed_seed from rounds where state = 'REVEALED'")).rows) {
          const seed = Buffer.from(r.revealed_seed, 'hex');
          if (sha256Hex(seed) !== r.commitment) fairMismatches.push({ roundId: r.round_id, seq: null, problem: 'revealed seed does not match its commitment' });
          else revealed.set(r.round_id, { seed, clientSeed: r.client_seed });
        }

        let prev = GENESIS_HASH;
        let lastSeq = 0;
        let count = 0;
        let brokenAtSeq: number | null = null;
        for (;;) {
          const page = await c.query('select * from draw_log where seq > $1 order by seq limit $2', [lastSeq, AUDIT_PAGE]);
          if (!page.rowCount) break;
          for (const row of page.rows) {
            const expected = computeHash({
              prevHash: prev, drawId: row.draw_id, roundId: row.round_id, purpose: row.purpose, drawSeq: row.draw_seq, mode: row.mode,
              requestHash: row.request_hash, value: row.value, createdAt: row.created_at,
            });
            if (row.prev_hash !== prev || row.hash !== expected) { brokenAtSeq = Number(row.seq); break; }
            if (row.mode === 'fair' && revealed.has(row.round_id)) {
              const rr = revealed.get(row.round_id)!;
              const spec = row.request as DrawSpec;
              const again = evaluateSpec(spec, fairByteSource(rr.seed, rr.clientSeed, row.round_id, row.purpose, row.draw_seq));
              if (JSON.stringify(again) !== JSON.stringify(row.value)) fairMismatches.push({ roundId: row.round_id, seq: Number(row.seq), problem: 'logged value does not re-derive from the revealed seed' });
            }
            prev = row.hash;
            lastSeq = Number(row.seq);
            count++;
          }
          if (brokenAtSeq !== null || page.rowCount < AUDIT_PAGE) break;
        }
        const head = (await c.query('select last_hash, last_seq from chain_head where id = 1')).rows[0];
        const headMatches = brokenAtSeq === null && head !== undefined && Number(head.last_seq) === lastSeq && head.last_hash === prev;
        await c.query('COMMIT');
        return { entries: count, chainOk: brokenAtSeq === null && headMatches, headMatches, brokenAtSeq, fairMismatches };
      } catch (e) {
        await c.query('ROLLBACK').catch(discard);
        throw e;
      }
    });
  }
}

// ---- reseed log ----

const RESEED_RETRY_DELAYS_MS = [50, 100, 200];

/**
 * A small pool with the same settings as `pool`, used only to store reseed commitments. A reseed happens inside a draw, which
 * holds a connection of `pool` and the chain head lock; under load every other connection of `pool` belongs to a draw waiting
 * for that lock, so storing the commitment through `pool` would deadlock until the connection timeout and fail the generator.
 */
function createReseedPool(pool: Pool): Pool {
  const PoolClass = pool.constructor as new (options: Pool['options']) => Pool;
  // pg makes `password` non-enumerable, so the spread does not carry it.
  const sibling = new PoolClass({ ...pool.options, password: pool.options.password, max: 2, min: 0 });
  // An idle connection killed by the server must not crash the process: hand it to whoever handles it for the main pool.
  sibling.on('error', (err, client) => {
    if (pool.listenerCount('error') > 0) pool.emit('error', err, client);
    else console.error('rng reseed pool idle client error:', err.message);
  });
  return sibling;
}

/**
 * Appends one reseed event. Safe to repeat with the same arguments: when an earlier attempt was stored although its answer was
 * lost, the row is recognised and kept. The same commitment from any other event means a seed is being reused (for example a
 * cloned machine or a broken entropy source), which must stop the generator.
 */
async function insertReseed(pool: Pool, event: ReseedEvent, createdAt: Date): Promise<void> {
  await withTx(pool, async (c) => {
    const ins = await c.query('insert into reseed_log (reason, commitment, created_at) values ($1, $2, $3) on conflict (commitment) do nothing', [event.reason, event.commitment, createdAt]);
    if (ins.rowCount) return;
    const stored = (await c.query('select reason, created_at from reseed_log where commitment = $1', [event.commitment])).rows[0];
    if (stored?.reason !== event.reason || stored.created_at.getTime() !== createdAt.getTime()) throw new Error('seed rejected: already used by an earlier (re)seed');
  });
}

async function recordReseed(pool: Pool, event: ReseedEvent, createdAt: Date): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await insertReseed(pool, event, createdAt);
    } catch (e) {
      const delay = RESEED_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw e;
      await new Promise((ok) => { setTimeout(ok, delay); });
    }
  }
}

export interface CreateDrawServiceOptions {
  pool: Pool;
  /** Stores reseed commitments. Must not be `pool` (see createReseedPool). Default: a pool of 2 with the settings of `pool`. */
  reseedPool?: Pool;
  seedSource: SeedSource;
  sealKey: Uint8Array;
  reseedEveryOps?: number;
  now?: () => Date;
}

/** Builds the engine (recording every reseed commitment in reseed_log) and the service around it. Call `shutdown()` when done. */
export async function createDrawService(opts: CreateDrawServiceOptions): Promise<DrawService> {
  if (opts.reseedPool === opts.pool) throw new Error('reseedPool must not be the draw pool: reseeds would deadlock behind waiting draws');
  const now = opts.now ?? (() => new Date());
  const reseedPool = opts.reseedPool ?? createReseedPool(opts.pool);
  const ownedPools = opts.reseedPool ? [] : [reseedPool];
  try {
    const engine = await RngEngine.create({
      seedSource: opts.seedSource,
      ...(opts.reseedEveryOps !== undefined ? { reseedEveryOps: opts.reseedEveryOps } : {}),
      onReseed: (e) => recordReseed(reseedPool, e, now()),
    });
    return new DrawService({ pool: opts.pool, engine, sealKey: opts.sealKey, now, ownedPools });
  } catch (e) {
    await Promise.all(ownedPools.map((p) => p.end()));
    throw e;
  }
}
