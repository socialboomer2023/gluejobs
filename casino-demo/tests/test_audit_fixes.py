"""Regression tests for audit findings FM-001 (RNG shared across accounts) and FM-002 (Fruit Fiesta 100 RTP > 100%)."""
import hashlib
import hmac
import pytest

from casino.platform import Config, Platform

# Exact RTP (analytic enumeration) of simple blitz/fruit machines without wild multipliers or expanding wilds.
# Cells of one payline lie on different reels => independent; each cell's marginal = strip symbol frequency.
# Scatter count per reel from the strip window; free-spin chain DP with retrigger cap.
import itertools
from collections import Counter, defaultdict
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



@pytest.fixture
def real(tmp_path):
    # no fixed seed: a random server seed stored in the database, as in production
    return Platform(tmp_path, config=Config(two_person=False))


def _sw(P, name):
    return P.register(name, "1990-01-01", "US", "US-SWEEPS", "TX")["player_id"]


def test_fm001_same_client_seed_gives_different_streams_across_accounts(real):
    P = real
    a, b = _sw(P, "A"), _sw(P, "B")
    ra, rb = [], []
    for _ in range(20):
        ra.append(P.games.play_game(a, "coin-flip", 100, {"side": "heads"}, "US", client_seed="demo", coin="GC")["outcome"])
        rb.append(P.games.play_game(b, "coin-flip", 100, {"side": "heads"}, "US", client_seed="demo", coin="GC")["outcome"])
    assert ra != rb, "two accounts with the same client_seed received an identical 20-round sequence"
    same = sum(x == y for x, y in zip(ra, rb))
    assert same < 20


def test_fm001_round_is_still_verifiable_from_published_formula(real):
    P = real
    a = _sw(P, "A")
    r = P.games.play_game(a, "dice-over-under", 100, {"target": 50}, "US", client_seed="mine", coin="GC")
    revealed = P.games.rotate_seed()["revealed_seed"]
    entropy = f"{a}|mine"
    digest = hmac.new(revealed.encode(), f"{entropy}:{r['nonce']}".encode(), hashlib.sha256).hexdigest()
    from casino.games import roll
    assert roll(revealed, entropy, r["nonce"]) == r["outcome"]["roll"]
    assert digest  # formula documented in fairness(): HMAC(server_seed, 'player_id|client_seed':nonce)
    assert "player_id" in P.games.fairness()["method"]


def test_fm002_fruit_fiesta_100_exact_rtp_is_below_100_percent():
    r = exact("fruit-fiesta-100")
    assert 0.94 < r["rtp_before_floor"] < 0.975, r
