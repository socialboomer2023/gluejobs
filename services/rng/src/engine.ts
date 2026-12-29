import { createHash } from 'node:crypto';
import { HmacDrbg, MAX_BYTES_PER_REQUEST } from './drbg';
import type { DrawSpec, DrawValue } from '@gp/contracts';
import { evaluateSpec } from './fair';
import { bytesOf, drawInt, shuffle, uniformBelow, weightedIndex, type ByteSource } from './sampling';
import type { SeedSource } from './seed';

export interface ReseedEvent {
  reason: 'init' | 'schedule' | 'manual';
  /** SHA-256 of the seed material: proves which seed was used without revealing it. */
  commitment: string;
}

export interface EngineOptions {
  seedSource: SeedSource;
  /** Reseed after this many draw operations (default 1000). */
  reseedEveryOps?: number;
  personalization?: string;
  /** Called (and awaited) for every reseed, including the first. Persist the commitment here. */
  onReseed?: (event: ReseedEvent) => void | Promise<void>;
}

const SEED_BYTES = 48; // 32 bytes entropy + 16 bytes nonce
/** Minimum number of distinct byte values in a seed: a coarse low-diversity sanity check (see checkSeed). */
const MIN_DISTINCT_SEED_BYTES = 8;
/** Largest single `bytes(n)` request; the contracts cap draws far lower, this protects other callers. */
export const MAX_BYTES_REQUEST = 1_048_576;

/** What made the engine fail: the entropy source threw, its output was rejected, or `onReseed` could not record the seed. */
export type EngineFailureKind = 'seed_source' | 'seed_health' | 'reseed_hook';

/** The engine has failed closed, or just did. `cause` is the original error; `kind` is safe to show to callers. */
export class EngineFailureError extends Error {
  constructor(message: string, readonly kind: EngineFailureKind, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EngineFailureError';
  }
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
 * throws, the engine enters a failed state and every later operation rejects with that EngineFailureError; it never falls back to
 * weaker randomness. The failed state is permanent for the lifetime of the object: restart the process or construct a
 * new engine. Source error messages are passed through (wrapped), so sources must not put secrets in them.
 */
export class RngEngine {
  private drbg!: HmacDrbg;
  private opsSinceReseed = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private failed: EngineFailureError | undefined;
  private lastCommitment: string | undefined;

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

  /** Obtains, health-checks and applies a seed. Any failure latches the engine as failed and leaves the DRBG untouched. */
  private async seed(reason: ReseedEvent['reason']): Promise<void> {
    let step: EngineFailureKind = 'seed_health';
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
        if (this.drbg === undefined) {
          this.drbg = new HmacDrbg(material, Buffer.from(this.opts.personalization ?? 'gp-rng'));
        } else {
          this.drbg.reseed(material);
        }
        this.lastCommitment = commitment;
        this.opsSinceReseed = 0;
        material.fill(0);
        step = 'reseed_hook';
        await this.opts.onReseed?.({ reason, commitment });
      } finally {
        material.fill(0);
      }
    } catch (e) {
      this.failed = e instanceof EngineFailureError ? e : new EngineFailureError(toError(e).message, step, { cause: e });
      throw this.failed;
    }
  }

  private readonly read: ByteSource = (n) => {
    if (n <= MAX_BYTES_PER_REQUEST) return this.drbg.generate(n);
    const parts: Buffer[] = [];
    for (let left = n; left > 0; left -= MAX_BYTES_PER_REQUEST) parts.push(this.drbg.generate(Math.min(left, MAX_BYTES_PER_REQUEST)));
    return Buffer.concat(parts);
  };

  /**
   * Runs one draw operation exclusively, reseeding first when the schedule says so. An operation counts against the reseed
   * budget only once it has completed; one rejected by argument validation consumes nothing and does not advance the schedule.
   */
  private run<T>(op: (read: ByteSource) => T): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.failed) throw this.failed;
      if (this.opsSinceReseed >= this.opts.reseedEveryOps) await this.seed('schedule');
      const value = op(this.read);
      this.opsSinceReseed += 1;
      return value;
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  async reseed(): Promise<void> {
    const result = this.tail.then(async () => {
      if (this.failed) throw this.failed;
      await this.seed('manual');
    });
    this.tail = result.catch(() => undefined);
    await result;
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
  /** Evaluates any draw spec; the same mapping the fair-draw verifier uses. */
  evaluate(spec: DrawSpec): Promise<DrawValue> { return this.run((r) => evaluateSpec(spec, r)); }
}
