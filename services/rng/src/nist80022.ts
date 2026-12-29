import { erfc, igamc, normalCdf } from './special';

/**
 * Eight of the fifteen statistical tests of NIST SP 800-22 Rev. 1a. Not implemented: binary matrix rank, the two template
 * matching tests, Maurer's universal test, linear complexity and the two random excursions tests.
 *
 * Every function takes a sequence with one bit (0 or 1) per element. A correct generator fails each test with probability of
 * about 0.01. The p-values are asymptotic: use at least 100 bits (longest run: 128), and the battery for real assessments.
 * Passing supports, but does not prove, that a generator is good; it says nothing about predictability.
 */
export const ALPHA = 0.01;

export interface TestResult {
  name: string;
  pValue: number;
  pass: boolean;
}

const result = (name: string, pValue: number): TestResult => ({ name, pValue, pass: pValue >= ALPHA });

/** The bits of each byte, most significant first, as NIST's own tools read them. */
export function bitsFromBytes(bytes: Uint8Array): Uint8Array {
  const bits = new Uint8Array(bytes.length * 8);
  for (let i = 0; i < bits.length; i++) bits[i] = (bytes[i >> 3]! >> (7 - (i & 7))) & 1;
  return bits;
}

/** Checks the sequence and returns the number of ones. */
function countOnes(bits: Uint8Array): number {
  if (bits.length === 0) throw new RangeError('the sequence is empty');
  let ones = 0;
  for (const b of bits) {
    if (b > 1) throw new RangeError(`not a bit: ${b}`);
    ones += b;
  }
  return ones;
}

