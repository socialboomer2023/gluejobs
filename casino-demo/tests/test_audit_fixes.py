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
    P.sweeps.set_setting("redemption", {"min_sc": 0})      # small amounts on purpose; the minimum itself is tested in test_shortterm_staff.py
    return P.register(name, "1990-01-01", "US", "US-SWEEPS", "TX")["player_id"]


def test_fm001_same_client_seed_gives_different_streams_across_accounts(real):
    P = real
    a, b = _sw(P, "A"), _sw(P, "B")
    ra, rb = [], []
    for _ in range(20):
        ra.append(P.games.play_game(a, "coin-flip", 100, {"pick": "heads"}, "US", client_seed="demo", coin="GC")["outcome"])
        rb.append(P.games.play_game(b, "coin-flip", 100, {"pick": "heads"}, "US", client_seed="demo", coin="GC")["outcome"])
    assert ra != rb, "two accounts with the same client_seed received an identical 20-round sequence"
    same = sum(x == y for x, y in zip(ra, rb))
    assert same < 20


def test_fm001_round_is_still_verifiable_from_published_formula(real):
    P = real
    a = _sw(P, "A")
    r = P.games.play_game(a, "dice-over-under", 100, {"target": 50}, "US", client_seed="mine", coin="GC")
    revealed = P.games.rotate_seed()["revealed_seed"]
    entropy = P.games._entropy_seed(a, "mine")
    from casino.games import roll
    from casino import rng
    assert roll(revealed, entropy, r["nonce"]) == r["outcome"]["roll"]
    # independent re-implementation of the PUBLISHED formula
    msg = f"v2|roll|{len(entropy)}:{entropy}|{r['nonce']}".encode()
    assert (int(hmac.new(revealed.encode(), msg, hashlib.sha256).hexdigest()[:8], 16) % 10000) / 100 == r["outcome"]["roll"]
    assert "v2|<purpose>" in P.games.fairness()["method"]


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


# ---------------------------------------------------------------- FM-004: half-open request must not freeze the app
def _serve(tmp_path):
    import socket, threading, time
    import uvicorn
    from casino.api import create_app
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    sock = socket.socket(); sock.bind(("127.0.0.1", 0)); port = sock.getsockname()[1]; sock.close()
    server = uvicorn.Server(uvicorn.Config(create_app(P), host="127.0.0.1", port=port, log_level="critical"))
    t = threading.Thread(target=server.run, daemon=True); t.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    return server, t, port


def test_fm004_half_open_post_does_not_block_other_requests(tmp_path):
    import socket, time, urllib.request
    server, t, port = _serve(tmp_path)
    try:
        s = socket.create_connection(("127.0.0.1", port))
        s.sendall(b"POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{\"user")
        time.sleep(0.5)
        t0 = time.perf_counter()
        # an API call that needs the global lock must still be served while the half-open request is pending
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/config")
        assert urllib.request.urlopen(req, timeout=3).status == 200
        assert urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=3).status == 200
        assert time.perf_counter() - t0 < 2.0
        s.close()
    finally:
        server.should_exit = True; t.join(timeout=5)


def test_fm004_oversized_body_is_refused(tmp_path):
    import socket
    server, t, port = _serve(tmp_path)
    try:
        s = socket.create_connection(("127.0.0.1", port))
        s.sendall(b"POST /api/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 2000000\r\n\r\n")
        s.settimeout(3)
        assert s.recv(100).startswith(b"HTTP/1.1 413")
        s.close()
    finally:
        server.should_exit = True; t.join(timeout=5)


# ---------------------------------------------------------------- FM-008: self-exclusion is extend-only
def test_fm008_self_exclusion_cannot_be_shortened(tmp_path):
    from datetime import datetime
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    long_ = P.players.self_exclude(pid, 3650)["self_excluded_until"]
    short = P.players.self_exclude(pid, 1)["self_excluded_until"]
    assert datetime.fromisoformat(short) == datetime.fromisoformat(long_)
    longer_still = P.players.self_exclude(pid, 3650)["self_excluded_until"]
    assert datetime.fromisoformat(longer_still) >= datetime.fromisoformat(long_)


def test_fm008_exclusion_can_be_extended_but_expired_one_can_be_replaced(tmp_path):
    from datetime import datetime
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    a = P.players.self_exclude(pid, 7)["self_excluded_until"]
    b = P.players.self_exclude(pid, 30)["self_excluded_until"]
    assert datetime.fromisoformat(b) > datetime.fromisoformat(a)
    P.clock.advance(hours=24 * 31)                      # exclusion has expired
    c = P.players.self_exclude(pid, 1)["self_excluded_until"]
    assert datetime.fromisoformat(c) > P.clock.now()


# ---------------------------------------------------------------- FM-007: AML holds
def _held_withdrawal(P):
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    w = P.payments.request_withdrawal(pid, 9_000, "AA", "w1")
    assert w["status"] == "held"
    return pid, w


