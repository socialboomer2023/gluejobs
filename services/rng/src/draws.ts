import { randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import { withClient, withTx, type Pool, type PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { DrawRequestSchema, DrawSpecSchema, ErrorCode, PlatformError, RNG_ID_RE, validateDrawValue, validationDetail, type DrawRequest, type DrawResult, type DrawValue, type LoggedDraw, type RoundRelease } from '@gp/contracts';
import { EngineFailureError, EngineUnavailableError, RngEngine, SeedReusedError, type ReseedEvent } from './engine';
import { CLIENT_SEED_RE, evaluateSpec, fairByteSource, open, seal, sha256Hex } from './fair';
import { isRetryableInfrastructureError, retryableCause } from './infrastructure';
import type { SeedSource } from './seed';

/*
 * Lock order: `chain_head` first, then `rounds`. `draw` takes both (the round FOR SHARE); `commit`, `setClientSeed`, `close` and
 * `reveal` take only the `rounds` row. Nothing may lock `rounds` and then `chain_head`: that would deadlock against `draw`.
 * `hold` and `release` take `chain_head` only; it protects `gate_head` too.
 *
 * The FOR SHARE lock is what orders fair draws against `close` (FOR UPDATE): a draw that saw COMMITTED commits before `close`
 * can proceed, and a draw that comes later sees CLOSED. So no fair draw is ever logged after its round was closed. In the same way
 * it orders them against `setClientSeed` (FOR UPDATE): a draw sees either no client seed, and is refused, or the final one.
 *
 * Order of a fair round: `commit` fixes the server seed and publishes its hash, only then the client seed is supplied, and only
 * then fair draws are made. The server cannot choose its seed to suit the client seed, nor the player theirs to suit the draws.
 *
 * `draw_log.seq` and `reseed_log.id` have gaps: a transaction that rolls back keeps the sequence numbers it took. A gap is not
 * a missing entry. Completeness is proven by the hash chain (`audit`), never by counting sequence numbers.
 *
 * TRUST BOUNDARY. The hashes have no secret key, so the log proves nothing against someone who can write to the database. The audit
 * does NOT detect any of these:
 *  1. A forged standard draw. INSERT on draw_log and UPDATE on chain_head, the service role's own rights, are enough to append a
 *     correctly hashed entry with a chosen value for a draw that has not been made yet. `draw` then replays that value.
 *  2. A whole chain rewritten together with its head (needs an owner, to disable the triggers).
 *  3. A close or reveal with a false time: no hash covers `state`, `closed_at` and `revealed_at`.
 *  4. A round without fair draws that was deleted or replaced (needs an owner), or a fabricated one (needs only INSERT).
 *  5. Reseed entries for seeds that were never used.
 * It does detect edited, deleted, reordered and cut-off entries, a commitment or client seed changed after a fair draw, and, once
 * the seed is revealed, a forged FAIR value. Until a keyed MAC per entry and external publication of the heads exist (next plan),
 * the control is access: nobody but the service may use its role. See docs/runbooks/rng-operations.md.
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
  /** Fair draws: the round's published commitment and client seed. Standard draws: null. */
  roundCommitment: string | null;
  clientSeed: string | null;
  /** Standard draws: `event_id` of the reseed the value was drawn under. Fair draws: null. */
  reseedEventId: string | null;
  createdAt: Date;
}

/**
 * SHA-256 over a JSON array of the entry's fields and the previous hash (injective: no delimiter ambiguity). The order is
 * documented in docs/fairness/provably-fair-v1.md, section 7; changing it invalidates every existing chain.
 */
export function computeHash(i: HashInput): string {
  return sha256Hex(JSON.stringify([i.prevHash, i.drawId, i.roundId, i.purpose, i.drawSeq, i.mode, i.requestHash, i.value, i.roundCommitment, i.clientSeed, i.reseedEventId, i.createdAt.toISOString()]));
}

export interface ReseedHashInput {
  prevHash: string;
  eventId: string;
  reason: ReseedEvent['reason'];
  commitment: string;
  createdAt: Date;
}

/** The same construction for `reseed_log`. */
export function computeReseedHash(i: ReseedHashInput): string {
  return sha256Hex(JSON.stringify([i.prevHash, i.eventId, i.reason, i.commitment, i.createdAt.toISOString()]));
}

export interface GateHashInput {
  prevHash: string;
  roundId: string;
  action: 'hold' | 'release';
  afterSeq: number;
  createdAt: Date;
}

/** The same construction for `round_gates`. */
export function computeGateHash(i: GateHashInput): string {
  return sha256Hex(JSON.stringify([i.prevHash, i.roundId, i.action, i.afterSeq, i.createdAt.toISOString()]));
}

const drawRequestHash = (roundId: string, drawSeq: number, spec: unknown, mode: string): string => fingerprint({ roundId, drawSeq, spec, mode });

/** What `onFailure` is told: only text and codes, never the error objects, which could carry more than they should. */
export interface FailureInfo {
  /** The method of DrawService that failed. */
  operation: string;
  code: string;
  retryable?: boolean;
  /** Message of the original error. It may name hosts or devices: for the operator's logs, not for callers. */
  causeMessage?: string;
}
export type OnFailure = (info: FailureInfo) => void;

export interface DrawServiceOptions {
  pool: Pool;
  engine: RngEngine;
  /**
   * Key that seals server seeds at rest, from the environment or a KMS: 32 random bytes. Constant keys and keys with fewer than 8
   * different byte values are refused. The service keeps its own copy.
   */
  sealKey: Uint8Array;
  now?: () => Date;
  /** Pools that belong to this service; `shutdown()` ends them. */
  ownedPools?: { end(): Promise<void> }[];
  /** Rows the audit reads at a time. Default AUDIT_PAGE_SIZE. */
  auditPageSize?: number;
  /**
   * Called for every RNG_UNAVAILABLE and INTERNAL error that an operation ends with, so that callers without the HTTP API (which logs
   * them itself) can log the cause. Whatever it does, the operation ends with the same error. Errors of unknown origin are not
   * reported: they reach the caller unchanged.
   */
  onFailure?: OnFailure;
  /** For tests and tuning. Default DEFAULT_DRAW_TIMEOUTS. Only `idleInTransactionMs` matters here. */
  timeouts?: Partial<DrawTimeouts>;
}

export interface AuditReport {
  /** Everything below is in order. */
  ok: boolean;
  /** Draw log entries verified (up to the first broken one). */
  entries: number;
  /** The draw log is intact: every entry and its request match their hashes, every link holds, and the head matches the end. */
  chainOk: boolean;
  headMatches: boolean;
  /** First bad entry. The entries after it are not checked: nothing can be concluded from them. */
  brokenAtSeq: number | null;
  brokenReason?: string;
  /** Revealed seeds that do not match their commitment, and fair draws that disagree with their round or do not re-derive. */
  fairMismatches: { roundId: string; seq: number | null; problem: string }[];
  /** Rounds not revealed yet whose sealed seed could not be revealed honestly, and round records that make no sense. */
  roundProblems: { roundId: string; problem: string }[];
  /** Standard draws whose seed was never recorded, or only applied after the draw. The generator refuses to make such draws. */
  seedProblems: { seq: number; problem: string }[];
  /** The reseed log is intact: every entry matches its hash, every link holds, and the head matches the end. */
  reseedChainOk: boolean;
  reseedHeadMatches: boolean;
  reseedBrokenAtId: number | null;
  /** The record of holds and releases is intact, like the reseed log. */
  gateChainOk: boolean;
  gateHeadMatches: boolean;
  gateBrokenAtId: number | null;
  /** Draws of rounds that were on hold: made before the release, or without one. */
  gateProblems: { roundId: string; seq: number; problem: string }[];
}

export const AUDIT_PAGE_SIZE = 500;

/** How much later than a draw its reseed may be dated: both times come from one machine, whose clock can be set back in between. */
export const RESEED_ORDER_TOLERANCE_MS = 5000;

/** Time limits of the service, in ms. Production uses DEFAULT_DRAW_TIMEOUTS; other values are for tests and tuning. */
export interface DrawTimeouts {
  /**
   * The database ends a transaction of this service that has been idle for this long: a client that hangs must not keep the
   * chain head for ever. The longest legitimate pause is a draw waiting for the generator, which is bounded by
   * `reseedDeadlineMs` (at worst for one reseed ahead of it and then its own), so this must be more than twice that.
   */
  idleInTransactionMs: number;
  /** Ends the recording of a reseed, whatever it is doing. The comment at "Time limits" explains this and the next four. */
  reseedDeadlineMs: number;
  /** The next four apply to the reseed pool that the service creates; a pool passed in keeps its own. */
  reseedConnectMs: number;
  reseedLockMs: number;
  reseedStatementMs: number;
  reseedQueryMs: number;
  /** How long `shutdown()` waits for connections to close properly before it destroys them. */
  shutdownGraceMs: number;
}

export const DEFAULT_DRAW_TIMEOUTS: Readonly<DrawTimeouts> = Object.freeze({
  idleInTransactionMs: 15_000,
  reseedDeadlineMs: 4000,
  reseedConnectMs: 2000,
  reseedLockMs: 1000,
  reseedStatementMs: 2000,
  reseedQueryMs: 3000,
  shutdownGraceMs: 2000,
});

/** The defaults with `over` applied. 0 is refused, because to Postgres and pg it means "no limit". */
function drawTimeouts(over: Partial<DrawTimeouts> = {}): DrawTimeouts {
  const timeouts = { ...DEFAULT_DRAW_TIMEOUTS };
  for (const name of Object.keys(DEFAULT_DRAW_TIMEOUTS) as (keyof DrawTimeouts)[]) {
    const ms = over[name] ?? DEFAULT_DRAW_TIMEOUTS[name];
    if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2_147_483_647) throw new Error(`timeouts.${name} must be a positive integer number of milliseconds`);
    timeouts[name] = ms;
  }
  return timeouts;
}

