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

/**
 * The service's random number generator: one HMAC-DRBG, reseeded from the SeedSource on a schedule, with all operations
 * run strictly one at a time. If a reseed fails the engine stays unusable and rethrows: it never falls back to weaker
 * randomness. Draw methods take only ranges and sizes; nothing here ever sees bet or player data.
 */
export class RngEngine {
  private drbg!: HmacDrbg;
  private opsSinceReseed = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private failed: Error | undefined;

  private constructor(private readonly opts: Required<Pick<EngineOptions, 'seedSource' | 'reseedEveryOps'>> & EngineOptions) {}

  static async create(options: EngineOptions): Promise<RngEngine> {
    const reseedEveryOps = options.reseedEveryOps ?? 1000;
    if (!Number.isInteger(reseedEveryOps) || reseedEveryOps < 1) throw new Error('reseedEveryOps must be a positive integer');
    const engine = new RngEngine({ ...options, reseedEveryOps });
    await engine.seed('init');
    return engine;
  }

  private async seed(reason: ReseedEvent['reason']): Promise<void> {
    const material = await this.opts.seedSource.getSeed(SEED_BYTES);
    if (this.drbg === undefined) {
      this.drbg = new HmacDrbg(material, Buffer.from(this.opts.personalization ?? 'gp-rng'));
    } else {
      this.drbg.reseed(material);
    }
    this.opsSinceReseed = 0;
    await this.opts.onReseed?.({ reason, commitment: createHash('sha256').update(material).digest('hex') });
  }

  private readonly read: ByteSource = (n) => {
    if (n <= MAX_BYTES_PER_REQUEST) return this.drbg.generate(n);
    const parts: Buffer[] = [];
    for (let left = n; left > 0; left -= MAX_BYTES_PER_REQUEST) parts.push(this.drbg.generate(Math.min(left, MAX_BYTES_PER_REQUEST)));
    return Buffer.concat(parts);
  };

  /** Runs one draw operation exclusively, reseeding first when the schedule says so. */
  private run<T>(op: (read: ByteSource) => T): Promise<T> {
    const result = this.tail.then(async () => {
      if (this.failed) throw this.failed;
      try {
        if (this.opsSinceReseed >= this.opts.reseedEveryOps) await this.seed('schedule');
      } catch (e) {
        this.failed = e instanceof Error ? e : new Error(String(e));
        throw this.failed;
      }
      this.opsSinceReseed += 1;
      return op(this.read);
    });
    this.tail = result.catch(() => undefined);
    return result;
  }

  async reseed(): Promise<void> {
    await (this.tail = this.tail.then(async () => {
      if (this.failed) throw this.failed;
      try {
        await this.seed('manual');
      } catch (e) {
        this.failed = e instanceof Error ? e : new Error(String(e));
        throw this.failed;
      }
    }));
  }

  below(bound: number): Promise<number> { return this.run((r) => uniformBelow(bound, r)); }
  int(min: number, max: number): Promise<number> { return this.run((r) => drawInt(min, max, r)); }
  shuffle(n: number): Promise<number[]> { return this.run((r) => shuffle(n, r)); }
  weighted(weights: number[]): Promise<number> { return this.run((r) => weightedIndex(weights, r)); }
  bytes(n: number): Promise<Buffer> { return this.run((r) => Buffer.from(bytesOf(n, r))); }
  /** Evaluates any draw spec; the same mapping the fair-draw verifier uses. */
  evaluate(spec: DrawSpec): Promise<DrawValue> { return this.run((r) => evaluateSpec(spec, r)); }
}
