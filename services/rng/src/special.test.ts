/** Reference values: mpmath at 50 digits, cross-checked with SciPy, printed by ../test-vectors/gen_special_functions.py. */
import { describe, expect, it } from 'vitest';
import { erfc, igamc, normalCdf } from './special';

const ERFC: Array<[number, number]> = [
  [-3, 1.9999779095030015],
  [-1, 1.8427007929497148],
  [-0.25, 1.276326390168237],
  [0, 1.0],
  [0.001, 0.9988716212090307],
  [0.1, 0.887537083981715],
  [0.5, 0.4795001221869535],
  [1, 0.15729920705028513],
  [1.5, 0.033894853524689274],
  [2, 0.004677734981047266],
  [3, 2.209049699858544e-05],
  [4.5, 1.9661604415428876e-10],
  [6, 2.1519736712498913e-17],
  [10, 2.088487583762545e-45],
];
const IGAMC: Array<[number, number, number]> = [
  [0.5, 0.01, 0.8875370839817152],
  [0.5, 0.5, 0.3173105078629141],
  [0.5, 3, 0.01430587843542964],
  [0.5, 25, 1.537459794428035e-12],
  [1, 1, 0.36787944117144233],
  [1.5, 0.5, 0.8012519569012008],
  [1.5, 9, 0.000439849652838829],
  [2, 2, 0.40600584970983805],
  [3, 7.5, 0.020256715056664404],
  [4.5, 5.4, 0.28966749038847905],
  [5, 0.1, 0.9999999233219832],
  [8, 3.2, 0.9831701582510425],
  [16, 40, 5.463980711299864e-06],
  [50, 50, 0.48119168452795674],
  [64, 64, 0.4833760124961735],
  [100, 130, 0.002750408367306526],
  [512, 480, 0.9236399391334299],
  [1000, 1100, 0.0010593232539299773],
  [3906, 3950, 0.23986876550930306],
  [16384, 16300, 0.74369194765043],
  [1, 0, 1.0],
];
const NORMAL_CDF: Array<[number, number]> = [
  [-6, 9.86587645037698e-10],
  [-2.5, 0.006209665325776135],
  [-0.1, 0.460172162722971],
  [0, 0.5],
  [1, 0.8413447460685429],
  [3, 0.9986501019683699],
];

const relativeError = (got: number, want: number): number => Math.abs(got - want) / Math.abs(want);

describe('special functions against high-precision reference values', () => {
  it.each(ERFC)('erfc(%s)', (x, want) => { expect(relativeError(erfc(x), want)).toBeLessThan(1e-9); });
  it.each(IGAMC)('igamc(%s, %s)', (a, x, want) => { expect(relativeError(igamc(a, x), want)).toBeLessThan(1e-8); });
  it.each(NORMAL_CDF)('normalCdf(%s)', (x, want) => { expect(relativeError(normalCdf(x), want)).toBeLessThan(1e-9); });

  it('has the right limits', () => {
    expect(erfc(Infinity)).toBe(0);
    expect(erfc(-Infinity)).toBe(2);
    expect(igamc(3, Infinity)).toBe(0);
  });

  it('refuses arguments outside the domain instead of returning a wrong p-value', () => {
    for (const [a, x] of [[0, 1], [-1, 1], [1, -1], [NaN, 1], [1, NaN], [Infinity, 1]] as const) expect(() => igamc(a, x)).toThrow(RangeError);
    expect(() => erfc(NaN)).toThrow(RangeError);
  });
});
