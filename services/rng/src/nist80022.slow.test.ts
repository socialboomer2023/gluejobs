/**
 * The SP 800-22 battery over 100 independent seeds, judged like NIST does (section 4.2). Takes about 15 minutes; not part of
 * `npm test`. Run it with `npm run test:slow`.
 *
 * The rules below were fixed before the first run:
 * - Seeds: labels `<set>-<stream>-0` to `-99`; the set is `sp800-22-a`, or what SEED_SET says.
 * - Proportion: at least 0.99 - 3 * sqrt(0.99 * 0.01 / 100) = 0.9602 of the 100 sequences pass, in practice 97.
 * - Uniformity: chi-square of the 100 p-values over 10 bins, p >= 0.0001.
 *
 * A perfect generator has 4 or more failures in 100 with probability 1.8%, so among the 30 proportions checked here one below
 * the limit is not rare (about 4 runs in 10). The answer to that is never to change the limit or the default seeds, but to
 * repeat the run with another seed set and to report both. A defect of the generator shows up again, chance does not.
 *
 * Known result: with the default set the longest-run test passes for only 96 of 100 seeds of the `int` stream, so this run is
 * red. It is left that way on purpose; the repetitions (1000 new seeds: 995 passed) are in docs/validation/rng-validation-report.md.
 */
import { describe, expect, it } from 'vitest';
import { battery } from './nist80022';
import { STREAMS } from './nist80022-streams';
import { igamc } from './special';

const SEQUENCES = 100;
const SEED_SET = process.env.SEED_SET ?? 'sp800-22-a';
const MIN_PROPORTION = 0.99 - 3 * Math.sqrt((0.99 * 0.01) / SEQUENCES);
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
    for (let i = 0; i < SEQUENCES; i++) {
      for (const r of battery(await STREAMS[stream](`${SEED_SET}-${stream}-${i}`, nBits))) {
        pValues.set(r.name, [...(pValues.get(r.name) ?? []), r.pValue]);
      }
    }
    expect(pValues.size).toBe(10);
    const summary = [...pValues].map(([name, ps]) => {
      const passed = ps.filter((p) => p >= 0.01).length;
      const u = uniformity(ps);
      return { name, passed, u, ok: passed / SEQUENCES >= MIN_PROPORTION && u >= MIN_UNIFORMITY };
    });
    console.log([`${SEED_SET} ${stream}, ${nBits} bits: test | passed of ${SEQUENCES} | uniformity p`,
      ...summary.map((s) => `${s.name} | ${s.passed} | ${s.u.toFixed(6)}${s.ok ? '' : ' | OUTSIDE THE LIMITS'}`)].join('\n'));
    expect(summary.filter((s) => !s.ok)).toEqual([]);
  }, 3_600_000);
});
