import { describe, expect, it } from 'vitest';
import { RngEngine } from './engine';
import { chiSquareCritical, monobitLimit, onesFraction, serialCorrelation, serialCorrelationLimit, simulateRtp, uniformityTest } from './stats';
import { DeterministicSeedSource } from './testing';

const engine = (label: string) => RngEngine.create({ seedSource: new DeterministicSeedSource(label), reseedEveryOps: 500 });

describe('chi-square helpers', () => {
  it('approximates known critical values at p = 0.001', () => {
    expect(chiSquareCritical(9)).toBeGreaterThan(26.5); // exact 27.88
    expect(chiSquareCritical(9)).toBeLessThan(29.5);
    expect(chiSquareCritical(36)).toBeGreaterThan(65); // exact 67.99
    expect(chiSquareCritical(36)).toBeLessThan(70);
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
  });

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
});
