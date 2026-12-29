#!/usr/bin/env python3
"""Independent NumPy/SciPy implementation of the SP 800-22 Rev. 1a tests that services/rng/src/nist80022.ts implements.

Needs numpy, scipy and mpmath. Run `python3 -I gen_sp800_22_reference.py`. It prints the p-values pinned in
nist80022.test.ts, each next to the value printed in the NIST document (as far as known, see `published`).
It also computes the probability classes of the longest-run test exactly.
"""
import math

import mpmath as mp
import numpy as np
from scipy.special import erfc, gammaincc
from scipy.stats import norm


def frequency(e):
    return erfc(abs((2 * e - 1).sum()) / math.sqrt(len(e)) / math.sqrt(2))


def block_frequency(e, m):
    k = len(e) // m
    pi = e[:k * m].reshape(k, m).mean(axis=1)
    return gammaincc(k / 2, 4 * m * ((pi - 0.5) ** 2).sum() / 2)


def runs(e):
    n, pi = len(e), e.mean()
    if abs(pi - 0.5) >= 2 / math.sqrt(n):
        return 0.0
    v = 1 + np.count_nonzero(np.diff(e))
    return erfc(abs(v - 2 * n * pi * (1 - pi)) / (2 * math.sqrt(2 * n) * pi * (1 - pi)))


# Minimum n: block length, first class, last class, probabilities (SP 800-22 sections 2.4 and 3.4). For M = 8 and 128 these
# are the exact values, which the document rounds to 4 digits. For M = 10000 it is the document's table, which differs from the
# exact values (see the end of the output) by up to 0.0016; NIST's published results are based on it.
LONGEST = {
    128: (8, 1, 4, [0.21484375, 0.3671875, 0.23046875, 0.1875]),
    6272: (128, 4, 9, [0.1174035788, 0.2429559593, 0.2493634832, 0.1751770603, 0.1027010713, 0.1123988471]),
    750000: (10000, 10, 16, [0.0882, 0.2092, 0.2483, 0.1933, 0.1208, 0.0675, 0.0727]),
}


def longest_run(e):
    m, lo, hi, pi = LONGEST[max(k for k in LONGEST if k <= len(e))]
    k = len(e) // m
    v = np.zeros(hi - lo + 1)
    for i in range(k):
        longest = max(map(len, ''.join(map(str, e[i * m:(i + 1) * m])).split('0')))
        v[min(max(longest, lo), hi) - lo] += 1
    expected = k * np.array(pi)
    return gammaincc((hi - lo) / 2, ((v - expected) ** 2 / expected).sum() / 2)


def exact_longest_run_classes(m, lo, hi):
    """P(longest run <= r) in m fair bits, from the recurrence for the number of strings without r + 1 ones in a row."""
    def at_most(r):
        a = [mp.mpf(1)]  # a[n] = P(no run longer than r in n bits)
        for n in range(1, m + 1):
            p = mp.mpf(2) ** -n if n <= r else mp.mpf(0)  # all ones
            a.append(p + sum(a[n - j - 1] * mp.mpf(2) ** -(j + 1) for j in range(min(r, n - 1) + 1)))
        return a[m]
    c = [at_most(r) for r in range(lo, hi)]
    return [float(x) for x in [c[0]] + [b - a for a, b in zip(c, c[1:])] + [1 - c[-1]]]


def cusum(e, reverse=False):
    x = 2 * e - 1
    n, z = len(e), int(np.abs(np.cumsum(x[::-1] if reverse else x)).max())
    s, r = math.sqrt(n), n / z
    p = 1.0
    for k in range(math.ceil((-r + 1) / 4), math.floor((r - 1) / 4) + 1):
        p -= norm.cdf((4 * k + 1) * z / s) - norm.cdf((4 * k - 1) * z / s)
    for k in range(math.ceil((-r - 3) / 4), math.floor((r - 1) / 4) + 1):
        p += norm.cdf((4 * k + 3) * z / s) - norm.cdf((4 * k + 1) * z / s)
    return p


def pattern_counts(e, m):
    w = np.concatenate([e, e[:m - 1]]).astype(np.int64)
    idx = sum(w[i:i + len(e)] << (m - 1 - i) for i in range(m))
    return np.bincount(idx, minlength=2 ** m).astype(float)


def serial(e, m):
    psi = lambda k: 0.0 if k <= 0 else 2 ** k / len(e) * (pattern_counts(e, k) ** 2).sum() - len(e)
    a, b, c = psi(m), psi(m - 1), psi(m - 2)
    return gammaincc(2 ** (m - 2), (a - b) / 2), gammaincc(2.0 ** (m - 3), (a - 2 * b + c) / 2)