const requireInteger = (name: string, value: number, min: number, max: number): void => {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be an integer in ${min}..${max}, got ${value}`);
};

/** Section 2.1: the number of ones is close to n / 2. */
export function frequencyTest(bits: Uint8Array): TestResult {
  const n = bits.length;
  return result('frequency', erfc(Math.abs(2 * countOnes(bits) - n) / Math.sqrt(2 * n)));
}

/** Section 2.2: so it is in every block of M bits. Bits after the last full block are ignored. */
export function blockFrequencyTest(bits: Uint8Array, M: number): TestResult {
  countOnes(bits);
  requireInteger('M', M, 1, bits.length);
  const blocks = Math.floor(bits.length / M);
  let sum = 0;
  for (let i = 0; i < blocks; i++) {
    let ones = 0;
    for (let j = i * M; j < (i + 1) * M; j++) ones += bits[j]!;
    sum += (ones / M - 0.5) ** 2;
  }
  return result(`block frequency (M=${M})`, igamc(blocks / 2, 2 * M * sum));
}

/** Section 2.3: the number of runs of equal bits. Fails outright when the frequency test cannot be passed. */
export function runsTest(bits: Uint8Array): TestResult {
  const n = bits.length;
  const pi = countOnes(bits) / n;
  if (Math.abs(pi - 0.5) >= 2 / Math.sqrt(n)) return result('runs', 0);
  let runs = 1;
  for (let i = 1; i < n; i++) if (bits[i] !== bits[i - 1]) runs++;
  const q = pi * (1 - pi);
  return result('runs', erfc(Math.abs(runs - 2 * n * q) / (2 * Math.sqrt(2 * n) * q)));
}

/**
 * Sections 2.4 and 3.4: classes of the longest run of ones in a block of M bits (up to `min`, min + 1, ..., the rest) and
 * their probabilities. For M = 8 and 128 they are exact; the document prints them rounded. For M = 10000 they are the
 * document's, on which NIST's published results are based; the exact values differ by at most 0.0016, which has no
 * noticeable effect at n = 10^6. The exact values are computed in ../test-vectors/gen_sp800_22_reference.py.
 */
const LONGEST_RUN = [
  { minN: 750_000, M: 10_000, min: 10, pi: [0.0882, 0.2092, 0.2483, 0.1933, 0.1208, 0.0675, 0.0727] },
  { minN: 6272, M: 128, min: 4, pi: [0.1174035788, 0.2429559593, 0.2493634832, 0.1751770603, 0.1027010713, 0.1123988471] },
  { minN: 128, M: 8, min: 1, pi: [0.21484375, 0.3671875, 0.23046875, 0.1875] },
];

/** Section 2.4. All full blocks are used (floor(n / M)), like in NIST's software, not only the document's minimum number. */
export function longestRunTest(bits: Uint8Array): TestResult {
  countOnes(bits);
  const table = LONGEST_RUN.find((t) => bits.length >= t.minN);
  if (!table) throw new RangeError('the longest-run test needs at least 128 bits');
  const { M, min, pi } = table;
  const blocks = Math.floor(bits.length / M);
  const counts = new Array<number>(pi.length).fill(0);
  for (let i = 0; i < blocks; i++) {
    let longest = 0;
    let run = 0;
    for (let j = i * M; j < (i + 1) * M; j++) {
      run = bits[j] ? run + 1 : 0;
      if (run > longest) longest = run;
    }
    counts[Math.min(Math.max(longest - min, 0), pi.length - 1)]!++;
  }
  let chi2 = 0;
  for (let k = 0; k < pi.length; k++) chi2 += (counts[k]! - blocks * pi[k]!) ** 2 / (blocks * pi[k]!);
  return result('longest run of ones', igamc((pi.length - 1) / 2, chi2 / 2));
}

/** Section 2.13: the largest distance from zero of the random walk that steps +1 for a one and -1 for a zero. */
export function cumulativeSumsTest(bits: Uint8Array, direction: 'forward' | 'reverse' = 'forward'): TestResult {
  countOnes(bits);
  const n = bits.length;
  let s = 0;
  let z = 0;
  for (let i = 0; i < n; i++) {
    s += bits[direction === 'forward' ? i : n - 1 - i] ? 1 : -1;
    z = Math.max(z, Math.abs(s));
  }
  const phi = (k: number): number => normalCdf((k * z) / Math.sqrt(n));
  let p = 1;
  const last = Math.floor((n / z - 1) / 4);
  for (let k = Math.ceil((-n / z + 1) / 4); k <= last; k++) p -= phi(4 * k + 1) - phi(4 * k - 1);
  for (let k = Math.ceil((-n / z - 3) / 4); k <= last; k++) p += phi(4 * k + 3) - phi(4 * k + 1);
  return result(`cumulative sums (${direction})`, Math.min(1, Math.max(0, p)));
}

/** How often each m-bit pattern occurs at the n positions of the sequence, continued at its end with its own beginning. */
function patternCounts(bits: Uint8Array, m: number): Float64Array {
  const counts = new Float64Array(2 ** m);
  const mask = 2 ** m - 1;
  let window = 0;
  for (let i = 0; i < m - 1; i++) window = (window << 1) | bits[i]!;
  for (let i = 0; i < bits.length; i++) {
    window = ((window << 1) | bits[(i + m - 1) % bits.length]!) & mask;
    counts[window]!++;
  }
  return counts;
}

/** Section 2.11: all overlapping m-bit patterns are equally frequent. Two p-values, from the first and second differences. */
export function serialTest(bits: Uint8Array, m: number): [TestResult, TestResult] {
  countOnes(bits);
  const n = bits.length;
  requireInteger('m', m, 2, Math.min(24, n - 1));
  const psi2 = (k: number): number => {
    if (k === 0) return 0;
    let sum = 0;
    for (const c of patternCounts(bits, k)) sum += c * c;
    return (2 ** k / n) * sum - n;
  };
  const [a, b, c] = [psi2(m), psi2(m - 1), psi2(m - 2)];
  return [
    result(`serial (m=${m}) 1`, igamc(2 ** (m - 2), Math.max(0, a - b) / 2)),
    result(`serial (m=${m}) 2`, igamc(2 ** (m - 3), Math.max(0, a - 2 * b + c) / 2)),
  ];
}

/** Section 2.12: the frequencies of overlapping patterns of m and m + 1 bits are consistent with each other. */
export function approximateEntropyTest(bits: Uint8Array, m: number): TestResult {
  countOnes(bits);
  const n = bits.length;
  requireInteger('m', m, 1, Math.min(23, n - 2));
  const phi = (k: number): number => {
    let sum = 0;
    for (const c of patternCounts(bits, k)) if (c > 0) sum += (c / n) * Math.log(c / n);
    return sum;
  };
  const chi2 = 2 * n * (Math.LN2 - (phi(m) - phi(m + 1)));
  return result(`approximate entropy (m=${m})`, igamc(2 ** (m - 1), Math.max(0, chi2) / 2));
}

/** In-place radix-2 FFT, exp(-2 pi i jk / n) convention. The length must be a power of two. */
function fft(re: Float64Array, im: Float64Array, { cos, sin }: ReturnType<typeof fftFactors>): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const r = re[i]!;
      const m = im[i]!;
      re[i] = re[j]!;
      im[i] = im[j]!;
      re[j] = r;
      im[j] = m;
    }
  }
  // Factors of the stage that joins halves of h elements are at [h, 2h): read in order, which matters for large n.
  for (let half = 1; half < n; half *= 2) {
    for (let start = 0; start < n; start += 2 * half) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const wr = cos[half + k]!;
        const wi = sin[half + k]!;
        const tr = re[b]! * wr - im[b]! * wi;
        const ti = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
}

function fftFactors(n: number): { cos: Float64Array; sin: Float64Array } {
  const cos = new Float64Array(n);
  const sin = new Float64Array(n);
  for (let half = 1; half < n; half *= 2) {
    for (let k = 0; k < half; k++) {
      cos[half + k] = Math.cos((Math.PI * k) / half);
      sin[half + k] = -Math.sin((Math.PI * k) / half);
    }
  }
  return { cos, sin };
}

/**
 * Moduli of the discrete Fourier transform of a real sequence of any length, by Bluestein's algorithm: the transform is
 * written as a convolution, which is computed with radix-2 FFTs. No padding of the sequence itself, so n stays what it is.
 */
export function dftModuli(x: Float64Array): Float64Array {
  const n = x.length;
  let size = 1;
  while (size < 2 * n - 1) size *= 2;
  const aRe = new Float64Array(size);
  const aIm = new Float64Array(size);
  const bRe = new Float64Array(size);
  const bIm = new Float64Array(size);
  for (let j = 0; j < n; j++) {
    const angle = (Math.PI * ((j * j) % (2 * n))) / n; // j * j is exact for every n that fits in memory
    aRe[j] = x[j]! * Math.cos(angle);
    aIm[j] = -x[j]! * Math.sin(angle);
    bRe[j] = bRe[(size - j) % size] = Math.cos(angle);
    bIm[j] = bIm[(size - j) % size] = Math.sin(angle);
  }
  const factors = fftFactors(size);
  fft(aRe, aIm, factors);
  fft(bRe, bIm, factors);
  // Inverse transform of the product through conj(fft(conj(.))); the conjugation does not change the moduli.
  const cRe = aRe.map((v, k) => v * bRe[k]! - aIm[k]! * bIm[k]!);
  const cIm = aRe.map((v, k) => -(v * bIm[k]! + aIm[k]! * bRe[k]!));
  fft(cRe, cIm, factors);
  return Float64Array.from({ length: n }, (_, k) => Math.hypot(cRe[k]!, cIm[k]!) / size);
}

/** Section 2.6: 95% of the first n / 2 peaks of the spectrum are below the 95% threshold; periodic features raise peaks. */
export function spectralTest(bits: Uint8Array): TestResult {
  countOnes(bits);
  const n = bits.length;
  const threshold = Math.sqrt(Math.log(1 / 0.05) * n);
  const below = dftModuli(Float64Array.from(bits, (b) => 2 * b - 1)).subarray(0, Math.floor(n / 2)).filter((m) => m < threshold).length;
  const d = (below - (0.95 * n) / 2) / Math.sqrt((n * 0.95 * 0.05) / 4);
  return result('spectral (DFT)', erfc(Math.abs(d) / Math.SQRT2));
}

/** The shortest sequence for the battery; NIST recommends 10^6 bits. */
export const BATTERY_MIN_BITS = 2 ** 17;

/**
 * All tests, ten p-values, with the default parameters of NIST's software (M = 128, m = 16 for serial, m = 10 for approximate
 * entropy). For shorter sequences m is reduced to respect the document's limits, m < log2(n) - 2 and m < log2(n) - 5.
 */
export function battery(bits: Uint8Array): TestResult[] {
  if (bits.length < BATTERY_MIN_BITS) throw new RangeError(`the battery needs at least ${BATTERY_MIN_BITS} bits, got ${bits.length}`);
  return BATTERY_STEPS.flatMap((step) => step(bits));
}

/** The battery as separate steps (serial gives two results), so that one test can be repeated alone. Same parameters as `battery`. */
export const BATTERY_STEPS: ReadonlyArray<(bits: Uint8Array) => TestResult[]> = [
  (b) => [frequencyTest(b)],
  (b) => [blockFrequencyTest(b, 128)],
  (b) => [runsTest(b)],
  (b) => [longestRunTest(b)],
  (b) => [cumulativeSumsTest(b, 'forward')],
  (b) => [cumulativeSumsTest(b, 'reverse')],
  (b) => [...serialTest(b, Math.min(16, Math.floor(Math.log2(b.length)) - 3))],
  (b) => [approximateEntropyTest(b, Math.min(10, Math.floor(Math.log2(b.length)) - 6))],
  (b) => [spectralTest(b)],
];
