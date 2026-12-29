/** Returns exactly n fresh random bytes. */
export type ByteSource = (n: number) => Uint8Array;

/** A legitimate source rejects each sample with probability < 1/2, so 128 in a row has probability < 2^-128: the source is broken. */
export const MAX_CONSECUTIVE_REJECTIONS = 128;
const MAX_ITEMS = 100_000;

/** Reads n bytes and enforces the ByteSource contract: a Uint8Array of exactly n bytes. */
function readExact(read: ByteSource, n: number): Uint8Array {
  const out: unknown = read(n);
  if (!(out instanceof Uint8Array) || out.length !== n) throw new Error('byte source contract violated: expected n bytes');
  return out;
}

const isBound = (n: number): boolean => Number.isSafeInteger(n) && n >= 1;

/**
 * Uniform integer in [0, bound) by mask-and-reject: take the smallest number of bits that covers bound-1, discard any
 * value at or above bound, and draw again. Unlike `value % bound` this has no modulo bias; fewer than two draws are needed
 * on average.
 */
export function uniformBelow(bound: number, read: ByteSource): number {
  if (!isBound(bound)) throw new RangeError(`bound must be a positive safe integer, got ${bound}`);
  if (bound === 1) return 0;
  const bits = (BigInt(bound) - 1n).toString(2).length;
  const nBytes = Math.ceil(bits / 8);
  const mask = (1n << BigInt(bits)) - 1n;
  const limit = BigInt(bound);
  for (let rejected = 0; rejected < MAX_CONSECUTIVE_REJECTIONS; rejected++) {
    let x = 0n;
    for (const b of readExact(read, nBytes)) x = (x << 8n) | BigInt(b);
    x &= mask;
    if (x < limit) return Number(x);
  }
  throw new Error('byte source produced too many rejected samples; the source is broken');
}

/** Uniform integer in [min, max], both inclusive. */
export function drawInt(min: number, max: number, read: ByteSource): number {
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max) throw new RangeError(`invalid range [${min}, ${max}]`);
  const range = BigInt(max) - BigInt(min) + 1n;
  if (range > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('range too large');
  return min + uniformBelow(Number(range), read);
}

/** A uniformly random permutation of 0..n-1 (Fisher-Yates, from the top down). */
export function shuffle(n: number, read: ByteSource): number[] {
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_ITEMS) throw new RangeError(`n must be an integer in 1..${MAX_ITEMS}, got ${n}`);
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = uniformBelow(i + 1, read);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Index chosen with probability weight[i] / sum(weights). Weights are positive integers, so there is no float rounding. */
export function weightedIndex(weights: number[], read: ByteSource): number {
  if (weights.length === 0) throw new RangeError('weights must not be empty');
  if (weights.length > MAX_ITEMS) throw new RangeError(`at most ${MAX_ITEMS} weights are supported`);
  let total = 0;
  for (const w of weights) {
    if (!isBound(w)) throw new RangeError(`weights must be positive safe integers, got ${w}`);
    total += w;
    if (!Number.isSafeInteger(total)) throw new RangeError('total weight too large');
  }
  let r = uniformBelow(total, read);
  for (let i = 0; i < weights.length; i++) {
    if (r < weights[i]!) return i;
    r -= weights[i]!;
  }
  throw new Error('unreachable: r is below the total weight');
}

/** n random bytes, as a copy: the source may reuse its buffer. */
export function bytesOf(n: number, read: ByteSource): Uint8Array {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError(`n must be a positive integer, got ${n}`);
  return Uint8Array.from(readExact(read, n));
}
