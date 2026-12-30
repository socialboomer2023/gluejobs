import { z } from 'zod';

/** Text that identifies a round or a purpose: the same safe class the ledger uses for ids, so it can never alter a hash. */
export const RNG_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;

export const DrawKinds = ['int', 'shuffle', 'weighted', 'bytes'] as const;
export type DrawKind = (typeof DrawKinds)[number];

/** One draw requested for a round. `drawSeq` makes the request idempotent within (roundId, purpose). */
export type DrawSpec =
  | { kind: 'int'; purpose: string; min: number; max: number }
  | { kind: 'shuffle'; purpose: string; n: number }
  | { kind: 'weighted'; purpose: string; weights: number[] }
  | { kind: 'bytes'; purpose: string; n: number };

export interface DrawRequest {
  roundId: string;
  drawSeq: number;
  spec: DrawSpec;
  /** `fair` draws are derived from the round's committed server seed and can be verified by the player afterwards. */
  mode?: 'standard' | 'fair';
}

/**
 * The value of a draw, by spec kind:
 * - int      -> number (an integer in [min, max])
 * - shuffle  -> number[] (a permutation of 0..n-1)
 * - weighted -> number (the chosen index into `weights`)
 * - bytes    -> string (lowercase hex)
 */
export type DrawValue = number | number[] | string;

export interface DrawResult {
  drawId: string;
  roundId: string;
  drawSeq: number;
  purpose: string;
  mode: 'standard' | 'fair';
  value: DrawValue;
  /** Position in the append-only draw log. */
  seq: number;
}

/** An entry of the draw log, for auditors: the draw, what was asked for, and the hash that puts it in the chain. */
export interface LoggedDraw extends DrawResult {
  spec: DrawSpec;
  hash: string;
  /** By the clock of the RNG service. `seq` gives the order without a clock. */
  createdAt: string;
}

/** The answer to the release of a round for drawing. */
export interface RoundRelease {
  roundId: string;
  /** The round had been put on hold, so that it could not be drawn before this release. */
  held: boolean;
  /** The last entry of the draw log before the release. A draw of the round with a `seq` up to this was made too early. */
  afterSeq: number;
  releasedAt: string;
}

/** The only way a game obtains its outcome. A live-studio provider can implement the same interface later. */
export interface ResultProvider {
  /**
   * The draw sequence number (`drawSeq`) of each spec is its occurrence number among the specs with the
   * same purpose in `specs` (the second `die` is drawSeq 1). Calling again with the same round and specs
   * is therefore idempotent and returns the already-logged results.
   */
  getResults(roundId: string, specs: DrawSpec[]): Promise<DrawResult[]>;
}

const safeInt = z
  .number()
  .int()
  .min(-Number.MAX_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER)
  .transform((v) => v + 0); // normalises -0 to 0
const id = z.string().regex(RNG_ID_RE);

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const MAX_WEIGHTS = 1_000;

/**
 * zod checks every element of an array even when `.max()` has already failed, and records an issue for each bad one. So the length
 * is checked first, on its own: `pipe` does not run the element checks when that has failed.
 */
const weightsSchema = z
  .unknown()
  .superRefine((v, ctx) => {
    if (Array.isArray(v) && v.length > MAX_WEIGHTS)
      ctx.addIssue({ code: 'too_big', type: 'array', maximum: MAX_WEIGHTS, inclusive: true, exact: false, message: `Array must contain at most ${MAX_WEIGHTS} element(s)` });
  })
  .pipe(z.array(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).min(1).max(MAX_WEIGHTS));

/** Every object is strict: unknown keys (e.g. player or bet data) are rejected, never silently stripped. */
const DrawSpecBase = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('int'), purpose: id, min: safeInt, max: safeInt }).strict(),
  z.object({ kind: z.literal('shuffle'), purpose: id, n: z.number().int().min(1).max(10_000) }).strict(),
  z.object({ kind: z.literal('weighted'), purpose: id, weights: weightsSchema }).strict(),
  z.object({ kind: z.literal('bytes'), purpose: id, n: z.number().int().min(1).max(1_024) }).strict(),
]);

const isSafeInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/**
 * Cross-field checks. zod v3 runs a ZodEffects refinement even when the inner schema is only "dirty"
 * (e.g. an `.int()` check failed), so every value is re-validated here and the refinement simply returns
 * when it is malformed: the base schema has already recorded the issue, and safeParse must never throw.
 */
export const DrawSpecSchema = DrawSpecBase.superRefine((spec, ctx) => {
  if (spec === null || typeof spec !== 'object') return;
  if (spec.kind === 'int') {
    if (!isSafeInt(spec.min) || !isSafeInt(spec.max)) return;
    const width = BigInt(spec.max) - BigInt(spec.min);
    if (width < 0n) ctx.addIssue({ code: 'custom', path: ['max'], message: 'max must be >= min' });
    else if (width > MAX_SAFE - 1n)
      ctx.addIssue({ code: 'custom', path: ['max'], message: 'max - min must not exceed MAX_SAFE_INTEGER - 1' });
  } else if (spec.kind === 'weighted') {
    const weights: unknown = spec.weights;
    if (!Array.isArray(weights) || weights.length > MAX_WEIGHTS || !weights.every(isSafeInt)) return;
    const sum = weights.reduce((a: bigint, w: number) => a + BigInt(w), 0n);
    if (sum > MAX_SAFE)
      ctx.addIssue({ code: 'custom', path: ['weights'], message: 'weights must sum to at most MAX_SAFE_INTEGER' });
  }
});

export const DrawRequestSchema = z
  .object({
    roundId: id,
    drawSeq: z.number().int().min(0).max(1_000_000),
    spec: DrawSpecSchema,
    mode: z.enum(['standard', 'fair']).optional(),
  })
  .strict();

// Compile-time sync check: the hand-written types and the zod schemas must be mutually assignable.
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _specInSync: Equal<z.infer<typeof DrawSpecSchema>, DrawSpec> = true;
const _requestInSync: Equal<z.infer<typeof DrawRequestSchema>, DrawRequest> = true;
void _specInSync;
void _requestInSync;

/** An integer from `min` to `max`, both included. -0 is not one: the service never sends it. */
const isIntIn = (v: unknown, min: number, max: number): v is number => Number.isSafeInteger(v) && !Object.is(v, -0) && (v as number) >= min && (v as number) <= max;

/**
 * Whether `value` is a possible outcome of `spec`, which must be a valid spec (DrawSpecSchema):
 * - int: an integer in [min, max]
 * - shuffle: an array holding each of 0..n-1 exactly once
 * - weighted: an index into `weights`
 * - bytes: exactly 2n lowercase hex digits
 */
export function validateDrawValue(spec: DrawSpec, value: unknown): boolean {
  switch (spec.kind) {
    case 'int':
      return isIntIn(value, spec.min, spec.max);
    case 'shuffle': {
      if (!Array.isArray(value) || value.length !== spec.n) return false;
      const seen = new Set<unknown>();
      for (const v of value) {
        if (!isIntIn(v, 0, spec.n - 1) || seen.has(v)) return false;
        seen.add(v);
      }
      return true; // n different values, all from 0..n-1: each exactly once
    }
    case 'weighted':
      return isIntIn(value, 0, spec.weights.length - 1);
    case 'bytes':
      return typeof value === 'string' && value.length === 2 * spec.n && !/[^0-9a-f]/.test(value);
    default:
      return false;
  }
}
