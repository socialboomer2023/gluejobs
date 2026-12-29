import { describe, expect, it } from 'vitest';
import { minPassed, minProportion, proportionDecision, twoStageProportion } from './nist80022-proportion';
import { frequencyTest } from './nist80022';
import { RngEngine } from './engine';
import { DeterministicSeedSource } from './testing';

describe('limits', () => {
  it('match the numbers of the slow test', () => {
    expect(minProportion(100)).toBeCloseTo(0.9602, 4);
    expect(minPassed(100)).toBe(97);
    expect(minProportion(1000)).toBeCloseTo(0.98056, 5);
    expect(minPassed(1000)).toBe(981);
    expect(minPassed(20)).toBe(19);
  });
});

describe('proportionDecision', () => {
  it.each([
    [{ stage1Passes: true }, true],
    [{ stage1Passes: true, stage2Passes: false }, true],
    [{ stage1Passes: false }, false],
    [{ stage1Passes: false, stage2Passes: false }, false],
    [{ stage1Passes: false, stage2Passes: true }, true],
  ])('%j -> %s', (input, expected) => expect(proportionDecision(input)).toBe(expected));
});

/** Frequency-test p-values of `n` sequences of 20,000 bits from the real engine; a bit is 1 when its byte < threshold. */
async function pValues(label: string, n: number, threshold: number): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource(`${label}:${i}`) });
    const bytes = await e.bytes(20_000);
    const bits = new Uint8Array(20_000);
    for (let k = 0; k < bits.length; k++) bits[k] = bytes[k]! < threshold ? 1 : 0;
    out.push(frequencyTest(bits).pValue);
  }
  return out;
}

describe('two-stage rule on reduced samples (20 sequences, then 100)', () => {
  it('a 55%-ones generator fails stage 1 and stage 2, so the proportion fails', async () => {
    const r = await twoStageProportion(await pValues('neg:s1', 20, 141), () => pValues('neg:s2', 100, 141));
    expect(r.stage1Passed).toBeLessThan(19);
    expect(r.stage2Passed).toBeLessThan(minPassed(100));
    expect(r.ok).toBe(false);
  });

  it('a correct generator passes, and stage 2 is not needed when stage 1 passes', async () => {
    let called = false;
    const r = await twoStageProportion(await pValues('pos:s1', 20, 128), async () => { called = true; return []; });
    expect(r.ok).toBe(true);
    expect(called).toBe(false);
  });

  it('a correct generator that misses stage 1 is rescued by stage 2', async () => {
    const stage1 = [...(await pValues('pos:s1', 18, 128)), 0.0001, 0.0002]; // forced: 18 of 20 pass
    const r = await twoStageProportion(stage1, () => pValues('pos:s2', 100, 128));
    expect(r.stage1Passed).toBe(18);
    expect(r.ok).toBe(true);
  });
});
