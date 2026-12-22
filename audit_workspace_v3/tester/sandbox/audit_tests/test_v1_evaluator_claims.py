"""Phase 4: my own tests of the Evaluator's findings (EV3-xxx). test_val_* PASSES when the behaviour asserted in it was observed."""
import hashlib, json, os, sqlite3, subprocess, sys, pytest
from h import *
from casino import games as G, monitor as M, table_games as T
from casino.wallet import verify_chains
ROOT = Path(__file__).resolve().parent.parent
def raw(d): c = sqlite3.connect(Path(d)/"casino.db", isolation_level=None); c.row_factory = sqlite3.Row; return c
def fresh(d): return Platform(d, config=Config())
def crit(P): P.monitor._last_chain_check = 0; P.monitor.run_once(); return [a["title"] for a in P.monitor.state["alerts"] if a["severity"] == "critical"]

# ---------------------------------------------------------------- EV3-003
def forge_ledger(d, ref, old, new):
    """SQL + SHA-256 only. Never reads ledger.key."""
    c = raw(d); 
    for t in ("postings_no_update", "transactions_no_update"): c.execute(f"DROP TRIGGER IF EXISTS {t}")
    c.execute("UPDATE postings SET amount=CASE WHEN amount>0 THEN ? ELSE ? END WHERE txn_id=(SELECT txn_id FROM transactions WHERE ref_id=? AND txn_type='deposit')", (new, -new, ref))
    for (a,) in c.execute("SELECT account_id FROM accounts").fetchall():
        prev = "GENESIS"
        for r in c.execute("SELECT * FROM postings WHERE account_id=? ORDER BY seq", (a,)).fetchall():
            h = hashlib.sha256(f"{prev}|{r['txn_id']}|{a}|{r['amount']}|{r['seq']}".encode()).hexdigest()
            c.execute("UPDATE postings SET hv=0, prev_hash=?, hash=? WHERE posting_id=?", (prev, h, r["posting_id"])); prev = h
        c.execute("INSERT OR REPLACE INTO account_balances SELECT ?, COALESCE(SUM(amount),0) FROM postings WHERE account_id=?", (a, a))
    c.execute("DELETE FROM chain_heads"); c.execute("DELETE FROM ledger_meta"); c.close()

def test_val_003_amount_forged_detected_until_any_platform_start(tmp_path):
    P = fresh(tmp_path); pid = cash(P); pay = P.payments.deposit(pid, 100_00, "tok_visa", "AA", "d"); P.games.play_game(pid, "coin-flip", 100, {}, "AA"); b0 = P.wallet.player_balance(pid)
    forge_ledger(tmp_path, pay["payment_id"], 100_00, 99_990_00)
    live = P.wallet.verify_chain(); alerts = crit(P); print("live process, before any restart:", live, alerts); assert live == ["ledger_meta"] and alerts == ["Ledger hash chain is broken"]
    print("before", b0, "after", P.wallet.player_balance(pid))
    # any other construction of Platform on the folder re-signs the cutoff: here the documented staff tool, with the server still running
    r = subprocess.run([sys.executable, str(ROOT/"tools/create_staff.py"), "--data-dir", str(tmp_path), "--list"], capture_output=True, text=True); print("create_staff --list exit", r.returncode)
    assert P.wallet.verify_chain() == [] and crit(P) == [] and P.wallet.trial_balance() == 0 and P.wallet.player_balance(pid) == b0 + 99_890_00
    Q = fresh(tmp_path); Q.games.play_game(pid, "coin-flip", 100, {}, "AA"); assert Q.wallet.verify_chain() == [] and crit(Q) == []
    print("payments row still says", Q.payments._get(pay["payment_id"])["amount"], "| PSP says", Q.psp.lookup(pay["payment_id"], "deposit")[0]["amount"])

def test_val_003_simple_edit_is_still_detected(tmp_path):
    """the scope of my earlier control: a plain amount edit, even with trigger dropped, and even after a restart"""
    P = fresh(tmp_path); pid = cash(P, 100_00); c = raw(tmp_path); c.execute("DROP TRIGGER postings_no_update"); c.execute("UPDATE postings SET amount=amount*2"); c.execute("UPDATE account_balances SET balance=balance*2"); assert P.wallet.verify_chain()
    assert fresh(tmp_path).wallet.verify_chain()

