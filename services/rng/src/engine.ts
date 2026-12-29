import { createHash, randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { HmacDrbg, MAX_BYTES_PER_REQUEST } from './drbg';
import type { DrawSpec, DrawValue } from '@gp/contracts';
import { evaluateSpec } from './fair';
import { isRetryableInfrastructureError } from './infrastructure';
import { bytesOf, drawInt, shuffle, uniformBelow, weightedIndex, type ByteSource } from './sampling';
import type { SeedSource } from './seed';

export interface ReseedEvent {
  /** 128-bit id (hex) of this event, see newEventId. The same event may be reported more than once; it is stored once. */
  eventId: string;
  reason: 'init' | 'schedule' | 'manual';
  /** SHA-256 of the seed material: proves which seed was used without revealing it. */
  commitment: string;
  /** When the seed was applied. */
  createdAt: Date;
}

export interface EngineOptions {
  seedSource: SeedSource;
  /** Reseed after this many draw operations (default 1000). */
  reseedEveryOps?: number;
  personalization?: string;
  now?: () => Date;
  /**
   * Called (and awaited) for every reseed, including the first. Persist the commitment here, durably and idempotently per
   * `eventId`: after a retryable infrastructure error it is called again with the same event. No output is produced from the
   * new seed until it has succeeded. Throw SeedReusedError when the commitment already belongs to another event.
   */
  onReseed?: (event: ReseedEvent) => void | Promise<void>;
}

const SEED_BYTES = 48; // 32 bytes entropy + 16 bytes nonce
/** Minimum number of distinct byte values in a seed: a coarse low-diversity sanity check (see checkSeed). */
const MIN_DISTINCT_SEED_BYTES = 8;
/** Largest single `bytes(n)` request; the contracts cap draws far lower, this protects other callers. */
export const MAX_BYTES_REQUEST = 1_048_576;

/**
 * What made the engine fail: the entropy source threw, its output was rejected, the seed is already in use by another reseed
 * event, or `onReseed` refused to record it.
 */
export type EngineFailureKind = 'seed_source' | 'seed_health' | 'seed_reuse' | 'reseed_hook';

/** The engine has failed closed, or just did. `cause` is the original error; `kind` is safe to show to callers. */
export class EngineFailureError extends Error {
  constructor(message: string, readonly kind: EngineFailureKind, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EngineFailureError';
  }
}

/** The engine cannot be used right now: its latest reseed is not recorded yet. Any later operation tries again. */
export class EngineUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    const { cause } = options ?? {};
    super(`the latest reseed has not been recorded yet${cause instanceof Error ? `: ${cause.message}` : ''}`, options);
    this.name = 'EngineUnavailableError';
  }
}

/**
 * Thrown by `onReseed` when the seed was already used by another event, or when the event's id already belongs to another event
 * (a cloned machine, a broken entropy source).
 */
export class SeedReusedError extends Error {
  constructor(message = 'seed rejected: already used by an earlier (re)seed') {
    super(message);
    this.name = 'SeedReusedError';
  }
}

const PROCESS_STARTED = process.hrtime.bigint();
let eventsCreated = 0;

/**
 * Id of a reseed event: the first 128 bits of SHA-256(16 random bytes || [pid, host name, monotonic start time, counter]).
 * The random bytes alone are not enough: machines restored from one snapshot can produce the same ones. With the rest, two
 * such machines collide only while they also share the process itself. Those are stopped when the event is recorded: by the
 * unique commitment if they share the seed, and by comparing the stored event if they do not.
 */
function newEventId(): string {
  const process_ = JSON.stringify([process.pid, hostname(), String(PROCESS_STARTED), ++eventsCreated]);
  return createHash('sha256').update(randomBytes(16)).update(process_).digest('hex').slice(0, 32);
}

const toError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

/**
 * Sanity checks on the output of the entropy source, applied to the init seed and every reseed. They are in the spirit
 * of the SP 800-90B continuous health tests (repetition count / adaptive proportion) but are a coarse sanity check on
 * one sample, NOT an entropy assessment: they catch a dead, constant or stuck source, not a subtly biased one.
 */
function checkSeed(seed: unknown): asserts seed is Uint8Array {
  if (!(seed instanceof Uint8Array)) throw new Error(`seed source returned ${seed === null ? 'null' : typeof seed}, expected a Uint8Array`);
  if (seed.length !== SEED_BYTES) throw new Error(`seed source returned ${seed.length} bytes, expected exactly ${SEED_BYTES}`);
  const distinct = new Set(seed).size;
  if (distinct === 1) throw new Error('seed rejected: constant seed (all bytes equal)');
  if (distinct < MIN_DISTINCT_SEED_BYTES) throw new Error(`seed rejected: only ${distinct} distinct byte values, need at least ${MIN_DISTINCT_SEED_BYTES}`);
}

