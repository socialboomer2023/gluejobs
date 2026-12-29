/**
 * Statistical checks used in CI. They support, but do not replace, third-party RNG certification.
 * All thresholds are fixed (p = 0.001, i.e. a correct generator fails about 1 run in 1000) and every test that uses
 * them runs from a deterministic seed, so a green run stays green.
 */

/** Pearson chi-square statistic. */
export function chiSquare(observed: number[], expected: number[]): number {
  if (observed.length !== expected.length || observed.length === 0) throw new Error('length mismatch');
  let x = 0;
  for (let i = 0; i < observed.length; i++) x += (observed[i]! - expected[i]!) ** 2 / expected[i]!;
  return x;
}

/** Critical value at p = 0.001 (z = 3.0902) by the Wilson-Hilferty approximation; accurate to about 1% for df >= 3. */
export function chiSquareCritical(df: number, z = 3.0902): number {
  if (!Number.isInteger(df) || df < 1) throw new Error('df must be a positive integer');
  const a = 2 / (9 * df);
  return df * (1 - a + z * Math.sqrt(a)) ** 3;
}

/** Uniformity of counts over equally likely cells. */
export function uniformityTest(counts: number[]): { statistic: number; critical: number; pass: boolean } {
  const total = counts.reduce((a, b) => a + b, 0);
  const expected = counts.map(() => total / counts.length);
  const statistic = chiSquare(counts, expected);
  const critical = chiSquareCritical(counts.length - 1);
  return { statistic, critical, pass: statistic < critical };
}

/** Lag-1 serial correlation of a series; for independent values it is about N(0, 1/n). */
export function serialCorrelation(values: number[]): number {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    den += (values[i]! - mean) ** 2;
    if (i + 1 < n) num += (values[i]! - mean) * (values[i + 1]! - mean);
  }
  return num / den;
}

export const serialCorrelationLimit = (n: number): number => 4 / Math.sqrt(n);

/** Fraction of one-bits in a byte string (monobit test); for random data it is about N(0.5, 0.25/bits). */
export function onesFraction(bytes: Uint8Array): number {
  let ones = 0;
  for (const b of bytes) for (let i = 0; i < 8; i++) ones += (b >> i) & 1;
  return ones / (bytes.length * 8);
}

export const monobitLimit = (bits: number): number => 4 * Math.sqrt(0.25 / bits);

/** Long-run return to player of a game: mean payout per unit staked with its standard error. */
export async function simulateRtp(playOnce: () => Promise<number> | number, rounds: number): Promise<{ rtp: number; stdError: number }> {
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < rounds; i++) {
    const r = await playOnce();
    sum += r;
    sumSq += r * r;
  }
  const mean = sum / rounds;
  const variance = Math.max(0, sumSq / rounds - mean * mean);
  return { rtp: mean, stdError: Math.sqrt(variance / rounds) };
}