# ---------------------------------------------------------------- EV3-004 / 039
def forge_audit(d, victim):
    c = raw(d); [c.execute(f"DROP TRIGGER IF EXISTS {t}") for t in ("audit_no_update", "audit_no_delete")]; c.execute("DELETE FROM audit_log WHERE action=?", (victim,)); prev = "GENESIS"
    for r in c.execute("SELECT * FROM audit_log ORDER BY id").fetchall():
        h = hashlib.sha256(f"{prev}|{r['ts']}|{r['staff']}|{r['action']}|{r['detail']}".encode()).hexdigest(); c.execute("UPDATE audit_log SET hv=0, prev_hash=?, hash=? WHERE id=?", (prev, h, r["id"])); prev = h
    c.execute("DELETE FROM audit_head"); c.close()

def test_val_004_audit_forgery_with_and_without_restart(tmp_path):
    P = fresh(tmp_path); pid = cash(P, 100_00); P.staff.create_user("amira", SP, "admin"); P.admin_credit(pid, 500_00, "theft", operator="thief"); assert P.staff.verify_audit()
    forge_audit(tmp_path, "credit"); assert P.staff.verify_audit()                      # passes at once ...
    P.staff.login("amira", SP); v = P.staff.verify_audit(); print("after the next audit row, no restart:", v); assert not v      # ... but only until the next audit row (any staff login)
    P2 = fresh(tmp_path/"b"); pid = cash(P2, 100_00); P2.staff.create_user("amira", SP, "admin"); P2.admin_credit(pid, 500_00, "theft", operator="thief"); forge_audit(tmp_path/"b", "credit")
    Q = fresh(tmp_path/"b"); Q.staff.login("amira", SP); assert Q.staff.verify_audit() and not [r for r in Q.staff.audit_rows() if r["action"] == "credit"]    # restart first: permanent

def test_val_039_broken_audit_chain_no_alert(tmp_path):
    P = fresh(tmp_path); P.staff.audit("a", "x", {}); c = raw(tmp_path); c.execute("DROP TRIGGER audit_no_update"); c.execute("UPDATE audit_log SET staff='b'"); assert not P.staff.verify_audit() and crit(P) == []

# ---------------------------------------------------------------- EV3-006
def test_val_006_late_execution(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_00); w = P.payments.request_withdrawal(pid, 90_00, "AA", "w"); P.clock.advance(hours=1); ref = w["payment_id"]
    real = P.psp.payout; P.psp.payout = lambda *a: (_ for _ in ()).throw(TimeoutError()); raises("payout_unconfirmed", P.payments.review_withdrawal, ref, True, True); P.psp.payout = real
    # A: PSP honours cancel: a late execution AFTER the resolver is refused -> no double payment
    assert P.payments.resolve_stuck(ref)["status"] == "failed"; raises("psp_cancelled", P.psp.payout, 90_00, "USD", ref); assert P.psp.lookup(ref, "withdrawal") == []
    # B: PSP finishes its in-flight payout before processing cancel; cancel() has no way to say so and the code does not look again
    P = plat(tmp_path/"b"); pid = cash(P, 100_00); ref = P.payments.request_withdrawal(pid, 90_00, "AA", "w")["payment_id"]; P.clock.advance(hours=1); real = P.psp.payout; P.psp.payout = lambda *a: (_ for _ in ()).throw(TimeoutError()); raises("payout_unconfirmed", P.payments.review_withdrawal, ref, True, True)
    rc = P.psp.cancel; P.psp.cancel = lambda r, d: (real(90_00, "USD", r), rc(r, d))[1]
    P.payments.resolve_stuck(ref); print("player balance", P.wallet.player_balance(pid), "PSP paid", [x["amount"] for x in P.psp.lookup(ref, "withdrawal")]); assert P.wallet.player_balance(pid) == 100_00 and len(P.psp.lookup(ref, "withdrawal")) == 1

# ---------------------------------------------------------------- EV3-009
def test_val_009_compliance_internals_visible(tmp_path):
    P = plat(tmp_path, sweeps_only=True); c = api(P); _, h, pid = signup(c); P.coins.issue(pid, "SC", 50_00, key="s", txn_type="amoe", counts_toward_playthrough=False); P.players.open_case(pid, "manual", "x")
    r = c.post("/api/redeem", headers=h, json={"amount": 1000, "idempotency_key": "r"}).json(); l = c.get("/api/redemptions", headers=h).json(); P.bo_suspend("s", pid, True, "police request 77"); me_ = c.get("/api/me", headers=h).json()
    s = c.post("/api/signup", json={"username": "sanc1", "password": PW, "name": "Ivan Sanctioned", "dob": "1980-01-01", "state": "TX"}).json(); print(r["hold_reason"], l[0]["hold_reason"], me_["suspended_reason"], s["player"]["kyc_reason"])
    assert r["hold_reason"] == l[0]["hold_reason"] == "open_aml_case" and me_["suspended_reason"] == "police request 77" and s["player"]["kyc_reason"] == "sanctions_match"
    assert P.coins.balances(s["player"]["player_id"])["gc"] == 150_000_00     # EV3-042: rejected applicant holds the bonus

