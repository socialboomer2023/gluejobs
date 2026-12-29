/**
 * The proportion rule of NIST SP 800-22 section 4.2.1 and its two-stage use (section 4.2.1 asks for a further independent
 * sample when a proportion falls outside the interval).
 */

/** The expected proportion of passing sequences, 1 - alpha. */
export const P_HAT = 0.99;

/** The lower limit p_hat - 3 sigma of the proportion of m sequences, sigma = sqrt(p_hat (1 - p_hat) / m). */
export function minProportion(m: number): number {
  return P_HAT - 3 * Math.sqrt((P_HAT * (1 - P_HAT)) / m);
}

/** The smallest number of passing sequences out of m that is within the limit. */
export function minPassed(m: number): number {
  // the small epsilon keeps floating point noise from moving an exact integer limit
  return Math.ceil(m * minProportion(m) - 1e-9);
}

/** The proportion is accepted iff stage 1 accepts it, or else stage 2 (run only after a failed stage 1) does. */
export function proportionDecision(r: { stage1Passes: boolean; stage2Passes?: boolean }): boolean {
  return r.stage1Passes || r.stage2Passes === true;
}

export interface TwoStageOutcome {
  ok: boolean;
  stage1Passed: number;
  stage2Passed?: number;
  stage2Sequences?: number;
}

/**
 * Stage 1: `stage1P` (one p-value per sequence). If fewer than minPassed pass, stage 2: `stage2P()` yields the p-values of
 * `m2` fresh independent sequences, judged with the limit for m2.
 */
export async function twoStageProportion(
  stage1P: number[], stage2P: () => Promise<number[]>, alpha = 0.01,
): Promise<TwoStageOutcome> {
  const stage1Passed = stage1P.filter((p) => p >= alpha).length;
  const stage1Passes = stage1Passed >= minPassed(stage1P.length);
  if (stage1Passes) return { ok: proportionDecision({ stage1Passes }), stage1Passed };
  const ps = await stage2P();
  const stage2Passed = ps.filter((p) => p >= alpha).length;
  const stage2Passes = stage2Passed >= minPassed(ps.length);
  return { ok: proportionDecision({ stage1Passes, stage2Passes }), stage1Passed, stage2Passed, stage2Sequences: ps.length };
}