/**
 * The service's random number generator: one HMAC-DRBG, reseeded from the SeedSource on a schedule, with all operations
 * run strictly one at a time. Draw methods take only ranges and sizes; nothing here ever sees bet or player data.
 *
 * Fail-closed: every seed (initial and reseed) must pass the entropy-source health checks (exactly 48 Uint8Array bytes,
 * not constant, at least 8 distinct byte values, different from the previous seed) before the DRBG sees it. If a seed
 * source throws (wrapped as `seed source failed: <message>`, original kept as `cause`), returns a bad seed, or `onReseed`
 * refuses the event, the engine enters a failed state and every later operation rejects with that EngineFailureError; it never
 * falls back to weaker randomness. The failed state is permanent for the lifetime of the object: restart the process or
 * construct a new engine. Source error messages are passed through (wrapped), so sources must not put secrets in them.
 *
 * One failure is not permanent: when `onReseed` fails with a retryable infrastructure error, the event stays pending. Every
 * operation then first reports the same event again, and rejects with EngineUnavailableError until that succeeds. So a short
 * database outage does not stop the generator for good, and still nothing is ever drawn from a seed that is not recorded.
 * One failed attempt answers for every operation that arrived before it ended (see arrive), so a queue of operations waits
 * for one attempt, not for one each.
 */
export class RngEngine {
  private drbg!: HmacDrbg;
  private opsSinceReseed = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private failed: EngineFailureError | undefined;
  private lastCommitment: string | undefined;
  /** The event of the seed that the DRBG now holds. */
  private current!: ReseedEvent;
  /** `current` while it has not been recorded. */
  private pendingRecord: ReseedEvent | undefined;
  private arrivals = 0;
  /** The last attempt to record that failed as retryable, and the last operation that had arrived when it did. */
  private refused: { upTo: number; cause: unknown } | undefined;

  private constructor(private readonly opts: Required<Pick<EngineOptions, 'seedSource' | 'reseedEveryOps'>> & EngineOptions) {}

  static async create(options: EngineOptions): Promise<RngEngine> {
    if (options.seedSource?.testOnly === true && process.env.NODE_ENV === 'production') {
      throw new Error('a test-only seed source must not be used when NODE_ENV is production');
    }
    const reseedEveryOps = options.reseedEveryOps ?? 1000;
    if (!Number.isInteger(reseedEveryOps) || reseedEveryOps < 1) throw new Error('reseedEveryOps must be a positive integer');
    const engine = new RngEngine({ ...options, reseedEveryOps });
    await engine.seed('init');
    return engine;
  }

  private fail(e: unknown, kind: EngineFailureKind): EngineFailureError {
    this.failed = e instanceof EngineFailureError ? e : new EngineFailureError(toError(e).message, kind, { cause: e });
    return this.failed;
  }

  /** Obtains, health-checks and applies a seed, then records it. A failure before the record leaves the DRBG untouched and is permanent. */
  private async seed(reason: ReseedEvent['reason']): Promise<void> {
    try {
      let raw: unknown;
      try {
        raw = await this.opts.seedSource.getSeed(SEED_BYTES);
      } catch (e) {
        throw new EngineFailureError(`seed source failed: ${toError(e).message}`, 'seed_source', { cause: e });
      }
      checkSeed(raw);
      const material = Uint8Array.from(raw); // our own copy: the caller's array is never modified
      try {
        const commitment = createHash('sha256').update(material).digest('hex');
        if (commitment === this.lastCommitment) throw new Error('seed rejected: identical to the previous seed');
        const event: ReseedEvent = Object.freeze({ eventId: newEventId(), reason, commitment, createdAt: (this.opts.now ?? (() => new Date()))() });
        this.pendingRecord = event; // set before the DRBG changes, so there is no moment at which the new state is usable
        if (this.drbg === undefined) {
          this.drbg = new HmacDrbg(material, Buffer.from(this.opts.personalization ?? 'gp-rng'));
        } else {
          this.drbg.reseed(material);
        }
        this.current = event;
        this.lastCommitment = commitment;
        this.opsSinceReseed = 0;
      } finally {
        material.fill(0);
      }
    } catch (e) {
      throw this.fail(e, 'seed_health');
    }
    await this.recordPending();
  }