# ---------------------------------------------------------------- EV3-012
def test_val_012_paytable_vs_paid(tmp_path):
    P = plat(tmp_path); c = api(P); pid = sw(P); P.coins.issue(pid, "GC", 10**9, key="g", txn_type="staff_credit"); before = c.get("/api/config").json()["slots"]["neon-sevens"]; P.games.set_rtp("@slots", 7500, "adm"); after = c.get("/api/config").json()["slots"]["neon-sevens"]; assert before == after
    ratios = set()
    for i in range(300):
        r = P.games.play_game(pid, "neon-sevens", 2000, {}, "US", coin="GC")
        for s in r["outcome"]["spins"]:
            for w in s["wins"]: ratios.add(round(w["amount"]/(after["paytable"][w["symbol"]][str(w["count"])]*100*w["mult"]), 3))
    print("paid / displayed:", ratios); assert ratios == {0.781}
    P.games.set_rtp("@slots", 9600, "adm"); r96 = {round(w["amount"]/(after["paytable"][w["symbol"]][str(w["count"])]*100*w["mult"]), 3) for i in range(100) for s in P.games.play_game(pid, "neon-sevens", 2000, {}, "US", coin="GC")["outcome"]["spins"] for w in s["wins"]}; assert r96 == {1.0}
    raises("same_person", *(lambda q: (P.bo_decide, "adm", q["pending_approval"], True, ""))(P.bo_set_rtp("adm", "@slots", 7500)))      # the change does need two admins

# ---------------------------------------------------------------- EV3-014 / 016 / 025 (config)
def test_val_014_placeholder_address(tmp_path):
    cfg = Config(env="prod", sweeps_only=True, require_staff_mfa=True, allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True); assert cfg.startup_problems(2, 0) == []
    P = plat(tmp_path); pid = sw(P); assert P.sweeps.amoe_request(pid)["instructions"]["address"].startswith("SET THE MAILING ADDRESS"); P.sweeps.set_setting("amoe", {"per_day": 0}); raises("amoe_limit", P.sweeps.amoe_request, sw(P))

# ---------------------------------------------------------------- EV3-018
def test_val_018_key_reuse_returns_other_result(tmp_path):
    P = plat(tmp_path); pid = cash(P); a = P.payments.deposit(pid, 50_00, "tok_visa", "AA", "K"); assert P.payments.deposit(pid, 900_00, "tok_visa", "AA", "K")["amount"] == 50_00; assert P.payments.request_withdrawal(pid, 40_00, "AA", "K")["direction"] == "deposit"
    s = sw(P); P.sweeps.purchase(s, "p499", "tok_visa", "US", "K"); assert P.sweeps.purchase(s, "p9999", "tok_visa", "US", "K")["package_id"] == "p499"; P.coins.issue(s, "SC", 100_00, key="z", txn_type="amoe", counts_toward_playthrough=False)
    P.games.play_game(s, "baccarat", 500, {"bet": "banker"}, "US", coin="SC"); r = P.sweeps.redeem(s, 10_00, "US", "Q"); assert P.sweeps.redeem(s, 20_00, "US", "Q")["amount"] == 10_00; assert P.wallet.player_balance(pid) == 50_00