const rowToResult = (r: any): DrawResult => ({
  drawId: r.draw_id, roundId: r.round_id, drawSeq: r.draw_seq, purpose: r.purpose, mode: r.mode, value: r.value, seq: Number(r.seq),
});

/** A stored draw is returned only if its value still fits its stored request: the replay path does not trust the row. */
const checkedResult = (row: any): DrawResult => {
  let ok = false;
  let cause: unknown;
  try {
    const spec = DrawSpecSchema.parse(row.request);
    ok = validateDrawValue(spec, row.value);
    if (!ok) cause = new Error(`stored value of draw ${row.draw_id} does not fit its request`);
  } catch (e) {
    cause = e;
  }
  if (!ok) throw withCause(new PlatformError(ErrorCode.INTERNAL, 'stored draw failed its integrity check', {}), cause);
  return rowToResult(row);
};

const validation = (message: string, detail: Record<string, unknown> = {}): PlatformError => new PlatformError(ErrorCode.VALIDATION, message, detail);

/** Attaches the original error where the service's logs find it and JSON does not. */
const withCause = (err: PlatformError, cause: unknown): PlatformError => Object.defineProperty(err, 'cause', { value: cause, enumerable: false, configurable: true, writable: true });

/**
 * The one place where failures of this service get their public type. A failed generator needs an operator (not retryable);
 * a reseed that waits to be recorded, or a busy or unreachable database, is retryable, and always with the same key: a draw whose commit was in doubt is replayed.
 * Anything unknown is returned as it is, so a bug stays a 500. Only codes go into `detail`, which callers can see; the
 * original error is kept as `cause`, whose message goes to the service's own logs (http-kit, `onFailure`).
 */
export function toPlatformError(e: unknown): unknown {
  if (e instanceof PlatformError) return e;
  if (e instanceof ZodError) return validation('invalid draw request', validationDetail(e));
  const unavailable = (message: string, detail: Record<string, unknown>): PlatformError => withCause(new PlatformError(ErrorCode.RNG_UNAVAILABLE, message, detail), e);
  if (e instanceof EngineFailureError) return unavailable('random number generator unavailable', { retryable: false, cause: e.kind });
  if (e instanceof EngineUnavailableError) return unavailable('random number generator busy or unavailable', { retryable: true, cause: 'reseed_pending' });
  const cause = retryableCause(e);
  if (cause !== undefined) return unavailable('random number generator busy or unavailable', { retryable: true, cause });
  return e;
}

/** The caller learns only which round is damaged. `why` is for the logs and must not contain any part of a seed. */
const seedMismatch = (roundId: string, why: string): PlatformError => withCause(new PlatformError(ErrorCode.INTERNAL, 'round seed failed its integrity check', { roundId }), new Error(why));

/** Most draws that `listDraws` gives. A game draws far fewer in one round. */
export const MAX_LISTED_DRAWS = 1000;

const SEAL_KEY_BYTES = 32;
/** Fewest different byte values in a seal key. A random key has fewer with a probability below 10^-30. */
const MIN_DISTINCT_KEY_BYTES = 8;

