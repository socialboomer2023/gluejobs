/**
 * The SP 800-22 battery over 100 independent seeds, judged like NIST does (section 4.2), with a two-stage proportion rule.
 * Takes about 15 minutes; not part of `npm test`. Run it with `npm run test:slow`.
 *
 * The rules:
 * - Seeds: labels `<set>-<stream>-0` to `-99`; the set is `sp800-22-a`, or what SEED_SET says.
 * - Stage 1, proportion: at least 0.99 - 3 * sqrt(0.99 * 0.01 / 100) = 0.9602 of the 100 sequences pass, in practice 97.
 * - Stage 2, only for a proportion below that limit: NIST asks for a further independent sample. The same test on the same stream
 *   is repeated on 1000 fresh seeds (labels `stage2:<stream>:<test>:<i>`, same stream length), which must reach
 *   0.99 - 3 * sqrt(0.99 * 0.01 / 1000) = 0.98056, so 981 of 1000. The proportion is accepted iff stage 1 or stage 2 passes.
 *   Every stage 2 is logged with its counts. Nothing is kept between the stages except the p-values.
 * - Uniformity: chi-square of the 100 p-values over 10 bins, p >= 0.0001 (unchanged).
 *
 * False failures of a correct generator (exact binomial numbers): stage 1 misses with 1.84% per proportion, so with 43% somewhere
 * among 30; stage 2 then misses with 0.33%. Both: 0.006% per proportion, 0.18% per run. The 30 uniformity checks add 0.3 to 0.4%.
 * In total a new set of seeds is red by chance in about 0.5% of runs. (The default seeds always give the same result.)
 *
 * WHAT THIS DOES NOT DETECT: small deviations. A proportion is accepted if EITHER stage passes, and stage 1 has only 100 sequences:
 * with a true pass rate of 0.96 instead of 0.99 it passes in 43% of the runs, with 0.98 in 86% (93% with stage 2). So one test
 * that is off by that much is more likely than not, or nearly so, to go unnoticed. The battery finds gross defects, which push
 * pass rates far down or affect many tests at once. Laboratories use much larger samples. The table is in section 3.4 of the
 * validation report. Fast negative controls of the rule are in nist80022-proportion.test.ts.
 *
 * History: the first run with the single-stage rule had the longest-run test of the `int` stream at 96 of 100 (red, no defect);
 * see docs/validation/rng-validation-report.md.
 */
import { describe, expect, it } from 'vitest';
import { BATTERY_STEPS } from './nist80022';
import { minPassed, twoStageProportion } from './nist80022-proportion';
import { STREAMS } from './nist80022-streams';
import { igamc } from './special';

const SEQUENCES = 100;
const SEED_SET = process.env.SEED_SET ?? 'sp800-22-a';
const STAGE2_SEQUENCES = 1000;
const MIN_UNIFORMITY = 0.0001;

function uniformity(pValues: number[]): number {
  const bins = new Array<number>(10).fill(0);
  for (const p of pValues) bins[Math.min(9, Math.floor(p * 10))]!++;
  const expected = pValues.length / 10;
  return igamc(9 / 2, bins.reduce((sum, c) => sum + (c - expected) ** 2 / expected, 0) / 2);
}

describe(`SP 800-22 battery, ${SEQUENCES} seeds of set ${SEED_SET}`, () => {
  it.each([
    ['bytes', 1_000_000],
    ['int', 1_000_000],
    ['shuffle', 2 ** 18], // shorter: a million bits take 17 s per seed
  ] as const)('%s, %i bits per seed', async (stream, nBits) => {
    const pValues = new Map<string, number[]>();
    const stepOf = new Map<string, number>();
    for (let i = 0; i < SEQUENCES; i++) {
      const bits = await STREAMS[stream](`${SEED_SET}-${stream}-${i}`, nBits);
      BATTERY_STEPS.forEach((step, k) => {
        for (const r of step(bits)) {
          pValues.set(r.name, [...(pValues.get(r.name) ?? []), r.pValue]);
          stepOf.set(r.name, k);
        }
      });
    }
    expect(pValues.size).toBe(10);
    const summary = [];
    for (const [name, ps] of pValues) {
      const passed = ps.filter((p) => p >= 0.01).length;
      const u = uniformity(ps);
      const outcome = await twoStageProportion(ps, async () => {
        const out: number[] = [];
        for (let i = 0; i < STAGE2_SEQUENCES; i++) {
          const bits = await STREAMS[stream](`stage2:${stream}:${name}:${i}`, nBits);
          out.push(BATTERY_STEPS[stepOf.get(name)!]!(bits).find((r) => r.name === name)!.pValue);
        }
        return out;
      });
      if (outcome.stage2Sequences !== undefined) {
        console.info(`STAGE 2 TRIGGERED: ${stream} / ${name}: stage 1 ${outcome.stage1Passed} of ${SEQUENCES} (needed ${minPassed(SEQUENCES)}); `
          + `stage 2 ${outcome.stage2Passed} of ${outcome.stage2Sequences} (needed ${minPassed(outcome.stage2Sequences)}) -> ${outcome.ok ? 'accepted' : 'REJECTED'}`);
      }
      summary.push({ name, passed, u, ok: outcome.ok && u >= MIN_UNIFORMITY, stage2: outcome.stage2Passed });
    }
    console.log([`${SEED_SET} ${stream}, ${nBits} bits: test | passed of ${SEQUENCES} | uniformity p`,
      ...summary.map((s) => `${s.name} | ${s.passed}${s.stage2 === undefined ? '' : ` (stage 2: ${s.stage2} of ${STAGE2_SEQUENCES})`} | ${s.u.toFixed(6)}${s.ok ? '' : ' | OUTSIDE THE LIMITS'}`)].join('\n'));
    expect(summary.filter((s) => !s.ok)).toEqual([]);
  }, 3_600_000);
});