# ---------------------------------------------------------------- EV3-020 / 021 through the API
def test_val_020_reject_one_releases_other(tmp_path):
    P = plat(tmp_path); c = api(P); f = staff(P, "finance"); pid = cash(P); P.payments.deposit(pid, 100_00, "tok_visa", "AA", "d"); w1 = P.payments.request_withdrawal(pid, 30_00, "AA", "1"); w2 = P.payments.request_withdrawal(pid, 60_00, "AA", "2")
    u = lambda w: f"/api/backoffice/withdrawals/{w['payment_id']}/review"; r0 = c.post(u(w2), headers=f, json={"approve": True}); r1 = c.post(u(w1), headers=f, json={"approve": False}); r2 = c.post(u(w2), headers=f, json={"approve": True})
    print("finance approves w2 first:", r0.status_code, r0.json().get("error"), "| rejects w1:", r1.status_code, "| approves w2 again:", r2.status_code, r2.json()["status"], "wagered", P.payments._wagered(pid)); assert (r0.status_code, r1.status_code, r2.status_code) == (403, 200, 200) and r2.json()["status"] == "paid" and P.payments._wagered(pid) == 0
    # an unrelated case (large deposit) is NOT cleared by a rejection
    q = cash(P); P.players.open_case(q, "large_deposit", "x"); P.payments.deposit(q, 100_00, "tok_visa", "AA", "d2"); a = P.payments.request_withdrawal(q, 10_00, "AA", "3"); P.payments.review_withdrawal(a["payment_id"], False); assert len(P.players.open_cases(q)) == 1

def test_val_021_reported_releases_and_single_admin(tmp_path):
    P = plat(tmp_path); c = api(P); A = staff(P, "admin"); pid = cash(P); P.payments.deposit(pid, 100_00, "tok_visa", "AA", "d"); w = P.payments.request_withdrawal(pid, 60_00, "AA", "1"); case = P.players.open_cases(pid)[0]["case_id"]
    assert c.post(f"/api/backoffice/aml-cases/{case}/resolve", headers=A, json={"outcome": "reported", "note": "SAR filed"}).status_code == 200; r = c.post(f"/api/backoffice/withdrawals/{w['payment_id']}/review", headers=A, json={"approve": True}); assert r.json()["status"] == "paid"
    s = sw(P); P.coins.issue(s, "SC", 3000_00, key="z", txn_type="amoe", counts_toward_playthrough=False); rid = P.sweeps.redeem(s, 3000_00, "US", "r")["redemption_id"]; assert c.post(f"/api/backoffice/redemptions/{rid}/review", headers=staff(P, "finance"), json={"approve": True}).json()["status"] == "paid"
    assert not [l for f_ in (ROOT/"casino").glob("*.py") for l in f_.read_text().splitlines() if "'escalated'" in l and "UPDATE" in l]

# ---------------------------------------------------------------- EV3-025
def test_val_025_staff_and_player_lockouts(tmp_path):
    P = plat(tmp_path, require_staff_mfa=True); c = api(P); P.staff.create_user("amira", SP, "admin"); sec = P.staff.enroll_mfa("amira")["secret"]; from casino import staff as S
    codes = [c.post("/api/staff/login", json={"username": "amira", "password": SP}).json()["error"] for _ in range(5)]; good = S.totp(sec, int(P.clock.now().timestamp()//30)); r = c.post("/api/staff/login", json={"username": "amira", "password": SP, "otp": good}); print(codes, r.status_code); assert set(codes) == {"mfa_required"} and r.status_code == 429
    u, h, pid = signup(c)
    for i in range(30): c.post("/api/login", headers={"X-Forwarded-For": "6.6.6.6"}, json={"username": f"zz{i}", "password": "x"})
    assert c.post("/api/login", headers={"X-Forwarded-For": "9.9.9.9"}, json={"username": u, "password": PW}).status_code == 429

# ---------------------------------------------------------------- EV3-027
def test_val_027_task_without_title_breaks_rewards(tmp_path):
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c); P.sweeps.set_setting("tasks", [{"id": "a", "metric": "rounds", "target": 1, "gc": 1, "sc": 0}]); assert c.get("/api/rewards", headers=h).status_code == 500

# ---------------------------------------------------------------- EV3-032 / 034 / 040 / 041 / 042 / 044 / 045
def test_val_032_code_expiry_by_review_date(tmp_path):
    P = plat(tmp_path); r = P.sweeps.amoe_request(sw(P)); P.clock.advance(days=15); raises("code_expired", P.sweeps.amoe_review, "fin", r["request_id"], True); assert not [k_ for k_ in r if "receiv" in k_ or "postmark" in k_]

def test_val_034_big_withdrawal_no_hold(tmp_path):
    P = plat(tmp_path); pid = cash(P); P.payments.deposit(pid, 500_00, "tok_visa", "AA", "d"); P.games.play_game(pid, "roulette", 500_00, {"bets": [{"type": "red", "amount": 250_00}, {"type": "black", "amount": 250_00}]}, "AA")
    P.wallet.post(idempotency_key="bigwin", txn_type="win", currency="USD", ref_id="x", player_id=pid, legs=[("house:game_revenue:USD", -90_000_00), (f"player:{pid}:cash", 90_000_00)])     # imitates a large win
    r = P.payments.request_withdrawal(pid, 90_000_00, "AA", "w"); print(r["status"], P.players.open_cases(pid)); assert r["status"] == "paid" and P.players.open_cases(pid) == []

def test_val_040_return_checks(): 
    n = len(set(M.EXPECTED_RTP) | set(M.SHOOTERS)); print(n, "of", len(G.GAMES)); assert (n, len(G.GAMES)) == (9, 73)

def test_val_041_042_signup_edges(tmp_path):
    P = plat(tmp_path); c = api(P); post = lambda p, b: c.post(p, content=b, headers={"Content-Type": "application/json"}).status_code
    a = post("/api/login", '{"username":"abc","password":"\\ud800aaaaaaaaaa"}'); b = post("/api/signup", '{"username":"abcd","password":"\\ud800aaaaaaaaaa","name":"A","dob":"1990-01-01","state":"TX","jurisdiction":"US-SWEEPS"}')
    x = c.post("/api/signup", json={"username": "empt1", "password": PW, "name": "", "dob": "0001-01-01", "state": "TX", "jurisdiction": "US-SWEEPS"}); print(a, b, x.status_code, x.json()["player"]["kyc_status"]); assert a == b == 500 and x.json()["player"]["kyc_status"] == "verified"

def test_val_044_retried_hit_draws_again(tmp_path):
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c)
    for i in range(200):
        r = c.post("/api/play", headers=h, json={"game_id": "blackjack", "stake": 100}).json()
        if r["status"] != "open": continue
        a = c.post("/api/act", headers=h, json={"round_id": r["round_id"], "action": "hit"}).json()
        if a["status"] != "open": continue
        b = c.post("/api/act", headers=h, json={"round_id": r["round_id"], "action": "hit"}).json(); n = [len(x["outcome"]["player"]) for x in (r, a, b)]; print(n); assert n == [2, 3, 4]; return
    raise AssertionError("no hand found")