  /** Reports the pending event, if there is one. Rejects, with the event still pending or the engine failed, unless it is recorded. */
  private async recordPending(): Promise<void> {
    if (!this.pendingRecord) return;
    try {
      await this.opts.onReseed?.(this.pendingRecord);
    } catch (e) {
      if (isRetryableInfrastructureError(e)) {
        this.refused = { upTo: this.arrivals, cause: e };
        throw new EngineUnavailableError({ cause: e });
      }
      throw this.fail(e, e instanceof SeedReusedError ? 'seed_reuse' : 'reseed_hook');
    }
    this.pendingRecord = undefined;
  }

  /** Rejects an operation whose answer is already known: the engine has failed, or an attempt it was waiting for did. */
  private refuse(arrived: number): void {
    if (this.failed) throw this.failed;
    if (this.pendingRecord && this.refused && arrived <= this.refused.upTo) throw new EngineUnavailableError({ cause: this.refused.cause });
  }

  /**
   * Marks the arrival of an operation. A caller that must wait for something else first (a database lock) takes the mark before
   * that and passes it to `evaluate`; for all other operations the call itself is the arrival.
   */
  arrive(): number { return ++this.arrivals; }

  /** Whether the latest reseed is not recorded yet, so that the next operation has to try that first. */
  get reseedPending(): boolean { return this.pendingRecord !== undefined; }

  /** Records the latest reseed if that is still to be done, without drawing anything. Rejects like any other operation. */
  recordPendingReseed(arrived = this.arrive()): Promise<void> {
    return this.enqueue(arrived, async () => undefined);
  }

  /**
   * Runs `op` after all earlier operations, once the latest reseed is recorded. An operation that can only be refused does not
   * queue behind a newer attempt: its caller may hold a database lock that other instances are waiting for.
   */
  private async enqueue<T>(arrived: number, op: () => Promise<T>): Promise<T> {
    this.refuse(arrived);
    const result = this.tail.then(async () => {
      this.refuse(arrived);
      await this.recordPending();
      return op();
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  private readonly read: ByteSource = (n) => {
    if (this.pendingRecord) throw new Error('refusing to draw from a seed that is not recorded'); // unreachable: see enqueue()
    if (n <= MAX_BYTES_PER_REQUEST) return this.drbg.generate(n);
    const parts: Buffer[] = [];
    for (let left = n; left > 0; left -= MAX_BYTES_PER_REQUEST) parts.push(this.drbg.generate(Math.min(left, MAX_BYTES_PER_REQUEST)));
    return Buffer.concat(parts);
  };

  /**
   * Runs one draw operation exclusively, reseeding first when the schedule says so. An operation counts against the reseed
   * budget only once it has completed; one rejected by argument validation consumes nothing and does not advance the schedule.
   */
  private run<T>(op: (read: ByteSource) => T, arrived = this.arrive()): Promise<T> {
    return this.enqueue(arrived, async () => {
      if (this.opsSinceReseed >= this.opts.reseedEveryOps) await this.seed('schedule');
      const value = op(this.read);
      this.opsSinceReseed += 1;
      return value;
    });
  }

  reseed(): Promise<void> {
    const arrived = this.arrive();
    return this.enqueue(arrived, async () => {
      await this.seed('manual');
    });
  }

  below(bound: number): Promise<number> { return this.run((r) => uniformBelow(bound, r)); }
  int(min: number, max: number): Promise<number> { return this.run((r) => drawInt(min, max, r)); }
  shuffle(n: number): Promise<number[]> { return this.run((r) => shuffle(n, r)); }
  weighted(weights: number[]): Promise<number> { return this.run((r) => weightedIndex(weights, r)); }
  bytes(n: number): Promise<Buffer> {
    return this.run((r) => {
      if (n > MAX_BYTES_REQUEST) throw new RangeError(`n must be at most ${MAX_BYTES_REQUEST}, got ${n}`);
      return Buffer.from(bytesOf(n, r));
    });
  }
  /**
   * Evaluates any draw spec; the same mapping the fair-draw verifier uses. `drawnUnder` receives the reseed event of the seed
   * that produced the value. `arrived`: see arrive.
   */
  evaluate(spec: DrawSpec, drawnUnder?: (event: ReseedEvent) => void, arrived?: number): Promise<DrawValue> {
    return this.run((r) => {
      const value = evaluateSpec(spec, r);
      drawnUnder?.(this.current);
      return value;
    }, arrived);
  }
}
