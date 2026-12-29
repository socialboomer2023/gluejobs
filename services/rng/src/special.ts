/** Special functions behind the p-values of the statistical tests. Accuracy is pinned in special.test.ts (relative error below 1e-8). */

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
  -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

/** ln(Gamma(a)) for a >= 0.5 (Lanczos approximation, g = 7). */
function logGamma(a: number): number {
  const z = a - 1;
  let sum = LANCZOS[0]!;
  for (let i = 1; i < LANCZOS.length; i++) sum += LANCZOS[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(sum);
}

const EPS = 1e-16;
const MAX_ITERATIONS = 1_000_000;

/**
 * Regularized upper incomplete gamma function Q(a, x), for a >= 0.5 and x >= 0. The upper tail of a chi-square distribution
 * with df degrees of freedom is Q(df / 2, statistic / 2).
 */
export function igamc(a: number, x: number): number {
  if (!(a >= 0.5 && a < Infinity)) throw new RangeError(`igamc: a must be a finite number >= 0.5, got ${a}`);
  if (!(x >= 0)) throw new RangeError(`igamc: x must be >= 0, got ${x}`);
  if (x === 0) return 1;
  if (x === Infinity) return 0;
  const front = Math.exp(a * Math.log(x) - x - logGamma(a));
  if (x < a + 1) {
    // P(a, x) by its power series; Q = 1 - P.
    let term = 1 / a;
    let sum = term;
    for (let n = 1; n <= MAX_ITERATIONS; n++) {
      term *= x / (a + n);
      sum += term;
      if (term < sum * EPS) return Math.max(0, 1 - front * sum);
    }
  } else {
    // Q(a, x) by its continued fraction (modified Lentz algorithm). A zero denominator would end in the error below.
    let b = x + 1 - a;
    let c = Infinity;
    let d = 1 / b;
    let h = d;
    for (let i = 1; i <= MAX_ITERATIONS; i++) {
      const an = -i * (i - a);
      b += 2;
      d = 1 / (an * d + b);
      c = b + an / c;
      const delta = c * d;
      h *= delta;
      if (Math.abs(delta - 1) < 3 * EPS) return front * h;
    }
  }
  throw new Error(`igamc(${a}, ${x}) did not converge`);
}

/** Complementary error function: erfc(x) = Q(1/2, x^2) for x >= 0. */
export function erfc(x: number): number {
  if (Number.isNaN(x)) throw new RangeError('erfc: x must be a number');
  return x < 0 ? 2 - igamc(0.5, x * x) : igamc(0.5, x * x);
}

export const normalCdf = (x: number): number => 0.5 * erfc(-x / Math.SQRT2);
