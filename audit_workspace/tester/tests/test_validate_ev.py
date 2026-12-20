"""Phase 4: tests that try to reproduce the Evaluator's claims. PASS = the Evaluator's claim reproduced; FAIL = not reproduced."""
import threading, uuid, hashlib, sqlite3, json
import pytest
from conftest import mk_client, staff, signup, key, Platform, Config
from casino.compliance import ComplianceError
from casino.games import GAMES


def cash(P, name="Alice"):
    return P.register(name, "1990-01-01", "AA", "JUR-A")["player_id"]


def sweeps(P, name="Alice", state="TX"):
    return P.register(name, "1990-01-01", "US", "US-SWEEPS", state)["player_id"]


# EV-001: mocks are unconditional; same identity twice; any tok_ works; startup flags
def test_ev001_mock_psp_unconditional_and_dup_identity(P):
    assert type(P.psp).__name__ == "MockPSP"
    a = P.register("Same", "1990-01-01", "AA", "JUR-A"); b = P.register("Same", "1990-01-01", "AA", "JUR-A")
    assert a["player_id"] != b["player_id"] and a["kyc_status"] == b["kyc_status"] == "verified"
    r = P.payments.deposit(a["player_id"], 1000, "tok_whatever", "AA", key())
    assert r["status"] == "completed"


def test_ev001_prod_needs_three_acks_and_trial_bat_sets_them():
    import re
    bat = open("run_trial.bat").read()
    assert "CASINO_ENV=prod" in bat.upper() or "CASINO_ENV" in bat
    assert all(f in bat.upper() for f in ("ALLOW_MOCK_PSP", "ALLOW_MOCK_KYC"))


# EV-002: one admin sets unguarded settings -> SC minted via tasks / wheel / amoe
def test_ev002_unguarded_settings_mint_sc(P2p):
    c = mk_client(P2p)
    h, pid = signup(c, "carol", jur="US-SWEEPS", state="TX")
    adm = staff(P2p, "admin")
    r1 = c.post("/api/backoffice/sweeps/settings", json={"key": "tasks", "value": [{"id": "free", "title": "t", "metric": "rounds", "target": 0, "gc": 0, "sc": 100_000_000}]}, headers=adm)
    r2 = c.post("/api/backoffice/sweeps/settings", json={"key": "amoe", "value": {"sc": 100_000_000, "per_day": 50}}, headers=adm)
    r3 = c.post("/api/backoffice/sweeps/settings", json={"key": "packages", "value": [{"id": "x", "price": 1, "gc": 1, "sc": 1}]}, headers=adm)
    assert r1.status_code == 200 and r2.status_code == 200 and "pending_approval" in r3.text
    r = c.post("/api/rewards/claim", json={"kind": "task:free"}, headers=h)
    assert r.status_code == 201
    b = P2p.coins.balances(pid)
    assert b["sc_redeemable"] >= 1_000_000_00
    assert P2p.wallet.trial_balance() == 0
    # audit log records only key
    rows = P2p.staff.audit_rows(50)
    ch = [x for x in rows if x["action"] == "sweeps_setting_changed"]
    assert ch and all(set(x["detail"]) == {"key"} for x in ch)
    # but redemption is gated by 1x playthrough on the minted SC and daily limit:
    from casino.compliance import ComplianceError as CE
    with pytest.raises(CE) as e:
        P2p.sweeps.redeem(pid, 1000_00, "US", key())
    assert e.value.code == "playthrough_not_met"


# EV-003: finance credits SC in chunks and approves own redemption
def test_ev003_finance_credits_then_approves_own_redemption(P2p):
    c = mk_client(P2p)
    h, pid = signup(c, "erin", jur="US-SWEEPS", state="TX")
    fin = staff(P2p, "finance")
    for i in range(5):
        r = c.post("/api/backoffice/credit", json={"player": "erin", "amount": 100_000, "reason": f"credit {i}", "coin": "SC"}, headers=fin)
        assert r.status_code == 201
    assert P2p.conn.execute("SELECT COUNT(*) FROM approvals").fetchone()[0] == 0
    # satisfy playthrough: wager >= 5000 SC via staff-credited SC (10 rounds of 500 SC on 98% dice)
    for i in range(14):
        c.post("/api/play", json={"game_id": "dice-over-under", "stake": 50_000, "params": {"target": 98}, "coin": "SC", "client_seed": f"s{i}"}, headers=h)
    ov = P2p.sweeps.overview(pid)
    assert ov["playthrough"]["met"], ov["playthrough"]
    amt = min(P2p.coins.balances(pid)["sc_redeemable"], 2000_00)
    red = c.post("/api/redeem", json={"amount": amt, "idempotency_key": key()}, headers=h).json()
    assert red["status"] == "pending_review"
    ap = c.post(f"/api/backoffice/redemptions/{red['redemption_id']}/review", json={"approve": True}, headers=fin)
    assert ap.json()["status"] == "paid"      # same finance user that minted the SC