/**
 * Checks the seal key and returns a copy, so that the caller may erase its own. Like the seed checks of the engine this only
 * catches gross mistakes (a zeroed buffer, a placeholder, text instead of bytes); it cannot tell whether a key is secret or random.
 */
function checkedSealKey(key: unknown): Uint8Array {
  if (!(key instanceof Uint8Array)) throw new Error(`sealKey must be a Uint8Array of ${SEAL_KEY_BYTES} bytes`);
  if (key.length !== SEAL_KEY_BYTES) throw new Error(`sealKey must be exactly ${SEAL_KEY_BYTES} bytes, got ${key.length}`);
  const distinct = new Set(key).size;
  if (distinct === 1) throw new Error('sealKey rejected: constant key (all bytes equal)');
  if (distinct < MIN_DISTINCT_KEY_BYTES) throw new Error(`sealKey rejected: only ${distinct} distinct byte values, need at least ${MIN_DISTINCT_KEY_BYTES}`);
  return Uint8Array.from(key);
}

/** Decodes a stored revealed seed; null unless it is exactly 32 bytes in lowercase hex. (`Buffer.from` drops what it cannot read.) */
const decodeRevealedSeed = (v: unknown): Buffer | null => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? Buffer.from(v, 'hex') : null);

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
  private readonly auditPageSize: number;
  private readonly idleInTransactionMs: number;
  private readonly onFailure: OnFailure | undefined;
  private ownedPools: { end(): Promise<void> }[];

  constructor(opts: DrawServiceOptions) {
    this.pool = opts.pool;
    this.engine = opts.engine;
    this.sealKey = checkedSealKey(opts.sealKey);
    this.now = opts.now ?? (() => new Date());
    this.auditPageSize = opts.auditPageSize ?? AUDIT_PAGE_SIZE;
    if (!Number.isInteger(this.auditPageSize) || this.auditPageSize < 1) throw new Error('auditPageSize must be a positive integer');
    this.idleInTransactionMs = drawTimeouts(opts.timeouts).idleInTransactionMs;
    this.onFailure = opts.onFailure;
    this.ownedPools = opts.ownedPools ?? [];
  }

  /** Runs an operation, gives its error the public type and reports it to `onFailure`. */
  private async typed<T>(operation: string, op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (raw) {
      const e = toPlatformError(raw);
      if (e instanceof PlatformError && (e.code === ErrorCode.RNG_UNAVAILABLE || e.code === ErrorCode.INTERNAL)) this.reportFailure(operation, e);
      throw e;
    }
  }

  private reportFailure(operation: string, e: PlatformError): void {
    const { retryable } = e.detail;
    try {
      const done: unknown = this.onFailure?.({
        operation, code: e.code,
        ...(typeof retryable === 'boolean' ? { retryable } : {}),
        ...(e.cause instanceof Error ? { causeMessage: e.cause.message } : {}),
      });
      Promise.resolve(done).catch(() => undefined); // an async function is accepted too; its rejection must not end the process
    } catch {
      // a broken logger must not replace the error of the operation
    }
  }

  /**
   * Ends the pools this service created (never the ones it was given), within about 2 s even if their connections no longer
   * answer. Call it once no operation is running. Idempotent.
   */
  async shutdown(): Promise<void> {
    const pools = this.ownedPools;
    this.ownedPools = [];
    await Promise.all(pools.map((p) => p.end()));
  }

  /** A transaction that takes locks: withTx, plus the limit on idling in it. Set per transaction, as the pool belongs to the caller. */
  private tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return withTx(this.pool, async (c) => {
      await c.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [String(this.idleInTransactionMs)]);
      return fn(c);
    });
  }

  // ---- draws ----

  /** The logged draw with this key, or undefined. The same key with a different request is a conflict. */
  private async loggedDraw(c: Pool | PoolClient, req: DrawRequest, requestHash: string): Promise<DrawResult | undefined> {
    const row = (await c.query('select * from draw_log where round_id = $1 and purpose = $2 and draw_seq = $3', [req.roundId, req.spec.purpose, req.drawSeq])).rows[0];
    if (!row) return undefined;
    if (row.request_hash !== requestHash) {
      throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'draw key reused with a different request', { roundId: req.roundId, purpose: req.spec.purpose, drawSeq: req.drawSeq });
    }
    return checkedResult(row);
  }

  /** Idempotent per (roundId, purpose, drawSeq): a retry returns the stored value and never draws again. */
  draw(raw: DrawRequest): Promise<DrawResult> {
    return this.typed('draw', () => this.drawTx(raw));
  }

  private async drawTx(raw: DrawRequest): Promise<DrawResult> {
    const req: DrawRequest = DrawRequestSchema.parse(raw);
    const mode = req.mode ?? 'standard';
    const requestHash = drawRequestHash(req.roundId, req.drawSeq, req.spec, mode);

    const arrived = this.engine.arrive();
    if (mode === 'standard' && this.engine.reseedPending) {
      // Record the reseed before taking the chain head, so that an outage of this instance does not hold up the others.
      const logged = await this.loggedDraw(this.pool, req, requestHash); // a replay needs no generator and does not wait for it
      if (logged) return logged;
      await this.engine.recordPendingReseed(arrived);
    }

    return this.tx(async (c) => {
      const head = (await c.query('select last_hash from chain_head where id = 1 for update')).rows[0];
      const logged = await this.loggedDraw(c, req, requestHash);
      if (logged) return logged;
      await this.assertReleased(c, req.roundId);

      let value: DrawValue;
      let roundCommitment: string | null = null;
      let clientSeed: string | null = null;
      let reseedEventId: string | null = null;
      try {
        if (mode === 'fair') {
          const round = (await c.query('select * from rounds where round_id = $1 for share', [req.roundId])).rows[0];
          if (!round) throw new PlatformError(ErrorCode.NOT_FOUND, 'round has no commitment', { roundId: req.roundId });
          if (round.state !== 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round is closed to new fair draws', { roundId: req.roundId, state: round.state });
          if (round.client_seed === null) throw new PlatformError(ErrorCode.INVALID_STATE, 'client seed not set', { roundId: req.roundId });
          const seed = this.openSeed(round);
          roundCommitment = round.commitment as string;
          clientSeed = round.client_seed as string;
          value = evaluateSpec(req.spec, fairByteSource(seed, clientSeed, req.roundId, req.spec.purpose, req.drawSeq));
        } else {
          value = await this.engine.evaluate(req.spec, (e) => { reseedEventId = e.eventId; }, arrived);
        }
      } catch (e) {
        if (e instanceof RangeError) throw validation(e.message);
        throw e;
      }

      const drawId = randomUUID();
      const createdAt = this.now();
      const hash = computeHash({ prevHash: head.last_hash, drawId, roundId: req.roundId, purpose: req.spec.purpose, drawSeq: req.drawSeq, mode, requestHash, value, roundCommitment, clientSeed, reseedEventId, createdAt });
      const ins = await c.query(
        `insert into draw_log (draw_id, round_id, purpose, draw_seq, mode, request_hash, request, value, round_commitment, client_seed, reseed_event_id, prev_hash, hash, created_at)
         values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$14) returning seq`,
        [drawId, req.roundId, req.spec.purpose, req.drawSeq, mode, requestHash, JSON.stringify(req.spec), JSON.stringify(value), roundCommitment, clientSeed, reseedEventId, head.last_hash, hash, createdAt],
      );
      const seq = Number(ins.rows[0].seq);
      await c.query('update chain_head set last_hash = $1, last_seq = $2 where id = 1', [hash, seq]);
      return { drawId, roundId: req.roundId, drawSeq: req.drawSeq, purpose: req.spec.purpose, mode, value, seq };
    });
  }

  /**
   * Every logged draw of a round, in the order of the log, for auditors. Never makes a draw. Each entry is checked against its own
   * hash; whether the chain as a whole is intact is for `audit` to say. More than MAX_LISTED_DRAWS are refused, never cut off:
   * a list that looks complete and is not would hide what an auditor looks for.
   */
  listDraws(roundId: string): Promise<LoggedDraw[]> {
    return this.typed('listDraws', () => this.listDrawsTx(roundId, MAX_LISTED_DRAWS));
  }

  private async listDrawsTx(roundId: string, max: number): Promise<LoggedDraw[]> {
    if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
    const { rows } = await this.pool.query('select * from draw_log where round_id = $1 order by seq limit $2', [roundId, max + 1]);
    if (rows.length > max) throw new PlatformError(ErrorCode.INVALID_STATE, 'the round has too many draws to list', { roundId, max });
    return rows.map((row) => {
      const problem = drawEntryProblem(row, row.prev_hash);
      if (problem) throw withCause(new PlatformError(ErrorCode.INTERNAL, 'stored draw failed its integrity check', {}), new Error(`draw ${row.draw_id}: ${problem}`));
      return { ...rowToResult(row), spec: row.request, hash: row.hash, createdAt: row.created_at.toISOString() };
    });
  }

  // ---- rounds on hold ----

  /** Refuses a new draw of a round that waits for its release. Under the lock of the chain head, which `release` takes too. */
  private async assertReleased(c: PoolClient, roundId: string): Promise<void> {
    const { rows } = await c.query('select action from round_gates where round_id = $1', [roundId]);
    if (rows.some((r) => r.action === 'hold') && !rows.some((r) => r.action === 'release')) {
      throw new PlatformError(ErrorCode.INVALID_STATE, 'the round is not released for drawing yet', { reason: 'round_not_released', roundId });
    }
  }

  private async appendGate(c: PoolClient, roundId: string, action: 'hold' | 'release', afterSeq: number): Promise<Date> {
    const prevHash = (await c.query('select last_hash from gate_head where id = 1')).rows[0].last_hash as string;
    const createdAt = this.now();
    const hash = computeGateHash({ prevHash, roundId, action, afterSeq, createdAt });
    const { rows: [{ id }] } = await c.query('insert into round_gates (round_id, action, after_seq, prev_hash, hash, created_at) values ($1,$2,$3,$4,$5,$6) returning id', [roundId, action, afterSeq, prevHash, hash, createdAt]);
    await c.query('update gate_head set last_hash = $1, last_id = $2 where id = 1', [hash, id]);
    return createdAt;
  }

  private async gatesOf(c: PoolClient, roundId: string): Promise<{ lastSeq: number; hold: any; release: any }> {
    const lastSeq = Number((await c.query('select last_seq from chain_head where id = 1 for update')).rows[0].last_seq);
    const { rows } = await c.query('select action, after_seq, created_at from round_gates where round_id = $1', [roundId]);
    return { lastSeq, hold: rows.find((r) => r.action === 'hold'), release: rows.find((r) => r.action === 'release') };
  }

  /**
   * Until `release`, no draw of this round is made, in no mode, whoever asks. Call it before anybody can know the round. Idempotent.
   * Refused for a round that has draws or was released already. The API has no authentication, and so whoever can reach it can also
   * release: this stops mistakes and calls in the wrong order, and makes everything else visible, but it does not replace access control.
   */
  hold(roundId: string): Promise<{ roundId: string; held: true }> {
    return this.typed('hold', async () => {
      if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
      return this.tx(async (c) => {
        const { lastSeq, hold, release } = await this.gatesOf(c, roundId);
        if (release) throw new PlatformError(ErrorCode.INVALID_STATE, 'the round was released already', { reason: 'round_already_released', roundId });
        if (hold) return { roundId, held: true };
        if ((await c.query('select 1 from draw_log where round_id = $1 limit 1', [roundId])).rowCount) throw new PlatformError(ErrorCode.INVALID_STATE, 'the round has draws already', { reason: 'round_has_draws', roundId });
        await this.appendGate(c, roundId, 'hold', lastSeq);
        return { roundId, held: true };
      });
    });
  }

  /** Lets the round be drawn, for good. Idempotent: the first release counts, and every call gives its answer. */
  release(roundId: string): Promise<RoundRelease> {
    return this.typed('release', async () => {
      if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
      return this.tx(async (c) => {
        const { lastSeq, hold, release } = await this.gatesOf(c, roundId);
        const releasedAt: Date = release ? release.created_at : await this.appendGate(c, roundId, 'release', lastSeq);
        return { roundId, held: hold !== undefined, afterSeq: release ? Number(release.after_seq) : lastSeq, releasedAt: releasedAt.toISOString() };
      });
    });
  }

  // ---- provably fair rounds ----

  /** Unseals a round's server seed and checks it against the published commitment, so a wrong seed is never used or shown. */
  private openSeed(round: { round_id: string; sealed_seed: Buffer; commitment: string }): Buffer {
    let seed: Buffer;
    try {
      seed = open(this.sealKey, round.sealed_seed, round.round_id);
    } catch (e) {
      // Wrong key or damaged data: to the caller the same as a wrong seed.
      throw seedMismatch(round.round_id, `sealed seed cannot be opened: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
    if (sha256Hex(seed) !== round.commitment) throw seedMismatch(round.round_id, 'sealed seed does not match its commitment');
    return seed;
  }

  /**
   * Step 1 of a fair round: creates and seals the round's server seed and returns only its SHA-256 commitment. It takes no client
   * seed on purpose: show the commitment to the player before asking for theirs. Idempotent.
   */
  commit(roundId: string): Promise<{ commitment: string }> {
    return this.typed('commit', () => this.commitTx(roundId));
  }

  private async commitTx(roundId: string): Promise<{ commitment: string }> {
    if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.tx(async (c) => {
          const existing = await c.query('select commitment from rounds where round_id = $1 for update', [roundId]);
          if (existing.rowCount) return { commitment: existing.rows[0].commitment };
          const serverSeed = await this.engine.bytes(32);
          const commitment = sha256Hex(serverSeed);
          await c.query(
            "insert into rounds (round_id, state, commitment, sealed_seed, created_at) values ($1, 'COMMITTED', $2, $3, $4)",
            [roundId, commitment, seal(this.sealKey, serverSeed, roundId), this.now()],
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

  /**
   * Step 2 of a fair round: stores the client seed, which is final from then on. Fair draws are refused until it is set. A retry with
   * the same value succeeds while the round is open, also after the first draw; another value is a conflict.
   */
  setClientSeed(roundId: string, clientSeed: string): Promise<{ clientSeed: string }> {
    return this.typed('setClientSeed', () => this.setClientSeedTx(roundId, clientSeed));
  }

  private async setClientSeedTx(roundId: string, clientSeed: string): Promise<{ clientSeed: string }> {
    if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
    if (typeof clientSeed !== 'string' || !CLIENT_SEED_RE.test(clientSeed)) throw validation('invalid client seed');
    return this.tx(async (c) => {
      const r = (await c.query('select state, client_seed from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state !== 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round is closed', { roundId, state: r.state });
      if (r.client_seed === clientSeed) return { clientSeed };
      if (r.client_seed !== null) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'round already has a different client seed', { roundId });
      // Draws without a client seed are refused, so this finds something only if the records were tampered with. It needs no lock on
      // the log: a fair draw locks the round FOR SHARE, so none can be added while we hold it. It must be a statement of its own,
      // begun after the lock was granted, to see the draws that were committed while we waited for it.
      if ((await c.query("select 1 from draw_log where round_id = $1 and mode = 'fair' limit 1", [roundId])).rowCount) {
        throw new PlatformError(ErrorCode.INVALID_STATE, 'round already has fair draws', { roundId });
      }
      await c.query('update rounds set client_seed = $2, client_seed_at = $3 where round_id = $1', [roundId, clientSeed, this.now()]);
      return { clientSeed };
    });
  }

  /** Stops new fair draws for the round; required before the seed can be revealed. Idempotent. */
  close(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    return this.typed('close', () => this.closeTx(roundId));
  }

  private async closeTx(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    return this.tx(async (c) => {
      const r = (await c.query('select state from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state === 'COMMITTED') await c.query("update rounds set state = 'CLOSED', closed_at = $2 where round_id = $1", [roundId, this.now()]);
      return { state: r.state === 'REVEALED' ? 'REVEALED' : 'CLOSED' };
    });
  }

  /**
   * Publishes the server seed of a closed round so every fair draw can be re-derived. `clientSeed` is null when none was ever set:
   * the round then has no fair draws. Idempotent.
   */
  reveal(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string | null }> {
    return this.typed('reveal', () => this.revealTx(roundId));
  }

  private async revealTx(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string | null }> {
    return this.tx(async (c) => {
      const r = (await c.query('select * from rounds where round_id = $1 for update', [roundId])).rows[0];
      if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (r.state === 'REVEALED') {
        const revealed = decodeRevealedSeed(r.revealed_seed);
        if (!revealed) throw seedMismatch(roundId, 'revealed seed is missing or malformed');
        if (sha256Hex(revealed) !== r.commitment) throw seedMismatch(roundId, 'revealed seed does not match its commitment');
        return { serverSeed: r.revealed_seed, commitment: r.commitment, clientSeed: r.client_seed };
      }
      if (r.state !== 'CLOSED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round must be closed before its seed is revealed', { roundId, state: r.state });
      const serverSeed = this.openSeed(r).toString('hex');
      await c.query("update rounds set state = 'REVEALED', revealed_seed = $2, revealed_at = $3 where round_id = $1", [roundId, serverSeed, this.now()]);
      return { serverSeed, commitment: r.commitment, clientSeed: r.client_seed };
    });
  }

  // ---- audit ----

  /**
   * Re-verifies the draw log against its head, every round and the reseed log, in one REPEATABLE READ snapshot. Bad data is
   * reported, never thrown; it only throws when the database itself fails.
   *
   * The order of the entries is proven by the `prev_hash` links and the stored heads. `seq` and `id` only say in which order to
   * read: the database assigns them after the hash was computed, so they are not part of it.
   */
  audit(): Promise<AuditReport> {
    return this.typed('audit', () => this.auditTx());
  }

  private async auditTx(): Promise<AuditReport> {
    return withClient(this.pool, async (c, discard) => {
      try {
        await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await c.query('set local statement_timeout = 0');
        const rounds = await this.auditRounds(c);
        const draws = await this.auditDraws(c);
        const reseeds = await this.auditReseeds(c);
        const gates = await this.auditGates(c);
        await c.query('COMMIT');
        const fairMismatches = [...rounds.fairMismatches, ...draws.fairMismatches];
        return {
          ok: draws.chainOk && fairMismatches.length === 0 && rounds.roundProblems.length === 0 && draws.seedProblems.length === 0 && reseeds.reseedChainOk && gates.gateChainOk && gates.gateProblems.length === 0,
          ...draws, fairMismatches, roundProblems: rounds.roundProblems, ...reseeds, ...gates,
        };
      } catch (e) {
        await c.query('ROLLBACK').catch(discard);
        throw e;
      }
    });
  }

  /** Yields the rows of `table` in key order, one page at a time. */
  private async *pages(c: PoolClient, table: 'draw_log' | 'reseed_log' | 'rounds' | 'round_gates', key: string, start: string | number): AsyncGenerator<any[]> {
    for (let last = start; ;) {
      const { rows } = await c.query(`select * from ${table} where ${key} > $1 order by ${key} limit $2`, [last, this.auditPageSize]);
      if (rows.length) yield rows;
      if (rows.length < this.auditPageSize) return;
      last = rows[rows.length - 1][key];
    }
  }

  private async auditRounds(c: PoolClient): Promise<Pick<AuditReport, 'fairMismatches' | 'roundProblems'>> {
    const fairMismatches: AuditReport['fairMismatches'] = [];
    const roundProblems: AuditReport['roundProblems'] = [];
    for await (const page of this.pages(c, 'rounds', 'round_id', '')) {
      for (const r of page) {
        if (r.state === 'REVEALED') {
          const seed = decodeRevealedSeed(r.revealed_seed);
          if (!seed) roundProblems.push({ roundId: r.round_id, problem: 'revealed seed is missing or malformed' });
          else if (sha256Hex(seed) !== r.commitment) fairMismatches.push({ roundId: r.round_id, seq: null, problem: 'revealed seed does not match its commitment' });
          continue;
        }
        if (r.state !== 'COMMITTED' && r.state !== 'CLOSED') {
          roundProblems.push({ roundId: r.round_id, problem: 'unknown round state' });
          continue;
        }
        try {
          if (sha256Hex(open(this.sealKey, r.sealed_seed, r.round_id)) !== r.commitment) roundProblems.push({ roundId: r.round_id, problem: 'sealed seed does not match its commitment' });
        } catch {
          roundProblems.push({ roundId: r.round_id, problem: 'sealed seed cannot be opened' });
        }
      }
    }
    return { fairMismatches, roundProblems };
  }

  private async auditDraws(c: PoolClient): Promise<Pick<AuditReport, 'entries' | 'chainOk' | 'headMatches' | 'brokenAtSeq' | 'brokenReason' | 'fairMismatches' | 'seedProblems'>> {
    const fairMismatches: AuditReport['fairMismatches'] = [];
    const seedProblems: AuditReport['seedProblems'] = [];
    let prev = GENESIS_HASH;
    let lastSeq = 0;
    let entries = 0;
    for await (const page of this.pages(c, 'draw_log', 'seq', 0)) {
      const ids = [...new Set(page.filter((r) => r.mode === 'fair').map((r) => r.round_id))];
      const rounds = new Map<string, any>();
      if (ids.length) {
        for (const r of (await c.query('select round_id, state, commitment, client_seed, client_seed_at, revealed_seed from rounds where round_id = any($1)', [ids])).rows) rounds.set(r.round_id, r);
      }
      const events = [...new Set(page.filter((r) => r.reseed_event_id !== null).map((r) => r.reseed_event_id))];
      const recorded = new Map<string, number>((await c.query('select event_id, created_at from reseed_log where event_id = any($1)', [events])).rows.map((r) => [r.event_id, Number(r.created_at)]));
      for (const row of page) {
        const brokenReason = drawEntryProblem(row, prev);
        if (brokenReason !== null) return { entries, chainOk: false, headMatches: false, brokenAtSeq: Number(row.seq), brokenReason, fairMismatches, seedProblems };
        if (row.mode === 'fair') {
          for (const problem of fairDrawProblems(row, rounds.get(row.round_id))) fairMismatches.push({ roundId: row.round_id, seq: Number(row.seq), problem });
        } else {
          const reseededAt = recorded.get(row.reseed_event_id);
          if (reseededAt === undefined) seedProblems.push({ seq: Number(row.seq), problem: 'drawn under a reseed that is not in the reseed log' });
          else if (reseededAt > Number(row.created_at) + RESEED_ORDER_TOLERANCE_MS) seedProblems.push({ seq: Number(row.seq), problem: 'drawn before its reseed' });
        }
        prev = row.hash;
        lastSeq = Number(row.seq);
        entries++;
      }
    }
    const head = (await c.query('select last_hash, last_seq from chain_head where id = 1')).rows[0];
    const headMatches = head !== undefined && Number(head.last_seq) === lastSeq && head.last_hash === prev;
    return { entries, chainOk: headMatches, headMatches, brokenAtSeq: null, ...(headMatches ? {} : { brokenReason: 'chain head does not match the last entry' }), fairMismatches, seedProblems };
  }

  private async auditReseeds(c: PoolClient): Promise<Pick<AuditReport, 'reseedChainOk' | 'reseedHeadMatches' | 'reseedBrokenAtId'>> {
    let prev = GENESIS_HASH;
    let lastId = 0;
    for await (const page of this.pages(c, 'reseed_log', 'id', 0)) {
      for (const r of page) {
        const intact = holds(() => r.prev_hash === prev && r.hash === computeReseedHash({ prevHash: prev, eventId: r.event_id, reason: r.reason, commitment: r.commitment, createdAt: r.created_at }));
        if (!intact) return { reseedChainOk: false, reseedHeadMatches: false, reseedBrokenAtId: Number(r.id) };
        prev = r.hash;
        lastId = Number(r.id);
      }
    }
    const head = (await c.query('select last_hash, last_id from reseed_head where id = 1')).rows[0];
    const reseedHeadMatches = head !== undefined && Number(head.last_id) === lastId && head.last_hash === prev;
    return { reseedChainOk: reseedHeadMatches, reseedHeadMatches, reseedBrokenAtId: null };
  }

  private async auditGates(c: PoolClient): Promise<Pick<AuditReport, 'gateChainOk' | 'gateHeadMatches' | 'gateBrokenAtId' | 'gateProblems'>> {
    const { rows: early } = await c.query(
      `select d.round_id, d.seq, r.id is not null as released from draw_log d join round_gates h on h.round_id = d.round_id and h.action = 'hold'
       left join round_gates r on r.round_id = d.round_id and r.action = 'release' where r.id is null or d.seq <= r.after_seq order by d.seq limit $1`, [this.auditPageSize],
    );
    const gateProblems = early.map((r) => ({ roundId: r.round_id as string, seq: Number(r.seq), problem: r.released ? 'drawn before the round was released' : 'drawn although the round was never released' }));
    let prev = GENESIS_HASH;
    let lastId = 0;
    for await (const page of this.pages(c, 'round_gates', 'id', 0)) {
      for (const r of page) {
        const intact = holds(() => r.prev_hash === prev && r.hash === computeGateHash({ prevHash: prev, roundId: r.round_id, action: r.action, afterSeq: Number(r.after_seq), createdAt: r.created_at }));
        if (!intact) return { gateChainOk: false, gateHeadMatches: false, gateBrokenAtId: Number(r.id), gateProblems };
        prev = r.hash;
        lastId = Number(r.id);
      }
    }
    const head = (await c.query('select last_hash, last_id from gate_head where id = 1')).rows[0];
    const gateHeadMatches = head !== undefined && Number(head.last_id) === lastId && head.last_hash === prev;
    return { gateChainOk: gateHeadMatches, gateHeadMatches, gateBrokenAtId: null, gateProblems };
  }
}

/** A check on stored data: data so malformed that the check throws fails it. */
const holds = (check: () => boolean): boolean => {
  try {
    return check();
  } catch {
    return false;
  }
};

/** Why a draw log row is not the entry that was appended after `prev`, or null when it is. Never throws. */
function drawEntryProblem(row: any, prev: string): string | null {
  try {
    if (row.prev_hash !== prev) return 'entry does not link to the previous hash';
    const expected = computeHash({
      prevHash: prev, drawId: row.draw_id, roundId: row.round_id, purpose: row.purpose, drawSeq: row.draw_seq, mode: row.mode,
      requestHash: row.request_hash, value: row.value, roundCommitment: row.round_commitment, clientSeed: row.client_seed, reseedEventId: row.reseed_event_id, createdAt: row.created_at,
    });
    if (row.hash !== expected) return 'entry does not match its hash';
    // The hash covers `request` only through `request_hash`, so the stored request is checked against that.
    if (!DrawSpecSchema.safeParse(row.request).success) return 'malformed request';
    if (row.request.purpose !== row.purpose) return 'request purpose does not match the entry';
    if (drawRequestHash(row.round_id, row.draw_seq, row.request, row.mode) !== row.request_hash) return 'request does not match its hash';
    // A forger who recomputes every hash still has to produce a value the request can yield (standard and fair draws alike).
    if (!validateDrawValue(row.request, row.value)) return 'value does not fit its request';
    return null;
  } catch {
    return 'malformed entry';
  }
}

/** Compares an intact fair entry with its round, and re-derives its value once the seed is public. Never throws. */
function fairDrawProblems(row: any, round: any): string[] {
  if (!round) return ['round record is missing'];
  const problems: string[] = [];
  if (round.commitment !== row.round_commitment) problems.push('round commitment differs from the one logged with the draw');
  if (round.client_seed === null) problems.push('round has no client seed although a fair draw was logged');
  else if (round.client_seed !== row.client_seed) problems.push('round client seed differs from the one logged with the draw');
  // The time is recorded, not hash-chained: it shows the order commit -> client seed -> draws only as far as the database is trusted.
  if (round.client_seed_at instanceof Date && Number(row.created_at) < Number(round.client_seed_at) - RESEED_ORDER_TOLERANCE_MS) problems.push('fair draw is dated before its round got its client seed');
  if (round.state !== 'REVEALED') return problems;
  const seed = decodeRevealedSeed(round.revealed_seed);
  if (!seed || sha256Hex(seed) !== row.round_commitment) return problems; // already reported: as a bad seed or a changed commitment
  const rederives = holds(() => JSON.stringify(evaluateSpec(row.request, fairByteSource(seed, row.client_seed, row.round_id, row.purpose, row.draw_seq))) === JSON.stringify(row.value));
  if (!rederives) problems.push('logged value does not re-derive from the revealed seed');
  return problems;
}

// ---- reseed log ----

/** Serialises appends to reseed_log across all service instances, so its hash chain stays linear. (migrate() uses 727274.) */
const RESEED_LOCK_KEY = 727275;

/*
 * Time limits. A reseed is recorded while a draw holds the chain head, so every other draw of every instance waits for it.
 *
 * - `reseedDeadlineMs` (4 s) ends the recording of an event, whatever it is doing: connecting, waiting, or listening to a connection
 *   that has gone silent. The connection is then destroyed.
 * - Below that, the smaller limits end the usual cases earlier and with a more precise error. Of two locks taken one after the
 *   other, each may be waited for 1 s; with the wait for a connection (2 s) that is still no more than the deadline. A statement
 *   gets 2 s on the server and an answer is awaited for 3 s, so a server that is merely slow reports its own timeout first.
 * - If the network fails in the middle of the transaction, the server never learns that we have gone. It ends the session, and
 *   frees the locks on the reseed log, when the transaction has been idle for as long as the deadline.
 */
const RESEED_RETRY_DELAYS_MS = [50, 100, 200];
/** After an infrastructure error, no new attempt once this much time has passed. */
const RESEED_RETRY_BUDGET_MS = 1000;

/** Closes the socket at once. `end()` and `release()` only say goodbye, which a silent connection never answers. */
const destroySocket = (client: PoolClient): void => {
  (client as unknown as { connection?: { stream?: { destroy(): void } } }).connection?.stream?.destroy();
};

/**
 * A small pool with the same settings as `pool`, used only to store reseed commitments. A reseed happens inside a draw, which
 * holds a connection of `pool` and the chain head lock; under load every other connection of `pool` belongs to a draw waiting
 * for that lock, so storing the commitment through `pool` would deadlock until the connection timeout.
 *
 * One connection stays open for good (`min` 1, no idle timeout, TCP keepalive), so a reseed after a quiet period does not
 * depend on the server having a free connection slot at that moment.
 *
 * `end` closes the pool within `shutdownGraceMs`, even when a connection no longer answers.
 */
function createReseedPool(pool: Pool, limits: DrawTimeouts): { pool: Pool; end: () => Promise<void> } {
  const PoolClass = pool.constructor as new (options: Pool['options']) => Pool;
  // pg makes `password` non-enumerable, so the spread does not carry it.
  const sibling = new PoolClass({
    ...pool.options, password: pool.options.password, max: 2, min: 1, idleTimeoutMillis: 0, keepAlive: true, keepAliveInitialDelayMillis: 30_000,
    connectionTimeoutMillis: Math.min(pool.options.connectionTimeoutMillis || limits.reseedConnectMs, limits.reseedConnectMs), // 0 = wait forever
    lock_timeout: limits.reseedLockMs, statement_timeout: limits.reseedStatementMs, query_timeout: limits.reseedQueryMs,
    idle_in_transaction_session_timeout: limits.reseedDeadlineMs,
  });
  // An idle connection killed by the server must not crash the process: hand it to whoever handles it for the main pool.
  sibling.on('error', (err, client) => {
    if (pool.listenerCount('error') > 0) pool.emit('error', err, client);
    else console.error('rng reseed pool idle client error:', err.message);
  });
  const open = new Set<PoolClient>(); // connections whose socket still exists; `pool.end()` alone does not wait for them
  sibling.on('connect', (client) => {
    open.add(client);
    client.once('end', () => { open.delete(client); });
  });
  const end = async (): Promise<void> => {
    const closed = Promise.all([sibling.end(), ...[...open].map((client) => new Promise<void>((ok) => { client.once('end', () => ok()); }))]);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([closed, new Promise<void>((ok) => { timer = setTimeout(ok, limits.shutdownGraceMs); })]);
    clearTimeout(timer);
    for (const client of open) destroySocket(client);
  };
  return { pool: sibling, end };
}

/**
 * Appends one reseed event. Safe to repeat: when an earlier attempt was stored although its answer was lost, the same event is
 * already there. If the row with this event id is a different event, or the commitment is stored under another event id, two
 * generators share their state (cloned machines) or a seed is being reused: that must stop the generator. The unique
 * constraints make sure that of two simultaneous events only one is stored.
 *
 * When `signal` aborts, the connection is destroyed, which ends every wait in here. Not withTx: it has no access to the
 * connection during BEGIN, and it would wait for the answer to a ROLLBACK on a connection that no longer answers.
 */
async function insertReseed(pool: Pool, event: ReseedEvent, signal: AbortSignal): Promise<void> {
  await withClient(pool, async (c, discard) => {
    const cut = (reason: unknown): void => { discard(reason); destroySocket(c); };
    const onAbort = (): void => cut(signal.reason);
    signal.throwIfAborted();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await c.query('BEGIN');
      await c.query('select pg_advisory_xact_lock($1)', [RESEED_LOCK_KEY]);
      // The link comes from the stored head, not from the last row: if the newest rows were deleted, the chain stays visibly broken.
      const head = (await c.query('select last_hash from reseed_head where id = 1 for update')).rows[0];
      if (!head) throw new Error('reseed_head has no row');
      const prevHash = head.last_hash as string;
      const hash = computeReseedHash({ ...event, prevHash });
      const ins = await c.query(
        'insert into reseed_log (event_id, reason, commitment, prev_hash, hash, created_at) values ($1, $2, $3, $4, $5, $6) on conflict (event_id) do nothing returning id',
        [event.eventId, event.reason, event.commitment, prevHash, hash, event.createdAt],
      );
      if (ins.rowCount) {
        await c.query('update reseed_head set last_hash = $1, last_id = $2 where id = 1', [hash, ins.rows[0].id]);
      } else {
        const stored = (await c.query('select reason, commitment, created_at from reseed_log where event_id = $1', [event.eventId])).rows[0];
        const same = stored && stored.reason === event.reason && stored.commitment === event.commitment && Number(stored.created_at) === event.createdAt.getTime();
        if (!same) throw new SeedReusedError('seed rejected: its reseed event id is already used by another (re)seed');
      }
      await c.query('COMMIT');
    } catch (e) {
      if (retryableCause(e) === 'QUERY_TIMEOUT') cut(e);
      else await c.query('ROLLBACK').catch(discard);
      const { code, constraint } = e as { code?: unknown; constraint?: unknown };
      if (code === '23505' && constraint === 'reseed_log_commitment_key') throw new SeedReusedError();
      throw e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  });
}

/** Up to four attempts; after an infrastructure error only within the budget, and only when the event is reported for the first time. */
async function recordReseed(pool: Pool, event: ReseedEvent, again: boolean, signal: AbortSignal): Promise<void> {
  const started = performance.now();
  for (let attempt = 0; ; attempt++) {
    try {
      return await insertReseed(pool, event, signal);
    } catch (e) {
      const delay = RESEED_RETRY_DELAYS_MS[attempt];
      if (signal.aborted || delay === undefined || e instanceof SeedReusedError) throw e;
      if (isRetryableInfrastructureError(e) && (again || performance.now() - started > RESEED_RETRY_BUDGET_MS)) throw e;
      await new Promise((ok) => { setTimeout(ok, delay); });
    }
  }
}

/**
 * The engine's `onReseed`. When the engine reports an event again after a retryable failure, one more such failure is enough to
 * give up: the engine keeps the event and the caller's next draw retries. Always settles within `deadlineMs`; an attempt
 * that is abandoned then may still have been stored, which the next one recognises by the event id.
 */
function reseedRecorder(pool: Pool, deadlineMs: number): (event: ReseedEvent) => Promise<void> {
  let reported: string | undefined;
  return async (event) => {
    const again = reported === event.eventId;
    reported = event.eventId;
    const deadline = new AbortController();
    const expired = new Promise<never>((_, reject) => { deadline.signal.addEventListener('abort', () => reject(deadline.signal.reason), { once: true }); });
    const timer = setTimeout(() => {
      deadline.abort(Object.assign(new Error('the reseed could not be recorded in time'), { code: 'ETIMEDOUT' })); // retryable
    }, deadlineMs);
    try {
      await Promise.race([recordReseed(pool, event, again, deadline.signal), expired]);
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface CreateDrawServiceOptions {
  pool: Pool;
  /**
   * Stores reseed commitments. Must not be `pool` (see createReseedPool). Default: a pool of 2 connecting like `pool`, with
   * short timeouts and one connection always open. A pool given here keeps its own timeouts, and needs a connection
   * timeout: the overall deadline ends the wait of the draw, but cannot take back a connection attempt.
   */
  reseedPool?: Pool;
  seedSource: SeedSource;
  sealKey: Uint8Array;
  reseedEveryOps?: number;
  now?: () => Date;
  auditPageSize?: number;
  /** See DrawServiceOptions. A failure to create the service is thrown by createDrawService and not reported here. */
  onFailure?: OnFailure;
  /** For tests and tuning; production uses DEFAULT_DRAW_TIMEOUTS. */
  timeouts?: Partial<DrawTimeouts>;
}

/** Builds the engine (recording every reseed commitment in reseed_log) and the service around it. Call `shutdown()` when done. */
export async function createDrawService(opts: CreateDrawServiceOptions): Promise<DrawService> {
  if (opts.reseedPool === opts.pool) throw new Error('reseedPool must not be the draw pool: reseeds would deadlock behind waiting draws');
  const sealKey = checkedSealKey(opts.sealKey); // before anything is opened or recorded, and before the caller can erase it
  const now = opts.now ?? (() => new Date());
  const timeouts = drawTimeouts(opts.timeouts);
  const own = opts.reseedPool ? undefined : createReseedPool(opts.pool, timeouts);
  const reseedPool = opts.reseedPool ?? own!.pool;
  const ownedPools = own ? [own] : [];
  try {
    const engine = await RngEngine.create({
      seedSource: opts.seedSource,
      ...(opts.reseedEveryOps !== undefined ? { reseedEveryOps: opts.reseedEveryOps } : {}),
      now,
      onReseed: reseedRecorder(reseedPool, timeouts.reseedDeadlineMs),
    });
    return new DrawService({ pool: opts.pool, engine, sealKey, now, ownedPools, timeouts, ...(opts.auditPageSize !== undefined ? { auditPageSize: opts.auditPageSize } : {}), ...(opts.onFailure ? { onFailure: opts.onFailure } : {}) });
  } catch (e) {
    await Promise.all(ownedPools.map((p) => p.end()));
    throw e;
  }
}
