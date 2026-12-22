import sqlite3, os, subprocess, sys, json, pytest
from h import *
def _old(tmp_path, monkeypatch, drop_bal):
    monkeypatch.setattr(Platform, "_ledger_key", lambda self: None); P = Platform(tmp_path, config=Config(two_person=False)); a = cash(P, 100_00); P.payments.deposit(a, 10_00, "tok_visa", "AA", "d"); P.games.play_game(a, "coin-flip", 100, {}, "AA")
    P.staff.create_user("old1", SP, "admin"); b = P.wallet.player_balance(a); P.conn.close(); c = sqlite3.connect(tmp_path/"casino.db", isolation_level=None)
    for t in ("ledger_meta", "chain_heads", "audit_head") + (("account_balances",) if drop_bal else ()): c.execute(f"DROP TABLE {t}")
    for tr in [r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='trigger'")]: c.execute(f"DROP TRIGGER {tr}")
    for t, cols in {"postings": ["hv"], "audit_log": ["hv"], "payments": ["hold_reason", "decided_by", "decided_at"], "game_rounds": ["seed_hash", "nonce", "client_seed", "rtp_bp", "coin"], "open_rounds": ["coin"], "server_seeds": ["grammar"], "players": ["suspended_reason"], "staff_users": ["totp_secret", "totp_last"], "users": ["iters"], "staff_credits": ["kind"]}.items():
        for x in cols: c.execute(f"ALTER TABLE {t} DROP COLUMN {x}")
    c.close(); monkeypatch.undo(); return a, b

def test_control_upgrade_from_old_database(tmp_path, monkeypatch):
    a, b = _old(tmp_path, monkeypatch, False); Q = Platform(tmp_path, config=Config(two_person=False)); assert Q.wallet.player_balance(a) == b; invariants(Q); assert Q.staff.verify_audit()
    Q.games.play_game(a, "coin-flip", 100, {}, "AA"); invariants(Q); Q.staff.login("old1", SP); R = Platform(tmp_path, config=Config(two_person=False)); invariants(R); assert len(R.games.history(a)) == 2

def test_repro_upgrade_without_balance_cache_raises_false_tamper_alarm(tmp_path, monkeypatch):
    """wallet.py says databases from before account_balances existed are supported (_ensure_balance_row); verify_chains() reports them as tampered."""
    a, b = _old(tmp_path, monkeypatch, True); Q = Platform(tmp_path, config=Config(two_person=False)); bad = Q.wallet.verify_chain(); Q.monitor.run_once()
    print("untampered ledger flagged:", bad, [x["title"] for x in Q.monitor.state["alerts"] if x["severity"] == "critical"]); assert bad
    for x in bad: Q.wallet.balance(x)
    assert Q.wallet.verify_chain() == []      # merely reading each balance clears it

def test_control_approval_replay_and_same_person(tmp_path):
    P = plat(tmp_path); a = cash(P); r = P.bo_credit("adm1", a, 5_000_00, "big", "k1"); raises("same_person", P.bo_decide, "adm1", r["pending_approval"], True, ""); real = P.staff.close_approval
    P.staff.close_approval = lambda *x: (_ for _ in ()).throw(RuntimeError("crash"))
    with pytest.raises(RuntimeError): P.bo_decide("adm2", r["pending_approval"], True, "")
    P.staff.close_approval = real; P.bo_decide("adm2", r["pending_approval"], True, ""); assert P.wallet.player_balance(a) == 5_000_00; raises("not_pending", P.bo_decide, "adm3", r["pending_approval"], True, "")

def test_repro_approved_credit_ignores_later_suspension(tmp_path):
    P = plat(tmp_path); a = cash(P); r = P.bo_credit("adm1", a, 5_000_00, "big", "k1"); P.bo_suspend("s", a, True, "fraud"); P.bo_decide("adm2", r["pending_approval"], True, ""); assert P.wallet.player_balance(a) == 5_000_00

def test_repro_finance_alone_mints_redeemable_sc_through_amoe(tmp_path):
    """AMOE approvals are excluded from the two-person cumulative cap; one finance user can approve any number."""
    P = plat(tmp_path); tot = 0
    for i in range(300):
        pid = sw(P); r = P.sweeps.amoe_request(pid); P.bo_review_amoe("fin1", r["request_id"], True, ""); tot += r["sc"]
    print("SC minted by one person in one day, no second approval:", tot/100, "threshold", P.config.credit_approval_threshold/100); assert tot > P.config.credit_approval_threshold

def test_repro_no_startup_warning_when_proxy_trust_missing(tmp_path):
    cfg = Config(env="prod", geo_header="CF-IPCountry", trust_proxy=False, allow_mock_psp=True, allow_mock_kyc=True); assert cfg.startup_problems(1, 0) == []

def test_repro_healthz_ok_with_dead_database(tmp_path):
    P = plat(tmp_path); c = api(P); P.conn.close(); r = c.get("/healthz"); m = c.get("/api/jackpots"); print(r.json(), "real request", m.status_code); assert r.status_code == 200 and m.status_code == 500

def test_control_prod_fail_closed():
    e = {k_: v for k_, v in os.environ.items() if not k_.startswith("CASINO_")}; r = subprocess.run([sys.executable, "-c", "import tempfile,os; os.environ['CASINO_DATA_DIR']=tempfile.mkdtemp(); from casino.api import app; import casino.api as a; a.app"], capture_output=True, text=True, env=e, cwd=Path(__file__).resolve().parent.parent); print(r.stderr[-900:]); assert r.returncode != 0 and "Refusing to start" in r.stderr

def test_repro_ui_never_sends_play_idempotency_key():
    t = (Path(__file__).resolve().parent.parent/"casino/web/index.html").read_text(); i = [l for l in t.splitlines() if "api('/api/play'" in l]; assert len(i) == 2 and not any("idempotency" in l for l in i)

def test_control_refund_and_ledger_rounding(tmp_path):
    from casino.money import scale, units
    assert scale(100, 1.15) == 115 and units(2.9999999999) == 3 and scale(101, 0.55) == 55
