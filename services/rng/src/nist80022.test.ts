/**
 * The battery is checked in three ways: against the worked examples of NIST SP 800-22 Rev. 1a, against an independent
 * NumPy/SciPy implementation (../test-vectors/gen_sp800_22_reference.py, which prints every expected value below), and with
 * sequences that must fail. Only then is it applied to the generator. Long runs over 100 seeds: nist80022.*.slow.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  approximateEntropyTest, battery, bitsFromBytes, blockFrequencyTest, cumulativeSumsTest, dftModuli, frequencyTest,
  longestRunTest, runsTest, serialTest, spectralTest, type TestResult,
} from './nist80022';
import { STREAMS } from './nist80022-streams';

const bits = (s: string): Uint8Array => Uint8Array.from(s, Number);
const digits = (value: bigint, n: number): Uint8Array => bits(value.toString(2).slice(0, n));

/** Sum of the series 1/q(1) + p(2)/(q(1)q(2)) + ... as an exact fraction [numerator, denominator], by binary splitting. */
function series(p: (k: bigint) => bigint, q: (k: bigint) => bigint, lo: bigint, hi: bigint): { p: bigint; q: bigint; t: bigint } {
  if (hi - lo === 1n) return { p: p(lo), q: q(lo), t: p(lo) };
  const mid = (lo + hi) / 2n;
  const a = series(p, q, lo, mid);
  const b = series(p, q, mid, hi);
  return { p: a.p * b.p, q: a.q * b.q, t: a.t * b.q + a.p * b.t };
}

/** The first n binary digits of e, including the two before the binary point. */
function eDigits(n: number): Uint8Array {
  let terms = 1;
  for (let log2 = 0; log2 < n + 64; terms++) log2 += Math.log2(terms);
  const s = series(() => 1n, (k) => k, 1n, BigInt(terms)); // 1/1! + 1/2! + ...
  return digits(((s.q + s.t) << BigInt(n)) / s.q, n);
}

const PI_100 = '1100100100001111110110101010001000100001011010001100001000110100110001001100011001100010100010111000';
const RUN_128 = '11001100000101010110110001001100111000000000001001001101010100010001001111010110100000001101011111001100111001101101100010110010';

type Case = [name: string, result: () => TestResult, expected: number];
const small: Case[] = [
  ['frequency, n = 10', () => frequencyTest(bits('1011010101')), 0.5270892568655381],
  ['block frequency, n = 10', () => blockFrequencyTest(bits('0110011010'), 3), 0.8012519569012009],
  ['runs, n = 10', () => runsTest(bits('1001101011')), 0.14723225536366571],
  ['longest run, n = 128', () => longestRunTest(bits(RUN_128)), 0.1806093182397121],
  ['serial, n = 10, first p-value', () => serialTest(bits('0011011101'), 3)[0], 0.8087921354109989],
  ['serial, n = 10, second p-value', () => serialTest(bits('0011011101'), 3)[1], 0.6703200460356398],
  ['approximate entropy, n = 10', () => approximateEntropyTest(bits('0100110101'), 3), 0.2619611048816654],
  ['cumulative sums, n = 10', () => cumulativeSumsTest(bits('1011010111')), 0.4116586191538023],
  ['frequency, pi', () => frequencyTest(bits(PI_100)), 0.109598583399116],
  ['block frequency, pi', () => blockFrequencyTest(bits(PI_100), 10), 0.7064384496412808],
  ['runs, pi', () => runsTest(bits(PI_100)), 0.5007979178870903],
  ['approximate entropy, pi', () => approximateEntropyTest(bits(PI_100), 2), 0.23530074585897948],
  ['cumulative sums forward, pi', () => cumulativeSumsTest(bits(PI_100)), 0.21919399348562665],
  ['cumulative sums reverse, pi', () => cumulativeSumsTest(bits(PI_100), 'reverse'), 0.1148662153025217],
  // Not in the NIST document: reference implementation only.
  ['serial, pi, first p-value', () => serialTest(bits(PI_100), 3)[0], 0.3084410411840028],
  ['serial, pi, second p-value', () => serialTest(bits(PI_100), 3)[1], 0.3534546819587805],
  ['longest run, 6272 digits of e', () => longestRunTest(eDigits(6272)), 0.6752702035075516],
  ['spectral, 1000 digits of e', () => spectralTest(eDigits(1000)), 0.5616577150130424],
  // The NIST document prints 0.029523 and 0.168669 here, which do not follow from its own formulas: see the validation report.
  ['spectral, n = 10', () => spectralTest(bits('1001010011')), 0.4681599098544281],
  ['spectral, pi', () => spectralTest(bits(PI_100)), 0.6463551955394902],
];

