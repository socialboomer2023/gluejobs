import { igamc } from './special';

/**
 * Statistical checks used in CI. They support, but do not replace, third-party RNG certification.
 *
 * All thresholds are fixed and every test that uses them runs from a deterministic seed, so a green run stays green. When a
 * seed or a sample size changes, a correct generator can still fail:
 * - each chi-square test with probability 0.001 (P_VALUE). stats.test.ts makes 10 of them on the generator, so about 1% of
 *   all changes turn one red;
 * - each 4-sigma limit (serial correlation, monobit) with probability 6.3e-5.
 *
 * What these checks cannot see: a tiny modulo bias from reducing a wide random word (32 bits modulo 37 is off by about 1e-8,
 * far below the resolution of any feasible sample). That is excluded by the exhaustive enumeration tests in sampling.test.ts.
 */
export const P_VALUE = 0.001;

/** Below this expected count per cell the chi-square distribution is not a valid approximation. */
const MIN_EXPECTED_COUNT = 5;

/** Pearson chi-square statistic. */
export function chiSquare(observed: number[], expected: number[]): number {
  if (observed.length !== expected.length || observed.length === 0) throw new Error('length mismatch');
  let x = 0;
  for (let i = 0; i < observed.length; i++) x += (observed[i]! - expected[i]!) ** 2 / expected[i]!;
  return x;
}

const requireDf = (df: number): void => {
  if (!Number.isInteger(df) || df < 1) throw new Error('df must be a positive integer');
};

/** Probability that a chi-square variable with df degrees of freedom is at least `statistic`. */
export function chiSquarePValue(statistic: number, df: number): number {
  requireDf(df);
  return igamc(df / 2, statistic / 2);
}

/** The value that a chi-square variable with df degrees of freedom exceeds with probability P_VALUE (by bisection). */
export function chiSquareCritical(df: number): number {
  requireDf(df);
  let lo = 0;
  let hi = 2 * df + 20;
  while (chiSquarePValue(hi, df) > P_VALUE) hi *= 2;
  for (let mid = (lo + hi) / 2; hi - lo > 1e-12 * hi; mid = (lo + hi) / 2) {
    if (chiSquarePValue(mid, df) > P_VALUE) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Uniformity of counts over equally likely cells. Throws when the expected count per cell is below 5. */
export function uniformityTest(counts: number[]): { statistic: number; critical: number; pValue: number; pass: boolean } {
  const perCell = counts.reduce((a, b) => a + b, 0) / counts.length;
  if (!(perCell >= MIN_EXPECTED_COUNT)) throw new Error(`the chi-square test needs an expected count of at least ${MIN_EXPECTED_COUNT} per cell, got ${perCell}`);
  const df = counts.length - 1;
  const statistic = chiSquare(counts, counts.map(() => perCell));
  const critical = chiSquareCritical(df);
  return { statistic, critical, pValue: chiSquarePValue(statistic, df), pass: statistic < critical };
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
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error(`rounds must be a positive integer, got ${rounds}`);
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