def test_fm007_approval_requires_override_and_does_not_close_cases(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, w = _held_withdrawal(P)
    n = len(P.players.open_cases(pid))
    assert n >= 1
    with pytest.raises(ComplianceError, match="aml_case_open"):
        P.payments.review_withdrawal(w["payment_id"], True)
    P.payments.review_withdrawal(w["payment_id"], True, aml_override=True)     # admin path
    assert len(P.players.open_cases(pid)) == n                                  # cases are NOT cleared by paying


def test_fm007_rejection_does_not_release_the_hold(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, w = _held_withdrawal(P)
    n = len(P.players.open_cases(pid))
    other = P.players.open_case(pid, "large_deposit", "source of funds")
    P.payments.review_withdrawal(w["payment_id"], False)
    assert [c["case_id"] for c in P.players.open_cases(pid)] == [other]           # other cases are NOT cleared by a rejection
    w2 = P.payments.request_withdrawal(pid, 1_000, "AA", "w2")
    assert w2["status"] == "held"                                                # still blocked by the open case


def test_fm007_escalated_cases_still_block(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    cid = P.players.open_case(pid, "r", "d")
    P.conn.execute("UPDATE aml_cases SET status='escalated' WHERE case_id=?", (cid,))
    assert [c["case_id"] for c in P.players.open_cases(pid)] == [cid]


def test_fm007_only_explicit_admin_resolution_closes_a_case(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    cid = P.players.open_case(pid, "r", "d")
    with pytest.raises(ComplianceError):
        P.bo_resolve_aml_case("admin-a", cid, "cleared", "x")                   # note required
    P.bo_resolve_aml_case("admin-a", cid, "cleared", "documents checked")
    assert P.players.open_cases(pid) == []
    assert any(r["action"] == "aml_case_resolved" for r in P.staff.audit_rows())
    with pytest.raises(ComplianceError):
        P.bo_resolve_aml_case("admin-a", cid, "cleared", "again")               # cannot be resolved twice


def test_fm007_api_roles(tmp_path):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    from conftest import staff_headers
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    c = TestClient(create_app(P))
    pid, w = _held_withdrawal(P)
    fin, adm = staff_headers(c, "finance", "fin1"), staff_headers(c, "admin", "adm1")
    assert c.post(f"/api/backoffice/withdrawals/{w['payment_id']}/review", json={"approve": True}, headers=fin).status_code == 403
    case_id = P.players.open_cases(pid)[0]["case_id"]
    assert c.post(f"/api/backoffice/aml-cases/{case_id}/resolve", json={"outcome": "cleared", "note": "ok ok"}, headers=fin).status_code == 403
    assert c.post(f"/api/backoffice/withdrawals/{w['payment_id']}/review", json={"approve": True}, headers=adm).status_code == 200
    assert P.players.open_cases(pid)                                            # paid, but the case is still open
    assert c.post(f"/api/backoffice/aml-cases/{case_id}/resolve", json={"outcome": "cleared", "note": "ok ok"}, headers=adm).status_code == 200


# ---------------------------------------------------------------- FM-006: credit splitting + segregation of duties
def _tp_cash(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    for n in ("fin-a", "adm-a", "adm-b"):
        P.staff.create_user(n, "a-long-staff-password", "finance" if n.startswith("fin") else "admin")
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    return P, pid


def test_fm006_split_credits_are_capped_cumulatively(tmp_path):
    P, pid = _tp_cash(tmp_path)
    limit = P.config.credit_approval_threshold
    r1 = P.bo_credit("fin-a", pid, limit, "bonus one", "k1")
    assert "txn_id" in r1                                                   # first credit at the threshold goes straight through
    r2 = P.bo_credit("fin-a", pid, 100_00, "bonus two", "k2")
    assert "pending_approval" in r2                                         # any more in 24h needs a second person
    for i in range(3, 10):
        assert "pending_approval" in P.bo_credit("fin-a", pid, 100_00, f"bonus {i}", f"k{i}")
    assert P.wallet.player_balance(pid) == limit


def test_fm006_per_player_cap_applies_across_different_staff(tmp_path):
    P, pid = _tp_cash(tmp_path)
    limit = P.config.credit_approval_threshold
    assert "txn_id" in P.bo_credit("fin-a", pid, limit, "one", "k1")
    assert "pending_approval" in P.bo_credit("adm-a", pid, 100_00, "two", "k2")


def test_fm006_cap_window_rolls_after_24h(tmp_path):
    P, pid = _tp_cash(tmp_path)
    limit = P.config.credit_approval_threshold
    P.bo_credit("fin-a", pid, limit, "one", "k1")
    P.clock.advance(hours=25)
    assert "txn_id" in P.bo_credit("fin-a", pid, 100_00, "two", "k2")


def test_fm006_approved_credits_do_not_consume_the_unapproved_cap(tmp_path):
    P, pid = _tp_cash(tmp_path)
    big = P.bo_credit("fin-a", pid, P.config.credit_approval_threshold + 1, "large", "k1")
    assert "pending_approval" in big
    P.bo_decide("adm-b", big["pending_approval"], True, "ok")
    assert P._unapproved_credit_total(staff="fin-a") == 0


def test_fm006_funder_and_approver_cannot_release_the_payout(tmp_path):
    from casino.compliance import ComplianceError
    P, pid = _tp_cash(tmp_path)
    P.bo_credit("fin-a", pid, 50_000, "stake money", "k1")
    big = P.bo_credit("fin-a", pid, 200_000, "large credit", "k2")
    P.bo_decide("adm-a", big["pending_approval"], True, "ok")              # adm-a approved a credit to this player
    w = P.payments.request_withdrawal(pid, 100_000, "AA", "w1")
    assert w["status"] == "held"
    with pytest.raises(ComplianceError, match="segregation_of_duties"):
        P.bo_review_withdrawal("fin-a", w["payment_id"], True, aml_override=True)      # maker
    with pytest.raises(ComplianceError, match="segregation_of_duties"):
        P.bo_review_withdrawal("adm-a", w["payment_id"], True, aml_override=True)      # approver
    P.bo_review_withdrawal("fin-a", w["payment_id"], False)                              # rejecting (returning funds) is allowed
    w2 = P.payments.request_withdrawal(pid, 10_000, "AA", "w2")
    assert P.bo_review_withdrawal("adm-b", w2["payment_id"], True, aml_override=True)["status"] == "paid"   # an independent person


# ---------------------------------------------------------------- FM-009: stuck payments
def _flaky(P, after_psp: bool):
    """Make the PSP raise on payout: before it records anything (after_psp=False) or after it has paid (after_psp=True)."""
    real = P.psp.payout
    def payout(amount, currency, ref):
        if after_psp:
            real(amount, currency, ref)
        raise ConnectionError("PSP timeout")
    P.psp.payout = payout
    return real


def _cash_withdrawal_ready(P):
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    for _ in range(11):
        P.games.play_game(pid, "coin-flip", 1_000, {"pick": "heads"}, "AA")
    return pid


def _stuck_withdrawal(P, after_psp):
    from casino.compliance import ComplianceError
    pid = _cash_withdrawal_ready(P)
    bal = P.wallet.player_balance(pid)
    real = _flaky(P, after_psp)
    with pytest.raises(ComplianceError, match="payout_unconfirmed"):
        P.payments.request_withdrawal(pid, bal, "AA", "w1")
    P.psp.payout = real
    row = P.conn.execute("SELECT * FROM payments WHERE direction='withdrawal'").fetchone()
    assert row["status"] == "paying"
    return pid, row["payment_id"], bal


def test_fm009_payout_never_reached_psp_funds_return_to_player(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, payment_id, bal = _stuck_withdrawal(P, after_psp=False)
    assert P.wallet.balance(f"player:{pid}:pending_withdrawal") == bal
    from casino.compliance import ComplianceError
    with pytest.raises(ComplianceError, match="too_recent"):                      # FM2-010: not before the grace period
        P.bo_resolve_stuck("adm-a", "payment", payment_id)
    P.clock.advance(minutes=20)
    assert P.bo_resolve_stuck("adm-a", "payment", payment_id)["status"] == "failed"
    with pytest.raises(ComplianceError, match="psp_cancelled"):                   # and a late execution is refused by the PSP
        P.psp.payout(bal, "USD", payment_id)
    assert P.wallet.balance(f"player:{pid}:pending_withdrawal") == 0 and P.wallet.player_balance(pid) >= bal
    assert P.wallet.trial_balance() == 0


def test_fm009_payout_reached_psp_is_booked_not_repaid(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, payment_id, bal = _stuck_withdrawal(P, after_psp=True)
    n_psp = P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
    r = P.bo_resolve_stuck("adm-a", "payment", payment_id)
    assert r["status"] == "paid" and r["psp_reference"]
    assert P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0] == n_psp   # no second payout
    assert P.wallet.balance(f"player:{pid}:pending_withdrawal") == 0


def test_fm009_resolution_is_idempotent_and_only_for_stuck_rows(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    _, payment_id, _ = _stuck_withdrawal(P, after_psp=True)
    P.bo_resolve_stuck("adm-a", "payment", payment_id)
    with pytest.raises(ComplianceError, match="not_stuck"):
        P.bo_resolve_stuck("adm-a", "payment", payment_id)


def test_fm009_ambiguous_psp_records_are_refused(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    _, payment_id, _ = _stuck_withdrawal(P, after_psp=True)
    P.psp._record(payment_id, "withdrawal", 1, "USD")        # a faulty PSP creates a second record for the same merchant reference
    with pytest.raises(ComplianceError, match="psp_(ambiguous|mismatch)"):
        P.bo_resolve_stuck("adm-a", "payment", payment_id)


def test_fm009_stuck_deposit_charged_is_credited_and_uncharged_is_failed(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    real = P.psp.charge
    def charge_then_fail(token, amount, cur, ref):
        real(token, amount, cur, ref); raise ConnectionError("timeout after charge")
    P.psp.charge = charge_then_fail
    with pytest.raises(ComplianceError, match="payment_unconfirmed"):
        P.payments.deposit(pid, 5_000, "tok_visa", "AA", "d1")
    P.psp.charge = lambda *a: (_ for _ in ()).throw(ConnectionError("timeout before charge"))
    with pytest.raises(ComplianceError, match="payment_unconfirmed"):
        P.payments.deposit(pid, 3_000, "tok_visa", "AA", "d2")
    P.psp.charge = real
    assert P.wallet.player_balance(pid) == 0
    pending = {r["amount"]: r["payment_id"] for r in P.conn.execute("SELECT * FROM payments WHERE status='pending'")}
    P.clock.advance(minutes=20)
    assert P.bo_resolve_stuck("adm-a", "payment", pending[5_000])["status"] == "completed"
    assert P.bo_resolve_stuck("adm-a", "payment", pending[3_000])["status"] == "failed"
    assert P.wallet.player_balance(pid) == 5_000


def _sweeps_redemption_stuck(P, after_psp):
    from casino.compliance import ComplianceError
    pid = _sw(P, "R")
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="grant", txn_type="reward", counts_toward_playthrough=False)
    P.sweeps.set_setting("redemption", {"manual_review": False})
    real = _flaky(P, after_psp)
    with pytest.raises(ComplianceError, match="payout_unconfirmed"):
        P.sweeps.redeem(pid, 5_00, "US", "r1")
    P.psp.payout = real
    row = P.conn.execute("SELECT * FROM sweeps_redemptions").fetchone()
    assert row["status"] == "paying"
    return pid, row["redemption_id"]


def test_fm009_stuck_redemption_not_paid_returns_coins(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, rid = _sweeps_redemption_stuck(P, after_psp=False)
    before = P.coins.balances(pid)["sc_redeemable"]
    P.clock.advance(minutes=20)
    assert P.bo_resolve_stuck("adm-a", "redemption", rid)["status"] == "failed"
    assert P.coins.balances(pid)["sc_redeemable"] == before + 5_00


def test_fm009_stuck_redemption_paid_is_booked(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, rid = _sweeps_redemption_stuck(P, after_psp=True)
    assert P.bo_resolve_stuck("adm-a", "redemption", rid)["status"] == "paid"
    assert P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0] == 1


def test_fm009_resolution_needs_a_second_admin_when_two_person_is_on(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    P.staff.create_user("adm-a", "a-long-staff-password", "admin"); P.staff.create_user("adm-b", "a-long-staff-password", "admin")
    _, payment_id, _ = _stuck_withdrawal(P, after_psp=True)
    req = P.bo_resolve_stuck("adm-a", "payment", payment_id)
    assert "pending_approval" in req
    assert P.conn.execute("SELECT status FROM payments WHERE payment_id=?", (payment_id,)).fetchone()[0] == "paying"
    P.bo_decide("adm-b", req["pending_approval"], True, "checked with PSP")
    assert P.conn.execute("SELECT status FROM payments WHERE payment_id=?", (payment_id,)).fetchone()[0] == "paid"


def test_fm009_redemption_fee_cannot_be_100_percent(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    with pytest.raises(ComplianceError):
        P.sweeps.set_setting("redemption", {"fee_pct": 100})


# ---------------------------------------------------------------- FM-017 / FM-018 / FM-045: ledger
import sqlite3


def _ledger_platform(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 5_000, "tok_visa", "AA", "k1")
    P.games.play_game(pid, "coin-flip", 1_000, {"pick": "heads"}, "AA")
    assert P.wallet.verify_chain() == []
    return P, pid


def test_fm017_ledger_is_append_only_in_the_database(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    for sql in ("UPDATE postings SET amount = amount + 1", "DELETE FROM postings", "UPDATE transactions SET txn_type='x'",
                "DELETE FROM transactions"):
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            P.conn.execute(sql)


def _drop_triggers(P):
    for (n,) in P.conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall():
        P.conn.execute(f"DROP TRIGGER {n}")


def test_fm017_unkeyed_recomputed_chain_is_detected(tmp_path):
    """The attack from the audit: edit an amount, then recompute the old unkeyed sha256 chain. The keyed chain defeats it."""
    import hashlib
    P, pid = _ledger_platform(tmp_path)
    _drop_triggers(P)
    acct = f"player:{pid}:cash"
    P.conn.execute("UPDATE postings SET amount = amount + 1000 WHERE account_id=? AND seq=1", (acct,))
    prev = "GENESIS"
    for r in P.conn.execute("SELECT rowid, * FROM postings WHERE account_id=? ORDER BY seq", (acct,)).fetchall():
        h = hashlib.sha256(f"{prev}|{r['txn_id']}|{acct}|{r['amount']}|{r['seq']}".encode()).hexdigest()
        P.conn.execute("UPDATE postings SET prev_hash=?, hash=? WHERE rowid=?", (prev, h, r["rowid"]))
        prev = h
    assert acct in P.wallet.verify_chain()


def test_fm017_transaction_metadata_is_covered_by_the_hash(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    _drop_triggers(P)
    P.conn.execute("UPDATE transactions SET txn_type='admin_adjustment' WHERE txn_type='deposit'")
    assert f"player:{pid}:cash" in P.wallet.verify_chain()


def test_fm017_truncated_tail_is_detected(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    _drop_triggers(P)
    acct = f"player:{pid}:cash"
    last = P.conn.execute("SELECT MAX(seq) FROM postings WHERE account_id=?", (acct,)).fetchone()[0]
    P.conn.execute("DELETE FROM postings WHERE account_id=? AND seq=?", (acct, last))
    assert acct in P.wallet.verify_chain()


def test_fm017_forged_head_is_detected(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    _drop_triggers(P)
    acct = f"player:{pid}:cash"
    last = P.conn.execute("SELECT MAX(seq) FROM postings WHERE account_id=?", (acct,)).fetchone()[0]
    P.conn.execute("DELETE FROM postings WHERE account_id=? AND seq=?", (acct, last))
    P.conn.execute("UPDATE chain_heads SET seq=?, hash=(SELECT hash FROM postings WHERE account_id=? AND seq=?) WHERE account_id=?",
                   (last - 1, acct, last - 1, acct))
    assert acct in P.wallet.verify_chain()                      # head MAC cannot be recomputed without the key


def test_fm017_key_persists_and_old_unkeyed_rows_still_verify(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    assert (tmp_path / "ledger.key").exists() and oct((tmp_path / "ledger.key").stat().st_mode)[-3:] == "600"
    P2 = Platform(tmp_path, server_seed="s", config=Config(two_person=False))      # restart with the same key
    assert P2.wallet.verify_chain() == []
    # legacy rows (hv=0) written before keyed hashes keep verifying under the old formula
    from casino.wallet import Wallet
    from casino.infra import Clock, EventBus
    from casino.infra import connect
    conn = connect(tmp_path / "legacy.db")
    w = Wallet(conn, EventBus(tmp_path / "lake2", Clock()), Clock(), ledger_key=None)
    w.ensure_account("a", "o", "k", "USD"); w.ensure_account("b", "o", "k", "USD")
    w.post(idempotency_key="x", txn_type="t", currency="USD", legs=[("a", 5), ("b", -5)])
    assert w.verify_chain() == []


def test_fm018_same_key_different_payload_is_refused(tmp_path):
    from casino.wallet import IdempotencyConflict
    P, pid = _ledger_platform(tmp_path)
    a = P.admin_credit(pid, 1_000, "one", operator="x", idempotency_key="same")
    assert P.admin_credit(pid, 1_000, "one", operator="x", idempotency_key="same")["txn_id"] == a["txn_id"]   # true replay is fine
    with pytest.raises(IdempotencyConflict):
        P.admin_credit(pid, 2_000, "different amount", operator="x", idempotency_key="same")
    other = P.register("Bob", "1990-01-01", "AA", "JUR-A")["player_id"]
    with pytest.raises(IdempotencyConflict):
        P.admin_credit(other, 1_000, "different player", operator="x", idempotency_key="same")


def test_fm045_cross_currency_posting_is_refused(tmp_path):
    from casino.wallet import LedgerError
    P, pid = _ledger_platform(tmp_path)
    with pytest.raises(LedgerError, match="USD"):
        P.wallet.post(idempotency_key="xc", txn_type="t", currency="EUR",
                      legs=[(f"player:{pid}:cash", -1), ("house:psp_clearing:USD", 1)])


# ---------------------------------------------------------------- FM-019: declined attempts are kept
def test_fm019_declined_payment_attempts_are_recorded(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    for i in range(3):
        with pytest.raises(ComplianceError):
            P.payments.deposit(pid, 1_000, "tok_decline", "AA", f"d{i}")
    rows = P.conn.execute("SELECT * FROM payment_attempts WHERE player_id=?", (pid,)).fetchall()
    assert len(rows) == 3 and {r["outcome"] for r in rows} == {"declined"} and all(r["kind"] == "deposit" for r in rows)
    assert P.conn.execute("SELECT COUNT(*) FROM payments").fetchone()[0] == 0


def test_fm019_declined_store_purchase_is_recorded(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "S")
    with pytest.raises(ComplianceError):
        P.sweeps.purchase(pid, "p499", "tok_decline", "US", "b1")
    assert P.conn.execute("SELECT kind, outcome FROM payment_attempts WHERE player_id=?", (pid,)).fetchone()[:] == ("purchase", "declined")


# ---------------------------------------------------------------- FM-025 / FM-026 / FM-040 / FM-041
def test_fm025_stake_below_minimum_is_refused(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "S")
    for stake in (1, 50, 99):
        with pytest.raises(ComplianceError, match="stake_out_of_range"):
            P.games.play_game(pid, "coin-flip", stake, {"pick": "heads"}, "US", coin="GC")
    assert P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC")["stake"] == 100


def test_fm026_abandoned_multi_step_round_expires_and_unblocks_rotation(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, config=Config(two_person=False))                 # real random seed so rotation is allowed
    for i in range(40):
        pid = _sw(P, f"S{i}")
        r = P.games.play_game(pid, "blackjack", 500, {}, "US", coin="GC")
        if r["status"] == "open":
            break
    assert r["status"] == "open"
    with pytest.raises(ComplianceError, match="round_in_progress"):
        P.games.rotate_seed()
    P.clock.advance(hours=25)
    assert P.games.rotate_seed()["revealed_seed_id"] is not None
    row = P.conn.execute("SELECT payout, outcome FROM game_rounds WHERE round_id=?", (r["round_id"],)).fetchone()
    assert row["payout"] in (0, 500, 1000) and "expired" in row["outcome"]        # the hand stands: lost, push or won (FM3-025)
    assert P.conn.execute("SELECT COUNT(*) FROM open_rounds").fetchone()[0] == 0
    assert P.wallet.trial_balance() == 0


def test_fm040_suspended_player_cannot_be_paid_on_approval(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    w = P.payments.request_withdrawal(pid, 9_000, "AA", "w1")
    P.players.set_suspended(pid, "fraud review")
    with pytest.raises(ComplianceError, match="account_suspended"):
        P.payments.review_withdrawal(w["payment_id"], True, aml_override=True)
    assert P.payments.review_withdrawal(w["payment_id"], False)["status"] == "rejected"      # rejecting returns the funds


def test_fm040_suspended_player_redemption_cannot_be_approved(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "S")
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="g", txn_type="reward", counts_toward_playthrough=False)
    rid = P.sweeps.redeem(pid, 5_00, "US", "r1")["redemption_id"]
    P.players.set_suspended(pid, "fraud review")
    with pytest.raises(ComplianceError, match="account_suspended"):
        P.sweeps.review_redemption("adm", rid, True)


def test_fm041_hold_reason_is_persisted_and_shown_to_reviewers(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    w = P.payments.request_withdrawal(pid, 9_000, "AA", "w1")
    assert w["hold_reason"] == "low_wagering_before_withdrawal"
    from fastapi.testclient import TestClient
    from casino.api import create_app
    from conftest import staff_headers
    c = TestClient(create_app(P))
    held = c.get("/api/backoffice/summary", headers=staff_headers(c, "finance", "finance1")).json()["withdrawals_held"]
    assert held[0]["hold_reason"] == "low_wagering_before_withdrawal" and held[0]["open_aml_cases"] == 1
    held = c.get("/api/backoffice/summary", headers=staff_headers(c, "viewer", "viewer1")).json()["withdrawals_held"]
    assert held[0]["hold_reason"] == "held"                                        # reasons are not for viewers (FM3-055)


# ---------------------------------------------------------------- batch 2: FM-031 / FM-032 / FM-033 / FM-034 / FM-043
def _client(tmp_path, **cfg):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, **cfg))
    return TestClient(create_app(P)), P


def _signup(c, name="alice", pw="correct-horse-1", **kw):
    return c.post("/api/signup", json={"username": name, "password": pw, "name": name.title(), "dob": "1990-01-01",
                                       "jurisdiction": "JUR-A", **kw})


def test_fm031_xff_leftmost_is_ignored_behind_one_trusted_proxy(tmp_path):
    c, P = _client(tmp_path, trust_proxy=True, trusted_proxy_hops=1, signups_per_hour=3)
    for i in range(3):                                     # attacker rotates the forged leftmost XFF entry
        r = c.post("/api/signup", json={"username": f"u{i}abc", "password": "correct-horse-1", "name": "A", "dob": "1990-01-01",
                                        "jurisdiction": "JUR-A"}, headers={"X-Forwarded-For": f"9.9.9.{i}, 1.2.3.4"})
        assert r.status_code == 201
    r = c.post("/api/signup", json={"username": "u9abc", "password": "correct-horse-1", "name": "A", "dob": "1990-01-01",
                                    "jurisdiction": "JUR-A"}, headers={"X-Forwarded-For": "8.8.8.8, 1.2.3.4"})
    assert r.status_code == 429                            # same real client (rightmost entry) -> limited despite rotating the left


def test_fm031_stranger_cannot_lock_out_a_victim(tmp_path):
    c, P = _client(tmp_path, trust_proxy=True, trusted_proxy_hops=1)
    assert _signup(c, "victim1").status_code == 201
    for _ in range(8):                                     # attacker from address A hammers the victim's username
        c.post("/api/login", json={"username": "victim1", "password": "wrong-password-x"}, headers={"X-Forwarded-For": "6.6.6.6"})
    ok = c.post("/api/login", json={"username": "victim1", "password": "correct-horse-1"}, headers={"X-Forwarded-For": "7.7.7.7"})
    assert ok.status_code == 200                           # the real user, from another address, can still log in
    locked = c.post("/api/login", json={"username": "victim1", "password": "correct-horse-1"}, headers={"X-Forwarded-For": "6.6.6.6"})
    assert locked.status_code == 429                       # the attacker's own address stays blocked


def test_fm032_password_minimum_and_hash_upgrade(tmp_path):
    from casino.compliance import ComplianceError
    c, P = _client(tmp_path)
    assert _signup(c, "shorty", pw="123456789").status_code == 422          # 9 chars
    assert _signup(c, "okuser", pw="1234567890").status_code == 201         # 10 chars
    # an account from before the upgrade (200k iterations) verifies and is re-hashed at 600k on login
    import hashlib, secrets
    salt = secrets.token_hex(16)
    legacy = hashlib.pbkdf2_hmac("sha256", b"legacy-password-1", bytes.fromhex(salt), 200_000).hex()
    P.conn.execute("UPDATE users SET salt=?, pw_hash=?, iters=200000 WHERE username='okuser'", (salt, legacy))
    assert c.post("/api/login", json={"username": "okuser", "password": "legacy-password-1"}).status_code == 200
    assert P.conn.execute("SELECT iters FROM users WHERE username='okuser'").fetchone()[0] == 600_000
    assert c.post("/api/login", json={"username": "okuser", "password": "legacy-password-1"}).status_code == 200


def test_fm032_login_does_hash_work_for_unknown_usernames(tmp_path):
    import time
    c, P = _client(tmp_path)
    _signup(c, "realone")
    def t(user):
        t0 = time.perf_counter()
        c.post("/api/login", json={"username": user, "password": "wrong-password-x"}, headers={"X-Forwarded-For": user})
        return time.perf_counter() - t0
    known, unknown = min(t("realone") for _ in range(2)), min(t("nobodyhere") for _ in range(2))
    assert unknown > known * 0.5, (known, unknown)         # an unknown name is not answered in a fraction of the time


def test_fm043_change_password_revokes_other_sessions(tmp_path):
    c, P = _client(tmp_path)
    t1 = _signup(c, "pwuser1").json()["token"]
    t2 = c.post("/api/login", json={"username": "pwuser1", "password": "correct-horse-1"}).json()["token"]
    h1, h2 = {"Authorization": "Bearer " + t1}, {"Authorization": "Bearer " + t2}
    assert c.post("/api/change-password", json={"old_password": "wrong-password-x", "new_password": "a-brand-new-pass"}, headers=h1).status_code == 401
    assert c.post("/api/change-password", json={"old_password": "correct-horse-1", "new_password": "short"}, headers=h1).status_code == 422
    r = c.post("/api/change-password", json={"old_password": "correct-horse-1", "new_password": "a-brand-new-pass"}, headers=h1)
    assert r.status_code == 200 and r.json()["other_sessions_revoked"] == 1
    assert c.get("/api/me", headers=h1).status_code == 200            # the session that changed it stays
    assert c.get("/api/me", headers=h2).status_code == 401            # every other session is gone
    assert c.post("/api/login", json={"username": "pwuser1", "password": "correct-horse-1"}).status_code == 401
    assert c.post("/api/login", json={"username": "pwuser1", "password": "a-brand-new-pass"}).status_code == 200


def test_fm043_logout_everywhere(tmp_path):
    c, P = _client(tmp_path)
    t1 = _signup(c, "pwuser2").json()["token"]
    t2 = c.post("/api/login", json={"username": "pwuser2", "password": "correct-horse-1"}).json()["token"]
    h1, h2 = {"Authorization": "Bearer " + t1}, {"Authorization": "Bearer " + t2}
    assert c.post("/api/logout-everywhere", headers=h1).json()["revoked"] == 1
    assert c.get("/api/me", headers=h2).status_code == 401 and c.get("/api/me", headers=h1).status_code == 200


def test_fm033_viewer_sees_masked_identity_and_no_ledger(tmp_path):
    from conftest import staff_headers
    c, P = _client(tmp_path)
    pid = P.register("Ann Smith", "1985-06-15", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 5_000, "tok_visa", "AA", "k1")
    viewer, support = staff_headers(c, "viewer", "viewer1"), staff_headers(c, "support", "support1")
    v = c.get(f"/api/backoffice/players/{pid}", headers=viewer).json()
    assert v["name"] == "A*** S***" and v["dob"] == "1985-**-**" and v["ledger"] == [] and v["recent_rounds"] == []
    s = c.get(f"/api/backoffice/players/{pid}", headers=support).json()
    assert s["name"] == "Ann Smith" and s["dob"] == "1985-06-15" and s["ledger"]
    lst = c.get("/api/backoffice/players", headers=viewer).json()
    assert all("Smith" not in (r["name"] or "") for r in lst)


def test_fm034_config_defaults_fail_closed(monkeypatch):
    for k in ("CASINO_ENV", "CASINO_SWEEPS_ONLY"):
        monkeypatch.delenv(k, raising=False)
    cfg = Config.from_env()
    assert cfg.env == "prod" and cfg.sweeps_only is True
    assert cfg.startup_problems(staff_count=0)                         # unconfirmed mocks / no staff -> refuses to start
    monkeypatch.setenv("CASINO_ENV", "dev")
    assert Config.from_env().env == "dev"


# ---------------------------------------------------------------- FM-028: monitor catches a game that pays more than 100%
def _fill_rounds(P, pid, game_id, n, payout_for):
    for i in range(n):
        P.games._record_round(f"r-{game_id}-{i}", pid, game_id, 1_000, payout_for(i), {}, {}, P.clock.now().isoformat(),
                              "h", i, "cs", None, "cash")


def test_fm028_monitor_flags_any_game_returning_more_than_100_percent(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    with P.wallet.atomic():
        _fill_rounds(P, pid, "leaky-slot", 4_000, lambda i: 2_300 if i % 10 < 5 else 0)     # ~115% return, no EXPECTED_RTP entry
        _fill_rounds(P, pid, "fair-slot", 4_000, lambda i: 1_900 if i % 20 < 10 else 100)   # ~100% exactly: no alert
        _fill_rounds(P, pid, "tight-slot", 4_000, lambda i: 1_920 if i % 20 < 10 else 0)    # ~96%: no alert
    keys = {a["key"] for a in P.monitor.run_once()["alerts"]}
    assert "house_negative:leaky-slot" in keys
    assert "house_negative:tight-slot" not in keys and "house_negative:fair-slot" not in keys


# ---------------------------------------------------------------- FM-022: per-round max win
def test_fm022_win_is_capped_at_200x_max_stake(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    cfg = P.jurisdictions["JUR-A"]
    cap = cfg["max_stake"] * 200
    out = {}
    assert P.games._cap_payout(cfg, cap + 12_345, out) == cap and out["capped"] and out["uncapped_payout"] == cap + 12_345
    out2 = {}
    assert P.games._cap_payout(cfg, cap - 1, out2) == cap - 1 and "capped" not in out2
    custom = {**cfg, "max_win": 5_000}
    assert P.games._cap_payout(custom, 9_999, {}) == 5_000


# ---------------------------------------------------------------- FM-023: server seed is not stored in the database
def test_fm023_server_seed_is_not_in_the_database_and_is_stable_across_restarts(tmp_path):
    import hashlib
    P = Platform(tmp_path, config=Config(two_person=False))                  # real (random) seed
    stored = P.conn.execute("SELECT seed, seed_hash FROM server_seeds").fetchone()
    assert stored["seed"].startswith("enc1:")                                # only a salt is on disk
    assert P.games.server_seed not in str(P.conn.execute("SELECT * FROM server_seeds").fetchall())
    assert hashlib.sha256(P.games.server_seed.encode()).hexdigest() == stored["seed_hash"]
    pid = _sw(P, "S")
    r1 = P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", client_seed="x", coin="GC")
    P2 = Platform(tmp_path, config=Config(two_person=False))                 # restart: same seed re-derived from the key file
    assert P2.games.server_seed == P.games.server_seed and P2.games.server_seed_hash == r1["server_seed_hash"]


def test_fm023_revealed_seed_matches_the_published_hash_and_replays_rounds(tmp_path):
    import hashlib
    from casino.games import roll
    P = Platform(tmp_path, config=Config(two_person=False))
    pid = _sw(P, "S")
    r = P.games.play_game(pid, "dice-over-under", 100, {"target": 50}, "US", client_seed="mine", coin="GC")
    rev = P.games.rotate_seed()
    assert hashlib.sha256(rev["revealed_seed"].encode()).hexdigest() == r["server_seed_hash"]
    assert roll(rev["revealed_seed"], P.games._entropy_seed(pid, "mine"), r["nonce"]) == r["outcome"]["roll"]
    listed = {s["seed_id"]: s for s in P.games.fairness()["seeds"]}
    assert listed[rev["revealed_seed_id"]]["seed"] == rev["revealed_seed"]
    assert [s for s in listed.values() if s["revealed_at"] is None][0]["seed"] is None        # active seed stays hidden


# ---------------------------------------------------------------- LOW items: FM-046 / 047 / 048 / 050 / 053 / 055 / 058
def test_fm048_fm055_money_fields_are_strict_and_bounded(tmp_path):
    c, P = _client(tmp_path)
    h = {"Authorization": "Bearer " + _signup(c, "fuzzer1").json()["token"]}
    for bad in (True, False, 1.5, "100", 2**70, -5, 0, None):
        r = c.post("/api/play", json={"game_id": "coin-flip", "stake": bad, "params": {"pick": "heads"}}, headers=h)
        assert r.status_code == 422, (bad, r.status_code)
        r = c.post("/api/deposit", json={"amount": bad, "idempotency_key": "k"}, headers=h)
        assert r.status_code == 422, (bad, r.status_code)
    assert c.post("/api/deposit-limit", json={"daily_deposit_limit": 2**70}, headers=h).status_code == 422
    assert c.post("/api/self-exclusion", json={"days": True}, headers=h).status_code == 422


def test_fm048_malformed_claim_kinds_are_client_errors(tmp_path):
    from casino.api import create_app
    from fastapi.testclient import TestClient
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, sweeps_only=True))
    c = TestClient(create_app(P))
    r = c.post("/api/signup", json={"username": "claimer1", "password": "correct-horse-1", "name": "C", "dob": "1990-01-01",
                                    "jurisdiction": "US-SWEEPS", "state": "TX"})
    h = {"Authorization": "Bearer " + r.json()["token"]}
    for kind in ("level:abc", "level:", "level:99999999999999999999999", "level:-1", "task:", "task:zzz", "nonsense", ""):
        assert c.post("/api/rewards/claim", json={"kind": kind}, headers=h).status_code in (404, 409, 422, 403), kind


def test_fm047_security_headers_include_csp(tmp_path):
    c, P = _client(tmp_path)
    for path in ("/", "/backoffice", "/api/config"):
        csp = c.get(path).headers["content-security-policy"]
        assert "object-src 'none'" in csp and "frame-ancestors 'none'" in csp and "default-src 'self'" in csp


def test_fm046_failed_registration_publishes_nothing_and_creates_nothing(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    before = P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0]
    real = P.sweeps.enroll
    def boom(*a, **k):
        raise RuntimeError("enrolment failed")
    P.sweeps.enroll = boom
    published = []
    real_pub = P.bus.publish
    P.bus.publish = lambda topic, payload, **kw: (published.append(topic), real_pub(topic, payload, **kw))[1]
    with pytest.raises(RuntimeError):
        P.register("Sw", "1990-01-01", "US", "US-SWEEPS", "TX")
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == before          # rolled back
    assert not [t for t in published if t.startswith("player.")]                           # and no event escaped
    P.sweeps.enroll = real
    P.register("Sw", "1990-01-01", "US", "US-SWEEPS", "TX")
    assert "player.registered" in published


def test_fm053_claim_only_translates_duplicate_key_errors(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "S")
    P.sweeps._claim(pid, "wheel", "2030-01-01", 0, 0)
    with pytest.raises(ComplianceError, match="already_claimed"):
        P.sweeps._claim(pid, "wheel", "2030-01-01", 0, 0)
    import sqlite3 as _s
    real = P.sweeps.conn
    class Broken:
        def __getattr__(self, n): return getattr(real, n)
        def execute(self, sql, *a):
            if "sweeps_claims" in sql:
                raise _s.OperationalError("disk I/O error")
            return real.execute(sql, *a)
    P.sweeps.conn = Broken()
    with pytest.raises(_s.OperationalError):                                               # a real fault is no longer reported as "already claimed"
        P.sweeps._claim(pid, "wheel", "2030-01-02", 0, 0)


def test_fm058_per_player_throttles(tmp_path):
    c, P = _client(tmp_path, plays_per_minute=5, money_ops_per_minute=3)
    h = {"Authorization": "Bearer " + _signup(c, "botuser1").json()["token"]}
    codes = [c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}}, headers=h).status_code for _ in range(7)]
    assert codes[:5].count(201) + codes[:5].count(402) == 5 and codes[5:] == [429, 429]
    codes = [c.post("/api/deposit", json={"amount": 100, "idempotency_key": f"k{i}"}, headers=h).status_code for i in range(5)]
    assert codes[3:] == [429, 429]
    other = {"Authorization": "Bearer " + _signup(c, "botuser2").json()["token"]}
    assert c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}}, headers=other).status_code in (201, 402)   # others unaffected


def test_fm050_staff_reset_rules(tmp_path):
    import subprocess, sys, os
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    P.staff.create_user("opsadmin", "a-long-staff-password", "admin")
    P.conn.execute("UPDATE staff_users SET active=0 WHERE username='opsadmin'")
    env = {**os.environ, "CASINO_DATA_DIR": str(tmp_path)}
    def run(*args, pw="another-long-password"):
        return subprocess.run([sys.executable, "tools/create_staff.py", "--data-dir", str(tmp_path), *args], input=f"{pw}\n{pw}\n",
                              capture_output=True, text=True, env=env)
    out = run("--username", "ghostuser", "--reset")
    assert out.returncode != 0 and "No staff account" in (out.stdout + out.stderr)
    out = run("--username", "opsadmin", "--reset")
    assert out.returncode != 0 and "disabled" in (out.stdout + out.stderr)


# ================================================================ ROUND 2: FM2-001 (RNG grammar) and FM2-002 (payout races)
def test_fm2_001_rng_messages_are_injective_across_purposes_nonces_blocks_and_hostile_seeds():
    """Property test: no two distinct (purpose, entropy, nonce, block) tuples may share a message - including seeds with ':' '|' digits."""
    import itertools
    from casino import rng
    seen = {}
    seeds = ["k", "k:1", "k:1:0", "k|floats|1", "1", "", "0:", "3:abc", "k:boost", "k:boost:1", "9|k", "v2|stream|1:k|0"]
    for purpose, e, n, b in itertools.product(rng.PURPOSES, seeds, range(0, 4), (None, 0, 1, 2)):
        if b is not None and purpose not in ("stream", "boost"):
            continue
        m = rng.message(purpose, e, n, b)
        assert m not in seen, f"collision: {(purpose, e, n, b)} vs {seen[m]}"
        seen[m] = (purpose, e, n, b)
    assert len(seen) > 400


def test_fm2_001_the_published_exploit_no_longer_predicts_later_rounds():
    """TS2-017: a rocket-crash round with seed 'k:1' used to reveal the digest of a roulette round with seed 'k'."""
    from casino import rng
    from casino.games import floats
    from casino.slots import stream
    pid_entropy = lambda cs: f"36:{'p' * 36}|{cs}"
    f = floats("srv", pid_entropy("k:1"), 0)                               # what the attacker sees at nonce 0
    s = next(stream("srv", pid_entropy("k"), 1))                           # block 0 of the later stream round
    assert s not in f
    assert rng.digest("srv", "floats", pid_entropy("k:1"), 0) != rng.digest("srv", "stream", pid_entropy("k"), 1, 0)
    # the ':boost' derivation is a distinct purpose, not an aliasable suffix
    assert rng.digest("srv", "boost", pid_entropy("k"), 3, 0) != rng.digest("srv", "stream", pid_entropy("k:boost"), 3, 0)


def test_fm2_001_end_to_end_preview_attack_fails_against_the_service(tmp_path):
    P = Platform(tmp_path, config=Config(two_person=False))                  # real random seed
    # client seeds containing ':' are refused outright (secondary defence) ...
    from casino.compliance import ComplianceError
    pid = _sw(P, "Z")
    for bad in ("k:1", "k|1", "k 1", "é", "k" * 65):
        with pytest.raises(ComplianceError, match="invalid_params"):
            P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", client_seed=bad, coin="GC")
    # ... and the API refuses them with a 422
    c, P2 = _client(tmp_path / "api")
    h = {"Authorization": "Bearer " + _signup(c, "rngtest1").json()["token"]}
    assert c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "client_seed": "k:1"}, headers=h).status_code == 422


def test_fm2_001_old_seed_is_retired_at_startup(tmp_path):
    P = Platform(tmp_path, config=Config(two_person=False))
    P.conn.execute("UPDATE server_seeds SET grammar=1")                       # simulate a database written before the fix
    old_id = P.games.seed_id
    P2 = Platform(tmp_path, config=Config(two_person=False))
    assert P2.games.seed_id != old_id
    rows = {r["seed_id"]: r for r in P2.conn.execute("SELECT * FROM server_seeds").fetchall()}
    assert rows[old_id]["revealed_at"] is not None and rows[P2.games.seed_id]["grammar"] == 2


def _two_platforms(tmp_path):
    a = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    b = Platform(tmp_path, server_seed="s", config=Config(two_person=False))          # a second "process" on the same database
    return a, b


def _held_cash_withdrawal(P):
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    w = P.payments.request_withdrawal(pid, 9_000, "AA", "w1")
    assert w["status"] == "held"
    return pid, w["payment_id"]


@pytest.mark.parametrize("first,second", [(True, False), (True, True), (False, True), (False, False)])
def test_fm2_002_second_decision_on_the_same_withdrawal_loses(tmp_path, first, second):
    """Two Platform objects on one database stand in for two processes: the second decision must fail, with no second payout/refund."""
    from casino.compliance import ComplianceError
    A, B = _two_platforms(tmp_path)
    pid, payment_id = _held_cash_withdrawal(A)
    A.payments.review_withdrawal(payment_id, first, aml_override=True)
    with pytest.raises(ComplianceError, match="not_held"):
        B.payments.review_withdrawal(payment_id, second, aml_override=True)
    n_psp = A.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
    assert n_psp == (1 if first else 0)
    assert A.wallet.balance(f"player:{pid}:pending_withdrawal") == 0 and A.wallet.trial_balance() == 0


def test_fm2_002_threads_racing_approve_and_reject(tmp_path):
    import threading
    from casino.compliance import ComplianceError
    for trial in range(15):
        d = tmp_path / f"t{trial}"
        A = Platform(d, server_seed="s", config=Config(two_person=False))
        pid, payment_id = _held_cash_withdrawal(A)
        results = []
        def go(approve):
            B = Platform(d, server_seed="s", config=Config(two_person=False))      # own connection, like a separate process
            try:
                B.payments.review_withdrawal(payment_id, approve, aml_override=True); results.append("ok")
            except ComplianceError as e:
                results.append(e.code)
            except Exception as e:           # SQLite 'database is locked' is acceptable; a double effect is not
                results.append(type(e).__name__)
        ts = [threading.Thread(target=go, args=(a,)) for a in (True, False)]
        [t.start() for t in ts]; [t.join() for t in ts]
        assert results.count("ok") <= 1, results
        paid = A.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
        status = A.conn.execute("SELECT status FROM payments WHERE payment_id=?", (payment_id,)).fetchone()[0]
        assert not (paid and status == "rejected"), (paid, status)
        assert A.wallet.balance(f"player:{pid}:pending_withdrawal") >= 0 and A.wallet.trial_balance() == 0


def test_fm2_002_second_redemption_approval_loses_and_pays_once(tmp_path):
    from casino.compliance import ComplianceError
    A, B = _two_platforms(tmp_path)
    pid = _sw(A, "R")
    with A.wallet.atomic():
        A.coins.issue(pid, "SC", 10_00, key="g", txn_type="reward", counts_toward_playthrough=False)
    rid = A.sweeps.redeem(pid, 5_00, "US", "r1")["redemption_id"]
    A.sweeps.review_redemption("adm1", rid, True)
    with pytest.raises(ComplianceError, match="not_pending"):
        B.sweeps.review_redemption("adm2", rid, True)
    with pytest.raises(ComplianceError, match="not_pending"):
        B.sweeps.review_redemption("adm2", rid, False)
    assert A.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0] == 1
    assert A.conn.execute("SELECT COUNT(*) FROM transactions WHERE txn_type='redemption_paid'").fetchone()[0] == 1


def test_fm2_002_psp_payout_is_idempotent_per_payment_reference(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    r1 = P.psp.payout(5_000, "USD", "pay-1")
    assert P.psp.payout(5_000, "USD", "pay-1") == r1                           # asking twice moves money once
    assert P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE merchant_ref='pay-1'").fetchone()[0] == 1
    with pytest.raises(ComplianceError, match="psp_mismatch"):
        P.psp.payout(9_999, "USD", "pay-1")


def test_fm2_002_daily_deposit_limit_holds_across_two_processes(tmp_path):
    from casino.compliance import ComplianceError
    A, B = _two_platforms(tmp_path)
    pid = A.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    limit = A.players.get(pid)["daily_deposit_limit"]
    # B's PSP call is in flight (pending row exists) when A tries to use the same allowance
    real = B.psp.charge
    def slow_charge(*a, **k):
        with pytest.raises(ComplianceError, match="deposit_limit_exceeded"):
            A.payments.deposit(pid, limit, "tok_visa", "AA", "second")
        return real(*a, **k)
    B.psp.charge = slow_charge
    B.payments.deposit(pid, limit, "tok_visa", "AA", "first")
    assert A.wallet.player_balance(pid) == limit


def test_fm2_002_single_writer_lock_refuses_a_second_process(tmp_path):
    cfg = lambda: Config(two_person=False, single_writer=True)
    first = Platform(tmp_path, server_seed="s", config=cfg())
    with pytest.raises(SystemExit, match="Another process"):
        Platform(tmp_path, server_seed="s", config=cfg())
    assert first.wallet.verify_chain() == []


def test_fm2_env_allow_list(monkeypatch):
    monkeypatch.setenv("CASINO_ENV", "production")
    with pytest.raises(SystemExit, match="must be 'dev' or 'prod'"):
        Config.from_env()
    for ok in ("dev", "prod", " PROD "):
        monkeypatch.setenv("CASINO_ENV", ok)
        assert Config.from_env().env == ok.strip().lower()
    assert Config.from_env().single_writer is True


def test_fm2_006_missing_ledger_key_is_not_silently_replaced(tmp_path, monkeypatch):
    monkeypatch.delenv("CASINO_LEDGER_KEY", raising=False)
    P = Platform(tmp_path, config=Config(two_person=False))
    P.register("Ann", "1990-01-01", "AA", "JUR-A")
    P.payments.deposit(P.conn.execute("SELECT player_id FROM players").fetchone()[0], 1_000, "tok_visa", "AA", "k")
    (tmp_path / "ledger.key").unlink()
    with pytest.raises(SystemExit, match="missing"):
        Platform(tmp_path, config=Config(two_person=False))


# ================================================================ ROUND 2 mediums, batch A
# ---- FM2-005: keyed-chain downgrade, drifted cache, emptied account
def _drop_all_triggers(P):
    for (n,) in P.conn.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall():
        P.conn.execute(f"DROP TRIGGER {n}")


def test_fm2_005_downgrading_a_posting_to_unkeyed_format_is_detected(tmp_path):
    import hashlib
    P, pid = _ledger_platform(tmp_path)
    _drop_all_triggers(P)
    acct = f"player:{pid}:cash"
    prev = "GENESIS"
    P.conn.execute("UPDATE postings SET amount = amount + 5000 WHERE account_id=? AND seq=1", (acct,))
    for r in P.conn.execute("SELECT rowid, * FROM postings WHERE account_id=? ORDER BY seq", (acct,)).fetchall():
        h = hashlib.sha256(f"{prev}|{r['txn_id']}|{acct}|{r['amount']}|{r['seq']}".encode()).hexdigest()
        P.conn.execute("UPDATE postings SET prev_hash=?, hash=?, hv=0 WHERE rowid=?", (prev, h, r["rowid"]))   # whole account downgraded
        prev = h
    P.conn.execute("DELETE FROM chain_heads WHERE account_id=?", (acct,))
    assert acct in P.wallet.verify_chain()


def test_fm2_005_a_forged_legacy_cutoff_is_detected(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    _drop_all_triggers(P)
    P.conn.execute("UPDATE ledger_meta SET value='999999999' WHERE name='legacy_cutoff'")      # pretend everything is legacy
    assert "ledger_meta" in P.wallet.verify_chain()


def test_fm2_005_cached_balance_drift_and_emptied_accounts_are_detected(tmp_path):
    P, pid = _ledger_platform(tmp_path)
    acct = f"player:{pid}:cash"
    P.conn.execute("UPDATE account_balances SET balance = balance + 4000000 WHERE account_id=?", (acct,))
    assert acct in P.wallet.verify_chain()                                                       # inflated cache
    P.conn.execute("UPDATE account_balances SET balance = balance - 4000000 WHERE account_id=?", (acct,))
    assert P.wallet.verify_chain() == []
    _drop_all_triggers(P)
    P.conn.execute("DELETE FROM postings WHERE account_id=?", (acct,))
    P.conn.execute("DELETE FROM account_balances WHERE account_id=?", (acct,))
    assert acct in P.wallet.verify_chain()                                                       # whole history removed


def test_fm2_005_legacy_database_upgrade_still_verifies(tmp_path):
    """A database written without a key (hv=0) is adopted: its rows are legacy, new rows are keyed, and it still verifies."""
    from casino.infra import connect, Clock, EventBus
    from casino.wallet import Wallet
    conn = connect(tmp_path / "legacy2.db")
    w0 = Wallet(conn, EventBus(tmp_path / "lk", Clock()), Clock(), ledger_key=None)
    w0.ensure_account("a", "o", "k", "USD"); w0.ensure_account("b", "o", "k", "USD")
    w0.post(idempotency_key="x1", txn_type="t", currency="USD", legs=[("a", 5), ("b", -5)])
    with pytest.raises(Exception, match="CASINO_ADOPT_LEGACY"):                                  # never silently (FM3-002)
        Wallet(conn, EventBus(tmp_path / "lk", Clock()), Clock(), ledger_key=b"k" * 32)
    w1 = Wallet(conn, EventBus(tmp_path / "lk", Clock()), Clock(), ledger_key=b"k" * 32, adopt_legacy=True)
    w1.post(idempotency_key="x2", txn_type="t", currency="USD", legs=[("a", 7), ("b", -7)])
    assert w1.verify_chain() == []
    assert [r[0] for r in conn.execute("SELECT hv FROM postings WHERE account_id='a' ORDER BY seq")] == [0, 2]            # version 2 since FM3-039
    conn.execute("DROP TRIGGER postings_no_update")
    conn.execute("UPDATE postings SET hv=0 WHERE account_id='a' AND seq=2")                      # downgrade the keyed row
    assert "a" in w1.verify_chain()


# ---- FM2-007: no false alarms from a concurrent verifier
def test_fm2_007_concurrent_verification_never_flags_an_untampered_ledger(tmp_path):
    import threading
    from casino.infra import connect
    from casino.wallet import verify_chains
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "S")
    stop, false_alarms, checks = threading.Event(), [], [0]
    key = P.wallet._key
    def verifier():
        conn = connect(tmp_path / "casino.db")                      # a separate connection, like the monitor
        while not stop.is_set():
            bad = verify_chains(conn, key)
            checks[0] += 1
            if bad:
                false_alarms.append(bad)
    t = threading.Thread(target=verifier); t.start()
    try:
        for i in range(250):
            P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", client_seed=f"s{i}", coin="GC")
    finally:
        stop.set(); t.join()
    assert checks[0] > 20 and false_alarms == []


# ---- FM2-008 / FM2-010 / FM2-011 / FM2-012
def test_fm2_008_approver_sees_current_and_proposed_values(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    P.staff.create_user("adm-a", "a-long-staff-password", "admin")
    new = [{"gc": 5_000_00, "sc": 99_00, "w": 1}]
    req = P.bo_set_sweeps_setting("adm-a", "wheel", new)
    a = P.staff.get_approval(req["pending_approval"])
    assert "99" in a["summary"] and "->" in a["summary"]                          # summary carries old -> new
    assert a["payload"]["value"] == new and a["payload"]["current"] == P.sweeps.settings()["wheel"]
    assert any(x["payload"].get("current") is not None for x in P.staff.list_approvals("pending"))


def test_fm2_011_amoe_approver_cannot_release_that_players_payout(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    pid = _sw(P, "Fin")
    P.sweeps.set_setting("playthrough_x", 0)                                         # keep this test about segregation, not play-through
    P.conn.execute("INSERT INTO sweeps_amoe (request_id, player_id, code, status, sc, created_at) VALUES ('rq1', ?, 'CODE1', 'issued', 500, ?)",
                   (pid, P.clock.now().isoformat()))
    P.bo_review_amoe("fin-x", "rq1", True, "card received")
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="g1", txn_type="reward", counts_toward_playthrough=False)
    rid = P.sweeps.redeem(pid, 5_00, "US", "r1")["redemption_id"]
    with pytest.raises(ComplianceError, match="segregation_of_duties"):
        P.bo_review_redemption("fin-x", rid, True)                                  # the same person who minted the SC
    assert P.bo_review_redemption("fin-y", rid, True)["status"] == "paid"           # an independent person can
    assert P._unapproved_credit_total(staff="fin-x") == 0                           # AMOE does not eat the staff-credit cap


def test_fm2_012_pending_review_redemption_rechecks_aml_cases(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "Aml")
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="g", txn_type="reward", counts_toward_playthrough=False)
    rid = P.sweeps.redeem(pid, 5_00, "US", "r1")["redemption_id"]                    # no case yet: pending_review
    assert P.sweeps.get_redemption(rid)["status"] == "pending_review"
    P.players.open_case(pid, "manual", "opened after the request")
    with pytest.raises(ComplianceError, match="aml_case_open"):
        P.sweeps.review_redemption("fin", rid, True)
    assert P.sweeps.review_redemption("adm", rid, True, aml_override=True)["status"] == "paid"
    assert P.players.open_cases(pid)                                                 # still open afterwards


def test_fm2_012_api_requires_admin_when_a_case_exists(tmp_path):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    from conftest import staff_headers
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, sweeps_only=True))
    P.sweeps.set_setting("redemption", {"min_sc": 0})
    c = TestClient(create_app(P))
    r = c.post("/api/signup", json={"username": "amlpl1", "password": "correct-horse-1", "name": "A", "dob": "1990-01-01",
                                    "jurisdiction": "US-SWEEPS", "state": "TX"})
    pid = r.json()["player"]["player_id"]
    h = {"Authorization": "Bearer " + r.json()["token"]}
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="g", txn_type="reward", counts_toward_playthrough=False)
    rid = c.post("/api/redeem", json={"amount": 5_00, "idempotency_key": "k1"}, headers=h).json()["redemption_id"]
    P.players.open_case(pid, "manual", "x")
    fin, adm = staff_headers(c, "finance", "fin12"), staff_headers(c, "admin", "adm12")
    assert c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=fin).status_code == 403
    assert c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=adm).status_code == 200


# ---- FM2-009: stuck coin purchases
def _stuck_purchase(P, after_psp):
    from casino.compliance import ComplianceError
    pid = _sw(P, "Buyer")
    real = P.psp.charge
    def charge(token, amount, cur, ref):
        if after_psp:
            real(token, amount, cur, ref)
        raise ConnectionError("PSP timeout")
    P.psp.charge = charge
    with pytest.raises(ComplianceError, match="payment_unconfirmed"):
        P.sweeps.purchase(pid, "p499", "tok_visa", "US", "b1")
    P.psp.charge = real
    row = P.conn.execute("SELECT * FROM sweeps_purchases").fetchone()
    assert row["status"] == "pending"
    return pid, row["purchase_id"]


def test_fm2_009_charged_but_unconfirmed_purchase_gets_its_coins(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, purchase_id = _stuck_purchase(P, after_psp=True)
    before = P.coins.balances(pid)["gc"]
    assert P.bo_stuck_payments(older_than_minutes=0)["purchases"][0]["purchase_id"] == purchase_id
    assert P.bo_resolve_stuck("adm", "purchase", purchase_id)["status"] == "completed"
    assert P.coins.balances(pid)["gc"] > before
    assert P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='deposit'").fetchone()[0] == 1
    assert P.wallet.trial_balance() == 0


def test_fm2_009_uncharged_purchase_fails_after_grace_period_and_cannot_be_charged_late(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid, purchase_id = _stuck_purchase(P, after_psp=False)
    with pytest.raises(ComplianceError, match="too_recent"):
        P.bo_resolve_stuck("adm", "purchase", purchase_id)
    P.clock.advance(minutes=20)
    assert P.bo_resolve_stuck("adm", "purchase", purchase_id)["status"] == "failed"
    with pytest.raises(ComplianceError, match="psp_cancelled"):
        P.psp.charge("tok_visa", 499, "USD", purchase_id)
    with pytest.raises(ComplianceError, match="not_stuck"):
        P.bo_resolve_stuck("adm", "purchase", purchase_id)


def test_fm2_009_monitor_counts_stuck_purchases_and_redemptions(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    _stuck_purchase(P, after_psp=False)
    P.conn.execute("UPDATE sweeps_purchases SET created_at='2020-01-01T00:00:00+00:00'")
    keys = {a["key"] for a in P.monitor.run_once()["alerts"]}
    assert "stuck_payments" in keys


# ---- FM2-013: staff audit log and approvals
def _audit_platform(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=True))
    for n in ("adm-a", "adm-b"):
        P.staff.create_user(n, "a-long-staff-password", "admin")
    P.bo_set_sweeps_setting("adm-a", "wheel", P.sweeps.settings()["wheel"])
    assert P.staff.verify_audit()
    return P


def test_fm2_013_audit_log_and_approvals_are_append_only(tmp_path):
    P = _audit_platform(tmp_path)
    for sql in ("UPDATE audit_log SET staff='x'", "DELETE FROM audit_log", "DELETE FROM approvals"):
        with pytest.raises(sqlite3.IntegrityError):
            P.conn.execute(sql)
    aid = P.staff.list_approvals("pending")[0]["approval_id"]
    for sql in (f"UPDATE approvals SET summary='nothing to see' WHERE approval_id='{aid}'",
                f"UPDATE approvals SET requested_by='adm-b' WHERE approval_id='{aid}'",
                f"UPDATE approvals SET payload='{{}}' WHERE approval_id='{aid}'"):
        with pytest.raises(sqlite3.IntegrityError):
            P.conn.execute(sql)
    P.bo_decide("adm-b", aid, False, "no")                                            # the one legitimate change still works
    with pytest.raises(sqlite3.IntegrityError):
        P.conn.execute("UPDATE approvals SET status='approved' WHERE approval_id=?", (aid,))    # a decision is final


def test_fm2_013_deleted_tail_downgrade_and_forged_row_are_detected(tmp_path):
    import hashlib
    P = _audit_platform(tmp_path)
    _drop_all_triggers(P)
    P.conn.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
    assert not P.staff.verify_audit()                                                 # tail deletion (used to read 'intact')
    P2 = _audit_platform(tmp_path / "second")
    _drop_all_triggers(P2)
    prev = "GENESIS"
    for r in P2.conn.execute("SELECT * FROM audit_log ORDER BY id").fetchall():       # rewrite the whole log as unkeyed sha256
        h = hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest()
        P2.conn.execute("UPDATE audit_log SET prev_hash=?, hash=?, hv=0 WHERE id=?", (prev, h, r["id"]))
        prev = h
    assert not P2.staff.verify_audit()


def test_fm2_013_withdrawal_records_who_decided(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "k1")
    w = P.payments.request_withdrawal(pid, 9_000, "AA", "w1")
    P.bo_review_withdrawal("fin-z", w["payment_id"], True, aml_override=True)
    row = P.conn.execute("SELECT decided_by, decided_at FROM payments WHERE payment_id=?", (w["payment_id"],)).fetchone()
    assert row["decided_by"] == "fin-z" and row["decided_at"]


def test_fm2_013_legacy_audit_rows_are_adopted(tmp_path):
    from casino.compliance import ComplianceError
    from casino.staff import StaffService
    from casino.infra import connect, Clock
    conn = connect(tmp_path / "a.db")
    old = StaffService(conn, Clock(), key=None)
    old.audit("x", "login", {})
    with pytest.raises(ComplianceError):                          # never silently (FM3-015)
        StaffService(conn, Clock(), key=b"k" * 32)
    new = StaffService(conn, Clock(), key=b"k" * 32, adopt_legacy=True)
    assert new.verify_audit()
    new.audit("y", "login", {})
    assert new.verify_audit() and [r[0] for r in conn.execute("SELECT hv FROM audit_log ORDER BY id")] == [0, 1]


# ---- FM2-019: per-player anomaly monitoring
def test_fm2_019_monitor_lists_players_winning_far_more_than_they_stake(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    lucky, normal, gc = _sw(P, "L"), _sw(P, "N"), _sw(P, "G")
    with P.wallet.atomic():
        for i in range(30):
            P.games._record_round(f"l{i}", lucky, "roulette", 1_000, 5_000 if i % 2 == 0 else 0, {}, {}, P.clock.now().isoformat(), "h", i, "c", None, "SC")
            P.games._record_round(f"n{i}", normal, "roulette", 1_000, 970, {}, {}, P.clock.now().isoformat(), "h", i, "c", None, "SC")
            P.games._record_round(f"g{i}", gc, "roulette", 1_000, 5_000, {}, {}, P.clock.now().isoformat(), "h", i, "c", None, "GC")
    alerts = {a["key"]: a for a in P.monitor.run_once()["alerts"]}
    assert f"player_anomaly:{lucky}:SC" in alerts and alerts[f"player_anomaly:{lucky}:SC"]["severity"] == "warning"
    assert f"player_anomaly:{gc}:GC" in alerts and alerts[f"player_anomaly:{gc}:GC"]["severity"] == "info"
    assert not any(k.startswith(f"player_anomaly:{normal}") for k in alerts)


# ---- FM2-020: staff two-factor sign-in
def test_fm2_020_totp_matches_rfc_6238_vectors():
    from casino.staff import totp
    secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"            # ASCII '12345678901234567890'
    assert totp(secret, 59 // 30) == "287082"             # RFC 6238 appendix B, T=59 (SHA-1, last 6 of 94287082)
    assert totp(secret, 1111111109 // 30) == "081804"     # T=1111111109 (07081804)
    assert totp(secret, 1234567890 // 30) == "005924"     # T=1234567890 (89005924)


def _mfa_platform(tmp_path, required=True):
    import base64
    from casino.staff import totp
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, require_staff_mfa=required))
    P.staff.create_user("mfa-admin", "a-long-staff-password", "admin")
    code_for = lambda secret: (lambda: totp(secret, int(P.clock.now().timestamp() // 30)))
    return P, code_for


def test_fm2_020_enrolled_staff_need_a_valid_code_and_codes_work_once(tmp_path):
    from casino.compliance import ComplianceError
    P, code_for = _mfa_platform(tmp_path)
    m = P.staff.enroll_mfa("mfa-admin")
    assert m["uri"].startswith("otpauth://totp/WINDFALL:mfa-admin?secret=")
    stored = P.conn.execute("SELECT totp_secret FROM staff_users WHERE username='mfa-admin'").fetchone()[0]
    assert m["secret"] not in stored                                           # the secret is not stored in the clear
    code = code_for(m["secret"])
    with pytest.raises(ComplianceError, match="mfa_required"):
        P.staff.login("mfa-admin", "a-long-staff-password")
    with pytest.raises(ComplianceError, match="bad_credentials"):
        P.staff.login("mfa-admin", "a-long-staff-password", "000000")
    with pytest.raises(ComplianceError, match="bad_credentials"):
        P.staff.login("mfa-admin", "wrong-password-here", code())
    assert P.staff.login("mfa-admin", "a-long-staff-password", code())["token"]
    with pytest.raises(ComplianceError, match="bad_credentials"):              # the same code cannot be replayed
        P.staff.login("mfa-admin", "a-long-staff-password", code())
    P.clock.advance(seconds=30)
    assert P.staff.login("mfa-admin", "a-long-staff-password", code())["token"]


def test_fm2_020_unenrolled_staff_are_refused_when_mfa_is_required(tmp_path):
    from casino.compliance import ComplianceError
    P, _ = _mfa_platform(tmp_path, required=True)
    with pytest.raises(ComplianceError, match="mfa_not_enrolled"):
        P.staff.login("mfa-admin", "a-long-staff-password")
    P2, _ = _mfa_platform(tmp_path / "off", required=False)
    assert P2.staff.login("mfa-admin", "a-long-staff-password")["token"]


def test_fm2_020_prod_start_refuses_staff_without_mfa(monkeypatch):
    monkeypatch.setenv("CASINO_ENV", "prod")
    monkeypatch.delenv("CASINO_REQUIRE_STAFF_MFA", raising=False)
    cfg = Config.from_env()
    assert cfg.require_staff_mfa is True
    problems = cfg.startup_problems(staff_count=2, staff_without_mfa=1)
    assert any("two-factor" in p for p in problems)
    assert not any("two-factor" in p for p in cfg.startup_problems(staff_count=2, staff_without_mfa=0))
    monkeypatch.setenv("CASINO_ENV", "dev")
    assert Config.from_env().require_staff_mfa is False


def test_fm2_020_api_login_flow_with_otp(tmp_path):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    P, code_for = _mfa_platform(tmp_path)
    m = P.staff.enroll_mfa("mfa-admin")
    c = TestClient(create_app(P))
    r = c.post("/api/staff/login", json={"username": "mfa-admin", "password": "a-long-staff-password"})
    assert r.status_code == 401 and r.json()["error"] == "mfa_required"
    r = c.post("/api/staff/login", json={"username": "mfa-admin", "password": "a-long-staff-password", "otp": code_for(m["secret"])()})
    assert r.status_code == 200 and r.json()["token"].startswith("stf_")
    assert c.post("/api/staff/login", json={"username": "mfa-admin", "password": "a-long-staff-password", "otp": "12ab56"}).status_code == 422


def test_fm2_020_enrol_tool_prints_a_secret_once(tmp_path):
    import subprocess, sys
    P, _ = _mfa_platform(tmp_path)
    out = subprocess.run([sys.executable, "tools/create_staff.py", "--data-dir", str(tmp_path), "--username", "mfa-admin", "--enroll-mfa"],
                         capture_output=True, text=True)
    assert out.returncode == 0 and "otpauth://totp/WINDFALL:mfa-admin" in out.stdout
    assert any(r["action"] == "staff_mfa_enrolled" for r in P.staff.audit_rows())


# ---- FM2-018 independent verifier, FM2-006 backup tool
def test_fm2_018_standalone_verifier_reproduces_real_rounds(tmp_path):
    import re, subprocess, sys
    P = Platform(tmp_path, config=Config(two_person=False))
    pid = _sw(P, "V")
    flip = P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", client_seed="mine", coin="GC")
    dice = P.games.play_game(pid, "dice-over-under", 100, {"target": 50}, "US", client_seed="mine", coin="GC")
    seed = P.games.rotate_seed()["revealed_seed"]
    run = lambda *x: subprocess.run([sys.executable, "tools/verify_round.py", "--seed", seed, "--player-id", pid, "--client-seed", "mine", *x],
                                    capture_output=True, text=True, check=True).stdout
    assert f"roll: {dice['outcome']['roll']}" in run("--nonce", str(dice["nonce"]), "--purpose", "roll")
    first = float(re.search(r"floats: \[([0-9.e-]+)", run("--nonce", str(flip["nonce"]), "--purpose", "floats")).group(1))
    assert (first < 0.5) == (flip["outcome"]["side"] == "heads")
    assert run("--nonce", "0", "--purpose", "stream", "--count", "3").count(",") == 2


def test_fm2_006_backup_tool_makes_a_verified_copy_without_the_key(tmp_path):
    import sqlite3 as _s, subprocess, sys
    P = Platform(tmp_path / "data", server_seed="s", config=Config(two_person=False))
    P.register("Ann", "1990-01-01", "AA", "JUR-A")
    out = subprocess.run([sys.executable, "tools/backup_db.py", "--data-dir", str(tmp_path / "data"), "--out", str(tmp_path / "bk")],
                         capture_output=True, text=True)
    assert out.returncode == 0 and "integrity ok" in out.stdout and "separately" in out.stderr
    files = list((tmp_path / "bk").glob("casino-*.db"))
    assert len(files) == 1 and not list((tmp_path / "bk").glob("*.key"))
    assert _s.connect(files[0]).execute("SELECT COUNT(*) FROM players").fetchone()[0] == 1


# ================================================================ ROUND 2 lows
def test_fm2_021_rejected_signup_leaves_no_player_and_no_bonus(tmp_path):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, sweeps_only=True, signups_per_hour=1000))
    c = TestClient(create_app(P))
    body = lambda **kw: {"username": "orphan1", "password": "correct-horse-1", "name": "O", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS",
                         "state": "TX", **kw}
    for bad in (body(password="123456789"), body(username="bad name!"), body(username="ab"), body(dob="not-a-date")):
        assert c.post("/api/signup", json=bad).status_code in (422,)
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 0
    assert P.conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == 0           # no bonus coins were issued
    assert c.post("/api/signup", json=body()).status_code == 201
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 1


def test_fm2_021_failure_after_registration_rolls_everything_back(tmp_path):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, sweeps_only=True, signups_per_hour=1000))
    real = P.auth.create_user
    def boom(*a, **k):
        raise RuntimeError("disk full")
    P.auth.create_user = boom
    c = TestClient(create_app(P), raise_server_exceptions=False)
    r = c.post("/api/signup", json={"username": "okname1", "password": "correct-horse-1", "name": "O", "dob": "1990-01-01",
                                    "jurisdiction": "US-SWEEPS", "state": "TX"})
    assert r.status_code == 500
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 0 and P.conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == 0


def test_fm2_022_play_with_idempotency_key_returns_the_original_round(tmp_path):
    c, P = _client(tmp_path)
    h = {"Authorization": "Bearer " + _signup(c, "idem1234").json()["token"]}
    assert c.post("/api/deposit", json={"amount": 50_000, "idempotency_key": "dep-1"}, headers=h).status_code == 201     # fund the cash account
    body = {"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "idempotency_key": "try-1"}
    r1 = c.post("/api/play", json=body, headers=h)
    r2 = c.post("/api/play", json=body, headers=h)                        # a network retry
    assert r1.status_code == 201 and r2.status_code == 201
    assert r2.json()["round_id"] == r1.json()["round_id"] and r2.json()["payout"] == r1.json()["payout"] and r2.json()["replayed"]
    assert P.conn.execute("SELECT COUNT(*) FROM game_rounds").fetchone()[0] == 1       # played and charged once
    again = c.post("/api/play", json={**body, "stake": 200}, headers=h)               # same key, different request
    assert again.status_code == 409 and again.json()["error"] == "idempotency_conflict"
    other = {"Authorization": "Bearer " + _signup(c, "idem5678").json()["token"]}
    assert c.post("/api/deposit", json={"amount": 50_000, "idempotency_key": "dep-2"}, headers=other).status_code == 201
    assert c.post("/api/play", json=body, headers=other).json()["round_id"] != r1.json()["round_id"]   # keys are per player


def test_fm2_023_credit_needs_a_key_and_refuses_suspended_players_and_namespaces_keys(tmp_path):
    from casino.compliance import ComplianceError
    c, P = _client(tmp_path)
    from conftest import staff_headers
    pid = P.register("Ann", "1990-01-01", "AA", "JUR-A")["player_id"]
    f = staff_headers(c, "finance", "fin23")
    assert c.post("/api/backoffice/credit", json={"player": pid, "amount": 500, "reason": "x"}, headers=f).status_code == 422
    r = c.post("/api/backoffice/credit", json={"player": pid, "amount": 500, "reason": "goodwill", "idempotency_key": "same-key"}, headers=f)
    assert r.status_code == 201
    assert P.conn.execute("SELECT idempotency_key FROM transactions WHERE txn_type='admin_adjustment'").fetchone()[0] == "staffcredit:same-key"
    P.players.set_suspended(pid, "review")
    assert c.post("/api/backoffice/credit", json={"player": pid, "amount": 500, "reason": "goodwill", "idempotency_key": "k2"}, headers=f).status_code == 403


def test_fm2_025_reading_the_profile_never_pays_a_referral_reward(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, sweeps_only=True, signups_per_hour=1000))
    from fastapi.testclient import TestClient
    from casino.api import create_app
    c = TestClient(create_app(P))
    a = c.post("/api/signup", json={"username": "refer-a", "password": "correct-horse-1", "name": "A", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS", "state": "TX"}).json()
    code = P.conn.execute("SELECT referral_code FROM sweeps_players WHERE player_id=?", (a["player"]["player_id"],)).fetchone()[0]
    b = c.post("/api/signup", json={"username": "refer-b", "password": "correct-horse-1", "name": "B", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS", "state": "TX", "ref": code}).json()
    hb = {"Authorization": "Bearer " + b["token"]}
    P.sweeps.set_setting("referral", {"min_friend_purchases_usd": 0, "reward_sc": 5_00})
    before = P.conn.execute("SELECT COUNT(*) FROM sweeps_claims WHERE kind='referral'").fetchone()[0]
    c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "coin": "GC"}, headers=hb)    # the qualifying event
    mid = P.conn.execute("SELECT COUNT(*) FROM sweeps_claims WHERE kind='referral'").fetchone()[0]
    assert mid == before + 1
    # a fresh pair: only READING the profile must not pay
    for _ in range(3):
        c.get("/api/me", headers=hb)
    assert P.conn.execute("SELECT COUNT(*) FROM sweeps_claims WHERE kind='referral'").fetchone()[0] == mid


def test_fm2_028_rate_limiter_forgets_expired_keys():
    from casino.security import RateLimiter
    rl = RateLimiter(5, 1)
    import time
    for i in range(6_000):
        rl.fail(f"k{i}")
    time.sleep(1.1)
    rl.fail("fresh")
    assert len(rl._hits) < 100                                           # memory is reclaimed, not kept forever


def test_fm2_031_sanctions_screen_normalises_names(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    for name in ("Ivan Sanctioned", "IVAN  Sanctioned", "Iván Sanctioned", "ivan-sanctioned", "  Ivan\tSanctioned ", "Sanctioned, Ivan", "Sanctioned Ivan"):
        p = P.register(name, "1990-01-01", "AA", "JUR-A")
        assert p["kyc_status"] == "rejected" and p["kyc_reason"] == "sanctions_match", name
    assert P.register("Ivana Sanction", "1990-01-01", "AA", "JUR-A")["kyc_status"] == "verified"


def test_fm2_032_no_500_for_unknown_payment_or_odd_client_log_body(tmp_path):
    from conftest import staff_headers
    c, P = _client(tmp_path)
    f = staff_headers(c, "finance", "fin32")
    assert c.post("/api/backoffice/withdrawals/does-not-exist/review", json={"approve": True}, headers=f).status_code == 404
    for body in ([1, 2, 3], "text", 5, None):
        assert c.post("/api/client-log", json=body).status_code == 200


def test_fm2_033_player_who_self_excludes_can_still_finish_an_open_round(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    for i in range(40):                                     # find a deal that is not an immediate natural
        pid = _sw(P, f"S{i}")
        r = P.games.play_game(pid, "blackjack", 500, {}, "US", coin="GC")
        if r["status"] == "open":
            break
    assert r["status"] == "open"
    P.players.self_exclude(pid, 30)
    with pytest.raises(ComplianceError, match="self_excluded"):
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC")            # nothing NEW may start
    done = P.games.act(pid, r["round_id"], "stand", {}, "US")                                    # but the open round can be settled
    assert done["status"] in ("settled", "open")
    P.players.set_suspended(pid, "fraud")
    if done["status"] == "open":
        with pytest.raises(ComplianceError, match="account_suspended"):
            P.games.act(pid, r["round_id"], "stand", {}, "US")                                   # suspension still blocks


def test_shooter_out_of_ammo_banner_is_coin_aware_for_sweepstakes_accounts():
    html = open("casino/web/index.html", encoding="utf8").read()
    assert 'id="shSwitchCoin"' in html and "Open the Store" in html                  # sweepstakes: store / switch to Gold Coins
    assert "ME.sweeps" in html[html.index("noFunds(stake)"):html.index("noFunds(stake)") + 900]


def test_ui_stake_controls_respect_the_server_minimum_stake():
    """Regression: the server minimum stake (1.00, FM-025) made the shooter spam HTTP 422 because the UI still offered 0.10-0.50."""
    import re
    from casino.games import MIN_STAKE_DEFAULT
    html = open("casino/web/index.html", encoding="utf8").read()
    steps = [float(x) for x in re.search(r"const BET_STEPS = \[([^\]]+)\]", html).group(1).split(",")]
    assert min(steps) * 100 >= MIN_STAKE_DEFAULT
    assert f"const MIN_STAKE = {MIN_STAKE_DEFAULT};" in html
    assert 'id="stake" type="number" min="1"' in html
    assert "COIN === 'SC' ? 1 : 10" in html                       # default stake after switching to Sweeps Coins
    assert "The minimum stake is 1.00." in html


# ---- lag investigation (Reef Blaster stopping and restarting)
def test_shooter_rate_limit_leaves_room_for_the_fastest_the_ui_can_fire(tmp_path):
    """The UI fires at most once per 190 ms while held (~316/min). A per-player limit below that stopped AUTO after ~45 s of play."""
    assert Config().plays_per_minute >= 600 and Config().plays_per_minute > 60_000 / 190
    import re
    html = open("casino/web/index.html", encoding="utf8").read()
    assert "too_many_requests" in html and "pauseUntil" in html            # a refusal pauses firing instead of switching AUTO off


def test_blocked_state_gate_is_cached_but_changes_apply_at_once(tmp_path):
    from casino.compliance import ComplianceError
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False))
    pid = _sw(P, "G")
    P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC")
    P.sweeps.set_setting("blocked_states", sorted(set(P.sweeps.settings()["blocked_states"]) | {"TX"}))
    with pytest.raises(ComplianceError, match="region_blocked"):                      # no stale cache after a settings change
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC")


def test_lag_probe_tool_runs_against_a_live_server(tmp_path):
    import sys
    sys.path.insert(0, "tools")
    import lag_probe
    server, t, port = _serve(tmp_path)
    try:
        d = lag_probe.disk_probe(tmp_path / "probe")
        s = lag_probe.shot_probe(f"http://127.0.0.1:{port}", 25, 0.0)
        assert s["codes"].get(201, 0) + s["codes"].get(402, 0) == 25 and d["fsync_ms_p50"] >= 0
        assert lag_probe.verdict(d, s)
        assert any("SLOW DISK" in x for x in lag_probe.verdict({**d, "fsync_ms_p50": 80}, s))
    finally:
        server.should_exit = True; t.join(timeout=5)