def approximate_entropy(e, m):
    def phi(k):
        c = pattern_counts(e, k) / len(e)
        c = c[c > 0]
        return (c * np.log(c)).sum()
    return gammaincc(2 ** (m - 1), len(e) * (math.log(2) - (phi(m) - phi(m + 1))))


def spectral(e):
    n = len(e)
    n1 = np.count_nonzero(np.abs(np.fft.fft(2.0 * e - 1))[:n // 2] < math.sqrt(math.log(20) * n))
    return erfc(abs(n1 - 0.95 * n / 2) / math.sqrt(n * 0.95 * 0.05 / 4) / math.sqrt(2))


def bits(s):
    return np.array([int(c) for c in s])


def expansion(constant, n):
    """The first n binary digits of e or pi, including the two digits before the binary point."""
    mp.mp.prec = n + 64
    return bits(bin(int(mp.floor(+constant * mp.mpf(2) ** (n - 2))))[2:])


def show(name, value, published=None):
    note = '' if published is None else f'published {published}  ' + ('OK' if abs(value - published) < 1e-6 else 'DIFFERS')
    print(f'{name:<44} {float(value)!r:<24} {note}')


if __name__ == '__main__':
    RUN128 = ('11001100000101010110110001001100111000000000001001001101010100010001001111010110'
              '100000001101011111001100111001101101100010110010')
    show('frequency 1011010101', frequency(bits('1011010101')), 0.527089)
    show('block frequency 0110011010 M=3', block_frequency(bits('0110011010'), 3), 0.801252)
    show('runs 1001101011', runs(bits('1001101011')), 0.147232)
    show('longest run, 128 bits', longest_run(bits(RUN128)), 0.180609)
    show('spectral 1001010011', spectral(bits('1001010011')), 0.029523)
    show('serial 0011011101 m=3, p1', serial(bits('0011011101'), 3)[0], 0.808792)
    show('serial 0011011101 m=3, p2', serial(bits('0011011101'), 3)[1], 0.670320)
    show('approximate entropy 0100110101 m=3', approximate_entropy(bits('0100110101'), 3), 0.261961)
    show('cumulative sums 1011010111', cusum(bits('1011010111')), 0.411659)

    pi100 = expansion(mp.pi, 100)
    print('pi100 =', ''.join(map(str, pi100)))
    show('pi100 frequency', frequency(pi100), 0.109599)
    show('pi100 block frequency M=10', block_frequency(pi100, 10), 0.706438)
    show('pi100 runs', runs(pi100), 0.500798)
    show('pi100 spectral', spectral(pi100), 0.168669)
    show('pi100 approximate entropy m=2', approximate_entropy(pi100, 2), 0.235301)
    show('pi100 cumulative sums forward', cusum(pi100), 0.219194)
    show('pi100 cumulative sums reverse', cusum(pi100, True), 0.114866)
    show('pi100 serial m=3, p1', serial(pi100, 3)[0])
    show('pi100 serial m=3, p2', serial(pi100, 3)[1])

    published = {'e': [0.953749, 0.211072, 0.669887, 0.724266, 0.561917, 0.718945, 0.847187, 0.700073, 0.766182],
                 'pi': [0.578211, 0.380615, 0.628308, 0.663369, 0.419268, 0.024390, 0.010186, 0.361595, 0.143005]}
    for name, constant in (('e', mp.e), ('pi', mp.pi)):
        e = expansion(constant, 1_000_000)
        p1, p2 = serial(e, 16)
        got = [frequency(e), block_frequency(e, 128), cusum(e), cusum(e, True), runs(e), longest_run(e), spectral(e),
               approximate_entropy(e, 10), p1, p2]
        labels = ['frequency', 'block frequency M=128', 'cumulative sums forward', 'cumulative sums reverse', 'runs',
                  'longest run', 'spectral', 'approximate entropy m=10', 'serial m=16, p1', 'serial m=16, p2']
        for label, value, known in zip(labels, got, published[name] + [None]):
            show(f'{name}, 10^6 bits: {label}', value, known)
    e6272 = expansion(mp.e, 6272)
    show('e, 6272 bits: longest run (M=128)', longest_run(e6272))
    show('e, 1000 bits: spectral', spectral(expansion(mp.e, 1000)))

    mp.mp.prec = 80
    for m, lo, hi, table in LONGEST.values():
        print(f'longest run M={m}: exact {[round(p, 10) for p in exact_longest_run_classes(m, lo, hi)]}  used {table}')
