"""Exact (analytic) RTP of every ClassicBlitz / FruitMachine slot, so a mis-calibrated pay scale cannot ship again.

Replaces reliance on the loose 0.7-1.3 simulation band in test_video_slots (audit FM-027): Fruit Fiesta 100 shipped at an exact
RTP of 114.99% while that test passed. The enumeration covers wild multipliers, expanding wilds, scatters and the free-spin
chain with its retrigger cap. Bespoke engines (dragon-throne, olympus-gold, abyss, bingo, hold & spin) are NOT covered here.
"""
import itertools
from collections import Counter, defaultdict

import pytest

from casino.slots import SLOT_GAMES, ROWS, REELS, ClassicBlitz


def exact(g):
    n_lines = len(g.lines); W = g.wild
    marg = {}   # (r,y) -> Counter(sym -> prob)
    scat = []   # per reel scatter count distribution
    for r, strip in enumerate(g.strips):
        L = len(strip); exp = r in g.expand_reels
        sc = Counter()
        for y in range(ROWS): marg[(r, y)] = Counter()
        for p in range(L):
            win = [strip[(p + k) % L] for k in range(ROWS)]
            if exp and W in win:
                for y in range(ROWS): marg[(r, y)][W] += 1 / L
                sc[0] += 1 / L
            else:
                for y in range(ROWS): marg[(r, y)][win[y]] += 1 / L
                sc[sum(1 for s in win if s == g.scatter)] += 1 / L
        scat.append(sc)
    cache = {}; tot = 0.0
    for line in g.lines:
        key = tuple(line)
        if key not in cache:
            ms = [list(marg[(r, line[r])].items()) for r in range(REELS)]
            e = 0.0
            for combo in itertools.product(*ms):
                p = 1.0; s = []; m = []
                for sym, pr in combo:
                    p *= pr; s.append(sym); m.append(g.wild_mult if sym == W and g.wild_mult > 1 else 1)
                _, n, pay, wm = g.line_win(s, m)
                if pay: e += p * pay * wm
            cache[key] = e
        tot += cache[key]
    line_frac = tot / n_lines
    dist = {0: 1.0}
    for sc in scat:
        new = defaultdict(float)
        for a, pa in dist.items():
            for b, pb in sc.items(): new[a + b] += pa * pb
        dist = new
    sc_pay = sum(p * g.scatter_pay.get(k, 0) for k, p in dist.items())
    base = line_frac + sc_pay; free = base * g.fs_multiplier; cap = g.max_free_spins
    states = {(0, 0): 1.0}; done = defaultdict(float)
    while states:
        nxt = defaultdict(float)
        for (played, aw0), p in states.items():
            for k, pk in dist.items():
                aw = aw0; nf = g.free_spins.get(k, 0)
                if nf and aw < cap: aw += min(nf, cap - aw)
                if played + 1 >= 1 + aw: done[aw] += p * pk
                else: nxt[(played + 1, aw)] += p * pk
        states = nxt
    EN = sum(a * p for a, p in done.items())
    return base + EN * free



BLITZ = [gid for gid, g in SLOT_GAMES.items() if isinstance(g, ClassicBlitz)]


def test_enumeration_covers_the_whole_family():
    assert len(BLITZ) >= 40


@pytest.mark.parametrize("gid", BLITZ)
def test_exact_rtp_is_between_90_and_99_percent(gid):
    rtp = exact(SLOT_GAMES[gid])
    assert 0.90 <= rtp <= 0.99, f"{gid}: exact RTP {rtp:.4f}"
