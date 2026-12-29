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

export type DrawValue = number | number[] | string; // int | shuffle/weighted index list | bytes as hex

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

/** The only way a game obtains its outcome. A live-studio provider can implement the same interface later. */
export interface ResultProvider {
  getResults(roundId: string, specs: DrawSpec[]): Promise<DrawResult[]>;
}

const safeInt = z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const id = z.string().regex(RNG_ID_RE);

export const DrawSpecSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('int'), purpose: id, min: safeInt, max: safeInt }),
  z.object({ kind: z.literal('shuffle'), purpose: id, n: z.number().int().min(1).max(10_000) }),
  z.object({ kind: z.literal('weighted'), purpose: id, weights: z.array(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).min(1).max(1_000) }),
  z.object({ kind: z.literal('bytes'), purpose: id, n: z.number().int().min(1).max(1_024) }),
]);

export const DrawRequestSchema = z.object({
  roundId: id,
  drawSeq: z.number().int().min(0).max(1_000_000),
  spec: DrawSpecSchema,
  mode: z.enum(['standard', 'fair']).optional(),
});