# EV-005: sweeps redemption stuck in paying when PSP raises
def test_ev005_sweeps_redemption_stuck_paying(P, monkeypatch):
    pid = sweeps(P)
    P.coins.issue(pid, "SC", 5_00, key="a", txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")
    r = P.sweeps.redeem(pid, 5_00, "US", key())
    monkeypatch.setattr(P.psp, "payout", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("psp down")))
    with pytest.raises(RuntimeError):
        P.sweeps.review_redemption("fin", r["redemption_id"], True)
    assert P.sweeps.get_redemption(r["redemption_id"])["status"] == "paying"
    for approve in (True, False):
        with pytest.raises(ComplianceError):
            P.sweeps.review_redemption("fin", r["redemption_id"], approve)
    assert P.coins.balances(pid)["sc_pending"] == 5_00


# EV-011: escalated stops blocking; approval clears all
def test_ev011_reject_escalates_and_stops_blocking(P):
    pid = cash(P)
    P.payments.deposit(pid, 100_000, "tok_visa", "AA", key())
    P.players.open_case(pid, "sanctions_hit_manual", "x")
    w1 = P.payments.request_withdrawal(pid, 10_000, "AA", key())
    assert w1["status"] == "held"
    P.payments.review_withdrawal(w1["payment_id"], False)
    assert P.players.open_cases(pid) == []
    cases = P.conn.execute("SELECT status FROM aml_cases").fetchall()
    assert [c[0] for c in cases] == ["escalated"]
    w2 = P.payments.request_withdrawal(pid, 10_000, "AA", key())
    assert w2["status"] == "held"          # still held, but only via low_wagering rule, not the escalated case
    row = P.conn.execute("SELECT 1 FROM aml_cases WHERE rule='sanctions_hit_manual' AND status='open'").fetchone()
    assert row is None


# EV-012: RTP settable 75..96 and not shown; "Provably fair" banner
def test_ev012_rtp_adjustable_hidden(P):
    from casino.games import RTP_MIN_BP
    P.games.set_rtp("reef-blaster", 7500, "adm")
    assert P.games.rtp_bp("reef-blaster") == 7500
    c = mk_client(P)
    assert c.get("/api/config").json()["shooter_rtp"] == {}
    html = open("casino/web/index.html", encoding="utf8").read()
    assert "Provably fair" in html


# EV-014: payout race
def _setup_held(tmp):
    P = Platform(tmp, server_seed="s", config=Config(two_person=False))
    pid = P.register("R", "1990-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", key())
    w = P.payments.request_withdrawal(pid, 5_000, "AA", key())
    assert w["status"] == "held"
    return P, w["payment_id"]


def test_ev014_threaded_double_payout_single_platform(tmp_path_factory):
    doubles = errs = 0
    N = 30
    for i in range(N):
        P, wid = _setup_held(tmp_path_factory.mktemp("r"))
        bar = threading.Barrier(2); out = []
        def go():
            bar.wait()
            try: out.append(P.payments.review_withdrawal(wid, True)["status"])
            except Exception as e: out.append(type(e).__name__)
        ts = [threading.Thread(target=go) for _ in range(2)]; [t.start() for t in ts]; [t.join() for t in ts]
        n = P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0]
        doubles += n > 1
        assert P.wallet.trial_balance() == 0
    print("double PSP payouts:", doubles, "/", N)
    assert doubles >= 1