describe('worked examples', () => {
  it.each(small)('%s', (_name, result, expected) => {
    expect(result().pValue).toBeCloseTo(expected, 9);
  });

  it('the first 1,000,000 binary digits of e (NIST SP 800-22 Appendix B)', () => {
    const e = eDigits(1_000_000);
    const results = Object.fromEntries(battery(e).map((r) => [r.name, r.pValue]));
    const expected = {
      'frequency': 0.9537486285283232, 'block frequency (M=128)': 0.21107154370164066, 'runs': 0.5619168850302545,
      'longest run of ones': 0.7189453298987654, 'cumulative sums (forward)': 0.6698864641681423,
      'cumulative sums (reverse)': 0.724265309969807, 'serial (m=16) 1': 0.766181646833394, 'serial (m=16) 2': 0.46292132409601383,
      'approximate entropy (m=10)': 0.700073388600442, 'spectral (DFT)': 0.8471867050687718,
    };
    expect(Object.keys(results).sort()).toEqual(Object.keys(expected).sort());
    for (const [name, p] of Object.entries(expected)) expect(results[name], name).toBeCloseTo(p, 7);
  });
});

describe('discrete Fourier transform', () => {
  it.each([1, 2, 3, 10, 37, 64, 100, 129])('equals the definition for n = %s', (n) => {
    const x = Float64Array.from({ length: n }, (_, i) => ((i * i + 3 * i) % 7) - 3);
    const got = dftModuli(x);
    expect(got).toHaveLength(n);
    for (let k = 0; k < n; k++) {
      let re = 0;
      let im = 0;
      for (let j = 0; j < n; j++) { re += x[j]! * Math.cos((2 * Math.PI * j * k) / n); im -= x[j]! * Math.sin((2 * Math.PI * j * k) / n); }
      expect(got[k]!).toBeCloseTo(Math.hypot(re, im), 9);
    }
  });
});

describe('input handling', () => {
  it('reads bytes from the most significant bit', () => {
    expect(Array.from(bitsFromBytes(Uint8Array.of(0b10110000, 1)))).toEqual([1, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it('refuses sequences and parameters for which the p-values are meaningless', () => {
    expect(() => frequencyTest(new Uint8Array(0))).toThrow(RangeError);
    expect(() => frequencyTest(Uint8Array.of(0, 1, 2))).toThrow(RangeError);
    expect(() => blockFrequencyTest(bits('0101'), 5)).toThrow(RangeError);
    expect(() => blockFrequencyTest(bits('0101'), 0)).toThrow(RangeError);
    expect(() => longestRunTest(new Uint8Array(127))).toThrow(RangeError);
    expect(() => serialTest(bits('0101'), 1)).toThrow(RangeError);
    expect(() => serialTest(bits('0101'), 4)).toThrow(RangeError);
    expect(() => approximateEntropyTest(bits('0101'), 0)).toThrow(RangeError);
    expect(() => battery(new Uint8Array(1000))).toThrow(RangeError);
  });
});

describe('negative controls: bad sequences fail', () => {
  const N = 2 ** 17;
  const failed = (b: Uint8Array): string[] => battery(b).filter((r) => !r.pass).map((r) => r.name);
  const all = battery(eDigits(N)).map((r) => r.name);

  it('all zeros fail everything', () => {
    expect(failed(new Uint8Array(N))).toEqual(all);
  });

  it('0101... fails every test except those that only compare the numbers of zeros and ones', () => {
    const passes = ['frequency', 'block frequency (M=128)', 'cumulative sums (forward)', 'cumulative sums (reverse)'];
    expect(failed(Uint8Array.from({ length: N }, (_, i) => i % 2))).toEqual(all.filter((name) => !passes.includes(name)));
  });

  it('independent bits with 75% ones fail everything', async () => {
    const pairs = await STREAMS.bytes('biased', 2 * N);
    expect(failed(Uint8Array.from({ length: N }, (_, i) => pairs[2 * i]! | pairs[2 * i + 1]!))).toEqual(all);
  });

  it('a slight bias of 51% ones fails the frequency test', async () => {
    const bytes = await STREAMS.bytes('slightly-biased', 8 * N);
    const biased = Uint8Array.from({ length: N }, (_, i) => {
      let v = 0;
      for (let k = 0; k < 8; k++) v = 2 * v + bytes[8 * i + k]!;
      return v < 0.51 * 256 ? 1 : 0;
    });
    expect(frequencyTest(biased).pass).toBe(false);
  });
});

describe('the generator passes the battery', () => {
  // The labels were fixed before the first run and must not be changed to turn a failure into a pass.
  const check = async (stream: keyof typeof STREAMS, n: number): Promise<void> => {
    const results = battery(await STREAMS[stream]('sp800-22', n));
    expect(results).toHaveLength(10);
    expect(results.filter((r) => !r.pass)).toEqual([]);
  };
  it('raw bytes, 1,000,000 bits', () => check('bytes', 1_000_000));
  it('int(0, 255), 1,000,000 bits', () => check('int', 1_000_000));
  it('shuffle(52), 131,072 bits', () => check('shuffle', 2 ** 17));
});
