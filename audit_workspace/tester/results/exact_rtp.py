"""Exact RTP (analytic enumeration) of simple blitz/fruit machines without wild multipliers or expanding wilds.
Cells of one payline lie on different reels => independent; each cell's marginal = strip symbol frequency.
Scatter count per reel from the strip window; free-spin chain DP with retrigger cap."""
import sys, itertools
from collections import Counter, defaultdict
sys.path.insert(0, '.')
from casino.slots import SLOT_GAMES, ROWS, REELS

def exact(gid):
    g = SLOT_GAMES[gid]
    assert g.wild_mult == 1 and not g.expand_reels
    n_lines = len(g.lines)
    # per-reel symbol marginal
    marg = [Counter(s) for s in g.strips]
    tot = [len(s) for s in g.strips]
    # E[sum of line multiples] for one line (units of line_bet), iid over reels
    syms = [sorted(m) for m in marg]
    e1 = 0.0
    for combo in itertools.product(*[list(m.items()) for m in marg]):
        p = 1.0; s = []
        for r, (sym, c) in enumerate(combo):
            p *= c / tot[r]; s.append(sym)
        sym_, n, pay, wm = g.line_win(s, [1]*5)
        e1 += p * pay * wm
    line_ev = e1 * n_lines           # in units of line_bet; line_bet = stake/n_lines  => fraction of stake = e1
    line_frac = e1                   # E[line wins]/stake  (n_lines * line_bet = stake)
    # scatter count distribution
    dist = {0: 1.0}
    for r, strip in enumerate(g.strips):
        L = len(strip); pr = Counter()
        for p0 in range(L):
            pr[sum(1 for y in range(ROWS) if strip[(p0 + y) % L] == g.scatter)] += 1 / L
        new = defaultdict(float)
        for a, pa in dist.items():
            for b, pb in pr.items(): new[a + b] += pa * pb
        dist = new
    sc_pay = sum(p * g.scatter_pay.get(k, 0) for k, p in dist.items())
    base = line_frac + sc_pay
    free = (line_frac + sc_pay) * g.fs_multiplier
    cap = g.max_free_spins
    # DP over (spins_played, awarded)
    states = {(0, 0): 1.0}      # before first spin
    exp_awarded = 0.0
    done = defaultdict(float)
    while states:
        nxt = defaultdict(float)
        for (played, awarded), p in states.items():
            for k, pk in dist.items():
                new_fs = g.free_spins.get(k, 0)
                aw = awarded
                if new_fs and aw < cap:
                    aw += min(new_fs, cap - aw)
                pl = played + 1
                if pl >= 1 + aw:
                    done[aw] += p * pk
                else:
                    nxt[(pl, aw)] += p * pk
        states = nxt
    EN = sum(a * p for a, p in done.items())
    rtp = base + EN * free
    return dict(gid=gid, base_line=line_frac, scatter=sc_pay, base=base, E_free_spins=EN, free_per_spin=free, rtp_before_floor=rtp, P_trigger=sum(p for k, p in dist.items() if g.free_spins.get(k)))

for gid in ["fruit-fiesta-100", "cherry-spark-5", "neon-sevens", "cherry-express", "bell-frenzy", "clover-blitz", "lucky-777"]:
    try: r = exact(gid); print({k: (round(v, 5) if isinstance(v, float) else v) for k, v in r.items()})
    except AssertionError: print(gid, "skipped (wild mult / expand)")