def test_ev014_two_processes_style_double_payout(tmp_path_factory):
    doubles = 0; N = 30
    for i in range(N):
        d = tmp_path_factory.mktemp("r2")
        A = Platform(d, server_seed="s", config=Config(two_person=False)); B = Platform(d, server_seed="s", config=Config(two_person=False))
        pid = A.register("R", "1990-01-01", "AA", "JUR-A")["player_id"]
        A.payments.deposit(pid, 10_000, "tok_visa", "AA", key())
        wid = A.payments.request_withdrawal(pid, 5_000, "AA", key())["payment_id"]
        bar = threading.Barrier(2)
        def go(p):
            bar.wait()
            try: p.payments.review_withdrawal(wid, True)
            except Exception: pass
        ts = [threading.Thread(target=go, args=(x,)) for x in (A, B)]; [t.start() for t in ts]; [t.join() for t in ts]
        doubles += A.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0] > 1
    print("two-instance double payouts:", doubles, "/", N)
    assert doubles >= 1


# EV-016
def test_ev016_currency_not_validated(P):
    pid = sweeps(P)
    t = P.wallet.post(idempotency_key="cur", txn_type="x", currency="USD", legs=[(f"player:{pid}:gc", -100), (f"player:{pid}:sc", 100)])
    assert t["postings"] and P.wallet.trial_balance() == 0     # GC -> SC conversion accepted as 'USD'


