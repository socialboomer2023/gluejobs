import { describe, expect, it } from 'vitest';
import { RngEngine } from './engine';
import { chiSquareCritical, chiSquarePValue, monobitLimit, onesFraction, serialCorrelation, serialCorrelationLimit, simulateRtp, uniformityTest } from './stats';
import { DeterministicSeedSource } from './testing';

const engine = (label: string) => RngEngine.create({ seedSource: new DeterministicSeedSource(label), reseedEveryOps: 500 });

/** scipy.stats.chi2.ppf(0.999, df), printed by ../test-vectors/gen_special_functions.py. */
const CRITICAL: Array<[df: number, value: number]> = [
  [1, 10.827566170662733], [2, 13.815510557964274], [3, 16.26623619623813], [4, 18.46682695290317], [5, 20.515005652432873],
  [9, 27.877164871256568], [23, 49.7282324664315], [36, 67.98516762602424], [99, 148.23035916510173], [199, 266.38589537626206],
  [255, 330.51974363400586], [500, 603.4460057951776], [1000, 1143.9170926196791], [1500, 1674.9736208470572], [2000, 2201.156196586629],
];

describe('chi-square helpers', () => {
  it.each(CRITICAL)('critical value for %s degrees of freedom equals SciPy', (df, want) => {
    expect(Math.abs(chiSquareCritical(df) - want) / want).toBeLessThan(1e-9);
    expect(chiSquarePValue(want, df)).toBeCloseTo(0.001, 9);
  });

  it('reports the p-value and passes exactly when it is above 0.001', () => {
    const even = uniformityTest([100, 100, 100]);
    expect(even).toMatchObject({ statistic: 0, pValue: 1, pass: true });
    const skewed = uniformityTest([150, 100, 50]); // chi-square 50, df 2: p = exp(-25)
    expect(skewed.pValue / Math.exp(-25)).toBeCloseTo(1, 9);
    expect(skewed.pass).toBe(false);
  });

  it('refuses inputs for which the chi-square distribution does not hold', () => {
    expect(() => uniformityTest([0, 0, 0])).toThrow(/expected count/);
    expect(() => uniformityTest([5, 5, 4])).toThrow(/expected count/);
    expect(() => uniformityTest([5, 6, 4])).not.toThrow();
    expect(() => uniformityTest([])).toThrow();
    expect(() => uniformityTest([100])).toThrow(/df/);
    expect(() => uniformityTest([100, NaN])).toThrow();
    for (const df of [0, -1, 1.5, NaN]) expect(() => chiSquareCritical(df)).toThrow(/df/);
  });
});

describe('RNG statistical quality (deterministic seeds)', () => {
  it('draws 0..36 uniformly (roulette wheel)', async () => {
    const e = await engine('roulette');
    const counts = new Array(37).fill(0);
    for (let i = 0; i < 74_000; i++) counts[await e.int(0, 36)]++;
    const t = uniformityTest(counts);
    expect(t.pass, `chi2 ${t.statistic} vs ${t.critical}`).toBe(true);
  });

  it('draws die faces uniformly and without lag-1 correlation', async () => {
    const e = await engine('dice');
    const values: number[] = [];
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 60_000; i++) {
      const v = await e.int(1, 6);
      values.push(v);
      counts[v - 1]++;
    }
    expect(uniformityTest(counts).pass).toBe(true);
    expect(Math.abs(serialCorrelation(values))).toBeLessThan(serialCorrelationLimit(values.length));
  });

  it('shuffles all 24 orderings of 4 cards equally often and every card in every position equally often', async () => {
    const e = await engine('shuffle');
    const perms = new Map<string, number>();
    const position = Array.from({ length: 5 }, () => new Array(5).fill(0));
    for (let i = 0; i < 48_000; i++) {
      const p = await e.shuffle(4);
      perms.set(p.join(','), (perms.get(p.join(',')) ?? 0) + 1);
    }
    expect(perms.size).toBe(24);
    expect(uniformityTest([...perms.values()]).pass).toBe(true);
    for (let i = 0; i < 50_000; i++) {
      const p = await e.shuffle(5);
      p.forEach((card, pos) => position[pos]![card]++);
    }
    for (const row of position) expect(uniformityTest(row).pass).toBe(true);
  }, 60_000);

  it('picks weighted outcomes in proportion to their weights', async () => {
    const e = await engine('weights');
    const weights = [1, 3, 6];
    const counts = [0, 0, 0];
    for (let i = 0; i < 50_000; i++) counts[await e.weighted(weights)]++;
    const expected = weights.map((w) => (w / 10) * 50_000);
    const x = counts.reduce((a, c, i) => a + (c - expected[i]!) ** 2 / expected[i]!, 0);
    expect(x).toBeLessThan(chiSquareCritical(2));
  });

  it('produces raw bytes with balanced bits', async () => {
    const e = await engine('bits');
    const data = await e.bytes(60_000);
    expect(Math.abs(onesFraction(data) - 0.5)).toBeLessThan(monobitLimit(data.length * 8));
  });

  it('keeps the quality after many reseeds', async () => {
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource('reseed'), reseedEveryOps: 7 });
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 40_000; i++) counts[await e.int(0, 9)]++;
    expect(uniformityTest(counts).pass).toBe(true);
  });
});

describe('the harness has power: it rejects broken generators', () => {
  it('flags the classic modulo-bias mistake', async () => {
    const e = await engine('control');
    const counts = new Array(200).fill(0);
    for (let i = 0; i < 100_000; i++) counts[(await e.bytes(1))[0]! % 200]++; // values 0..55 occur twice as often
    expect(uniformityTest(counts).pass).toBe(false);
  });

  it('flags a constant-stride generator by serial correlation', () => {
    const values = Array.from({ length: 10_000 }, (_, i) => i % 100);
    expect(Math.abs(serialCorrelation(values))).toBeGreaterThan(serialCorrelationLimit(values.length));
  });

  it('flags biased bits', () => {
    expect(Math.abs(onesFraction(new Uint8Array(1000).fill(0xfe)) - 0.5)).toBeGreaterThan(monobitLimit(8000));
  });
});

describe('simulateRtp', () => {
  it('recovers the return of a simple game within sampling error', async () => {
    const e = await engine('rtp');
    // pays 1.9x on a fair coin flip: RTP 0.95
    const { rtp, stdError } = await simulateRtp(async () => ((await e.int(0, 1)) === 1 ? 1.9 : 0), 40_000);
    expect(Math.abs(rtp - 0.95)).toBeLessThan(4 * stdError);
  });

  it('refuses to simulate less than one round', async () => {
    for (const rounds of [0, -1, 1.5, NaN]) await expect(simulateRtp(() => 1, rounds)).rejects.toThrow(/rounds/);
  });
});