def test_val_045_pairs_exact():
    cards = [r + s for _ in range(6) for s in T.SUITS for r in T.RANKS]; tot = 0.0; a = cards[0]
    for b in cards[1:]: k_ = T.pair_kind(a, b); tot += (T.PAIR_PAYS[k_] + 1) if k_ else 0
    print("pairs side bet return", tot/311); assert abs(tot/311 - 292/311) < 1e-12

# ---------------------------------------------------------------- EV3-047 / 036 / 050 / 033
def test_val_047_stress_tool_password(tmp_path):
    P = plat(tmp_path); r = api(P).post("/api/signup", json={"username": "stress-1", "password": "password1", "name": "S", "dob": "1990-01-01", "state": "TX", "jurisdiction": "US-SWEEPS"}); assert r.status_code == 422 and '"password": "password1"' in (ROOT/"tools/stress_test.py").read_text()

def test_val_036_missing_functions(tmp_path):
    P = plat(tmp_path); cols = " ".join(r[1] for t in P.conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall() for r in P.conn.execute(f"PRAGMA table_info({t[0]})")).lower(); paths = " ".join(getattr(r, "path", "") for r in api(P).app.routes).lower()
    assert not [w for w in ("email", "phone", "consent", "terms", "tax", "loss_limit", "wager_limit", "session_limit") if w in cols] and not [w for w in ("reset", "forgot", "export", "erase", "delete", "tax") if w in paths]

def test_val_050_old_approval_still_executes(tmp_path):
    P = plat(tmp_path); a = cash(P); r = P.bo_credit("adm1", a, 5_000_00, "big", "k1"); P.clock.advance(days=900); P.bo_decide("adm2", r["pending_approval"], True, ""); assert P.wallet.player_balance(a) == 5_000_00
    q = P.bo_credit("adm1", a, 5_000_00, "again", "k2"); raises("same_person", P.bo_decide, "adm1", q["pending_approval"], False, "withdraw my own request")

def test_val_010_successful_logins_unlimited(tmp_path):
    P = plat(tmp_path); c = api(P); u, h, pid = signup(c); codes = {c.post("/api/login", json={"username": u, "password": PW}).status_code for _ in range(60)}; n = P.conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0]; print(codes, "sessions", n); assert codes == {200} and n == 61
