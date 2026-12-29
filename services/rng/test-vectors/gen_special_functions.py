#!/usr/bin/env python3
"""Reference values for services/rng/src/special.test.ts, computed with mpmath at 50 digits and compared with SciPy.

Needs mpmath and scipy. Run `python3 -I gen_special_functions.py`; it prints the tables that are pinned in the test.
"""
import math

import mpmath as mp
import scipy.special
import scipy.stats

mp.mp.dps = 50

ERFC_X = [-3, -1, -0.25, 0, 1e-3, 0.1, 0.5, 1, 1.5, 2, 3, 4.5, 6, 10]
IGAMC = [(0.5, 0.01), (0.5, 0.5), (0.5, 3), (0.5, 25), (1, 1), (1.5, 0.5), (1.5, 9), (2, 2), (3, 7.5), (4.5, 5.4), (5, 0.1),
         (8, 3.2), (16, 40), (50, 50), (64, 64), (100, 130), (512, 480), (1000, 1100), (3906, 3950), (16384, 16300), (1, 0)]
CDF_X = [-6, -2.5, -0.1, 0, 1, 3]
CHI2_DF = [1, 2, 3, 4, 5, 9, 23, 36, 99, 199, 255, 500, 1000, 1500, 2000]


def close(a, b, tol):
    a, b = float(a), float(b)
    assert a == b or abs(a - b) <= tol * abs(b), (a, b)


def row(*values):
    print('  [' + ', '.join(repr(float(v)) if isinstance(v, (float, mp.mpf)) else str(v) for v in values) + '],')


print('erfc(x)')
for x in ERFC_X:
    v = mp.erfc(mp.mpf(x))
    close(math.erfc(x), v, 1e-13)
    row(x, v)
print('igamc(a, x)')
for a, x in IGAMC:
    v = mp.gammainc(mp.mpf(a), mp.mpf(x), mp.inf, regularized=True)
    close(scipy.special.gammaincc(a, x), v, 1e-10)
    row(a, x, v)
print('normalCdf(x)')
for x in CDF_X:
    v = mp.ncdf(mp.mpf(x))
    close(scipy.stats.norm.cdf(x), v, 1e-13)
    row(x, v)
print('chi2.ppf(0.999, df) from SciPy; the upper tail there is checked with mpmath')
for df in CHI2_DF:
    v = float(scipy.stats.chi2.ppf(0.999, df))
    close(mp.gammainc(mp.mpf(df) / 2, mp.mpf(v) / 2, mp.inf, regularized=True), 1e-3, 1e-9)
    row(df, v)