# EV-017 exact arithmetic quoted
def test_ev017_rounding_numbers():
    from casino.games import payout_for
    coin = {s: 0.5 * (s * 194 // 100) / s for s in (1, 2, 3, 5, 10, 50)}
    assert (coin[1], round(coin[3], 3), coin[5], coin[10]) == (0.5, 0.833, 0.9, 0.95) and round(coin[50], 2) == 0.97
    assert payout_for(1, 98) == 0 and round(0.98 * payout_for(100, 98) / 100, 4) == 0.9604


# EV-018 (+ act() blocked when self-excluded)
def test_ev018_open_round_blocks_rotation_and_act_blocked_when_excluded(realseed):
    P = realseed
    pid = sweeps(P)
    r = P.games.play_game(pid, "gem-mines", 100, {"mines": 3}, "US", coin="GC")
    with pytest.raises(ComplianceError) as e: P.games.rotate_seed()
    assert e.value.code == "round_in_progress"
    P.players.self_exclude(pid, 1)
    with pytest.raises(ComplianceError) as e2: P.games.act(pid, r["round_id"], "reveal", {"cell": 0}, "US")
    assert e2.value.code == "self_excluded"


# EV-019
def test_ev019_seed_plaintext_predicts_outcome(realseed):
    from casino.games import roll
    P = realseed; pid = sweeps(P)
    seed = P.conn.execute("SELECT seed FROM server_seeds ORDER BY seed_id DESC LIMIT 1").fetchone()[0]
    nonce = P.games._next_nonce(pid)
    predicted = roll(seed, "mine", nonce)
    r = P.games.play_game(pid, "dice-over-under", 100, {"target": 50}, "US", client_seed="mine", coin="GC")
    assert r["outcome"]["roll"] == predicted


# EV-020
def test_ev020_no_max_win_gem_mines(P):
    from casino.table_games import GemMines
    g = GemMines(); m = g.mult(12, 13)
    from math import comb
    p = 1 / comb(25, 12) * 1.0          # prob. all 13 gems with 12 mines = 1/C(25,12)? (picking 13 safe of 13 safe cells)
    assert m > 5_000_000
    import inspect, casino.games as G
    assert "max_win" not in inspect.getsource(G).lower() and "max_payout" not in inspect.getsource(G).lower()
    print("mult", m, "C(25,12)", comb(25, 12))


# EV-022 decline deletes row
def test_ev022_declined_attempts_deleted(P):
    pid = cash(P)
    with pytest.raises(ComplianceError):
        P.payments.deposit(pid, 1000, "tok_decline", "AA", key())
    assert P.conn.execute("SELECT COUNT(*) FROM payments").fetchone()[0] == 0


# EV-023 play has no idempotency key
def test_ev023_play_no_idempotency_key(P):
    from casino.api import PlayIn
    assert "idempotency_key" not in PlayIn.model_fields


# EV-024 XFF evasion when trust_proxy
def test_ev024_xff_spoof_evades_signup_ip_limit(tmp_path):
    P = Platform(tmp_path, server_seed="s", config=Config(two_person=False, trust_proxy=True, signups_per_hour=3))
    c = mk_client(P)
    ok = 0
    for i in range(10):
        r = c.post("/api/signup", json={"username": f"xf{i:03d}", "password": "correct-horse", "name": "N", "dob": "1990-01-01", "jurisdiction": "JUR-A"}, headers={"X-Forwarded-For": f"10.0.0.{i}"})
        ok += r.status_code == 201
    assert ok == 10
    # without trust_proxy header ignored
    P2 = Platform(tmp_path / "b", server_seed="s", config=Config(two_person=False, signups_per_hour=3))
    c2 = mk_client(P2); ok2 = 0
    for i in range(10):
        ok2 += c2.post("/api/signup", json={"username": f"xg{i:03d}", "password": "correct-horse", "name": "N", "dob": "1990-01-01", "jurisdiction": "JUR-A"}, headers={"X-Forwarded-For": f"10.0.0.{i}"}).status_code == 201
    assert ok2 == 3


# EV-026
def test_ev026_viewer_reads_pii(P):
    c = mk_client(P); h, pid = signup(c)
    v = staff(P, "viewer")
    r = c.get(f"/api/backoffice/players/{pid}", headers=v).json()
    assert r["dob"] == "1990-01-01" and r["name"] and "ledger" in r


# EV-027
def test_ev027_make_demo_wipes_default_data_dir():
    mk = open("Makefile").read()
    assert "DATA ?= demo-data" in mk and "rm -rf $(DATA)" in mk and "CASINO_DATA_DIR=$(DATA)" in mk and "--reload" in mk


# EV-028
def test_ev028_unpinned_deps():
    assert ">=" in open("requirements.txt").read()
    import os
    assert not any(os.path.exists(p) for p in (".github", "Dockerfile", "requirements.lock", "poetry.lock"))


# EV-030 plus referral: mean extractable (printed by results/bonus_farm.py)  -- covered there

# EV-031
def test_ev031_selfexcluded_cannot_redeem_cash_can_withdraw(P):
    pid = sweeps(P)
    P.coins.issue(pid, "SC", 5_00, key="a", txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")
    P.players.self_exclude(pid, 30)
    with pytest.raises(ComplianceError) as e: P.sweeps.redeem(pid, 5_00, "US", key())
    assert e.value.code == "self_excluded"
    cid = cash(P, "Cash")
    P.payments.deposit(cid, 5000, "tok_visa", "AA", key()); P.players.self_exclude(cid, 30)
    w = P.payments.request_withdrawal(cid, 5000, "AA", key())
    assert w["status"] in ("held", "approved", "paid")


# EV-008
def test_ev008_blocked_state_signup_rejected_but_declared_accepted(P):
    c = mk_client(P)
    assert c.post("/api/signup", json={"username": "caa", "password": "correct-horse", "name": "N", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS", "state": "CA"}).status_code == 403
    assert c.post("/api/signup", json={"username": "txa", "password": "correct-horse", "name": "N", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS", "state": "TX"}).status_code == 201


# EV-010
def test_ev010_purchase_play_redeem_loop(P2p):
    P = P2p
    c = mk_client(P); h, pid = signup(c, "frank", jur="US-SWEEPS", state="TX")
    fin = staff(P, "finance")
    assert c.post("/api/store/purchase", json={"package_id": "p4999", "idempotency_key": key(), "card_token": "tok_visa"}, headers=h).status_code == 201
    n = 0
    while not P.sweeps.overview(pid)["playthrough"]["met"] and n < 40:
        c.post("/api/play", json={"game_id": "coin-flip", "stake": 5_00, "params": {"pick": "heads"}, "coin": "SC", "client_seed": f"q{n}"}, headers=h); n += 1
    bal = P.coins.balances(pid)["sc_redeemable"]
    assert bal > 0
    red = c.post("/api/redeem", json={"amount": bal, "idempotency_key": key()}, headers=h).json()
    assert red["status"] == "pending_review"
    paid = c.post(f"/api/backoffice/redemptions/{red['redemption_id']}/review", json={"approve": True}, headers=fin).json()
    assert paid["status"] == "paid" and P.conn.execute("SELECT COUNT(*) FROM aml_cases").fetchone()[0] == 0
    print("rounds needed", n)
