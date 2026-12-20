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


# ---------------------------------------------------------------- FM-005: two-person approval + caps
def _tp(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    P.staff.create_user("admin-a", "a-long-staff-password", "admin")
    P.staff.create_user("admin-b", "a-long-staff-password", "admin")
    return P


@pytest.mark.parametrize("key", ["wheel", "tasks", "streak", "amoe", "age_min", "blocked_states", "vip", "referral"])
def test_fm005_every_sweeps_setting_needs_second_admin(tmp_path, key):
    P = _tp(tmp_path)
    before = P.sweeps.settings()[key]
    r = P.bo_set_sweeps_setting("admin-a", key, P.sweeps.settings()[key])
    assert "pending_approval" in r, r
    assert P.sweeps.settings()[key] == before


def test_fm005_all_defaults_keys_are_covered():
    from casino.sweeps import DEFAULTS
    assert set(DEFAULTS) <= set(Platform.TWO_PERSON_SETTINGS)


def test_fm005_approval_applies_and_audit_records_old_and_new(tmp_path):
    P = _tp(tmp_path)
    new = [{"gc": 1_000_00, "sc": 0, "w": 1}]
    req = P.bo_set_sweeps_setting("admin-a", "wheel", new)
    P.bo_decide("admin-b", req["pending_approval"], True, "ok")
    assert P.sweeps.settings()["wheel"] == new
    rows = [r for r in P.staff.audit_rows() if r["action"] == "sweeps_setting_changed"]
    assert rows and "old" in str(rows[0]["detail"]) and "new" in str(rows[0]["detail"])


@pytest.mark.parametrize("key,value", [
    ("wheel", [{"gc": 0, "sc": 1_000_000_00, "w": 1}]),
    ("tasks", [{"id": "t", "metric": "rounds", "target": 1, "gc": 0, "sc": 1_000_000_00}]),
    ("streak", {"sc_every_7_days": 1_000_000_00}),
    ("referral", {"reward_sc": 1_000_000_00}),
    ("amoe", {"sc": 1_000_000_00}),
    ("signup_bonus", {"sc": 1_000_000_00}),
])
def test_fm005_hard_caps_on_single_grants(tmp_path, key, value):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    with pytest.raises(ComplianceError):
        P.sweeps.set_setting(key, value)


# ---------------------------------------------------------------- FM-003: stored XSS
@pytest.mark.parametrize("name", ["x');alert(1);//", "<img src=x onerror=alert(1)>", "a b", "x\"y", "ab", "é"*5])
def test_fm003_unsafe_usernames_are_rejected(tmp_path, name):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    with pytest.raises(ComplianceError):
        P.auth.create_user(name, "long-enough-password", "pid-1")


def test_fm003_backoffice_inline_handlers_never_embed_raw_strings():
    import re
    html = open("casino/web/backoffice.html", encoding="utf8").read()
    for m in re.finditer(r'onclick="[^"]*"', html):
        assert "'${" not in m.group(0), m.group(0)       # no data interpolated into a quoted JS string
    assert "const ja = " in html


def test_fm003_ja_encoding_survives_attribute_decoding():
    """Executes the real esc/ja functions in node and checks that the decoded attribute value is exactly a JS string literal."""
    import shutil, subprocess, json
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    html = open("casino/web/backoffice.html", encoding="utf8").read()
    esc = next(l for l in html.splitlines() if l.startswith("const esc = "))
    ja = next(l for l in html.splitlines() if l.startswith("const ja = "))
    payload = "x');window.pwn=1;//\"<b>&#39;"
    js = (esc + "\n" + ja + "\n" + "const attr = ja(%s);\n" % json.dumps(payload) +
          "const decoded = attr.replace(/&quot;/g,'\"').replace(/&#39;/g,\"'\").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');\n"
          "globalThis.pwn = 0; const r = new Function('openPlayer', 'openPlayer(' + decoded + ')');\n"
          "let got; r(v => got = v); console.log(JSON.stringify({got, pwn: globalThis.pwn}));")
    out = subprocess.run([node, "-e", js], capture_output=True, text=True, check=True).stdout
    res = json.loads(out)
    assert res["got"] == payload and res["pwn"] == 0
