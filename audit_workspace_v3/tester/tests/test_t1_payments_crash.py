"""Failure injection at every step boundary, incl. real SIGKILL in a child process."""
import os, signal, subprocess, sys, textwrap, sqlite3
from pathlib import Path
import pytest
from h import *
ROOT = Path(__file__).resolve().parent.parent

def child(d, body):
    """run `body` in a separate process against data folder d; the body kills itself with SIGKILL"""
    src = textwrap.dedent(f"""
        import sys, os, signal; sys.path[:0]=[{str(ROOT)!r},{str(ROOT/'audit_tests')!r}]
        from h import *
        P=plat({str(d)!r})
        die=lambda *a,**k: os.kill(os.getpid(), signal.SIGKILL)
        """) + textwrap.dedent(body)
    r = subprocess.run([sys.executable, "-c", src], capture_output=True, text=True, timeout=60)
    assert r.returncode == -9, (r.returncode, r.stderr[-800:])

def bal(P, pid): return P.wallet.player_balance(pid), P.wallet.balance(f"player:{pid}:pending_withdrawal")

def test_repro_kill_between_approved_and_paying_strands_withdrawal(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_00)
    for _ in range(1): P.games.play_game(pid, "roulette", 100_00, {"bets":[{"type":"red","amount":50_00},{"type":"black","amount":50_00}]}, "AA")
    b0 = P.wallet.player_balance(pid)
    assert b0 == 100_00      # 100.00 wagered = funded, so the withdrawal is auto-approved with no hold
    P.conn.close()
    child(tmp_path, f"""
        P.payments._payout=die
        P.payments.request_withdrawal({pid!r}, 40_00, 'AA', 'w1')""")
    P = plat(tmp_path)
    row = dict(P.conn.execute("SELECT * FROM payments WHERE direction='withdrawal'").fetchone())
    P.clock.advance(days=3)
    print("row", row["status"], "bal/pending", bal(P, pid), "stuck list", P.bo_stuck_payments()["payments"])
    assert row["status"] == "approved" and bal(P, pid)[1] == 40_00
    assert P.bo_stuck_payments()["payments"] == []                      # never listed
    raises("not_stuck", P.payments.resolve_stuck, row["payment_id"])    # cannot be resolved
    raises("not_held", P.payments.review_withdrawal, row["payment_id"], True, True)
    raises("not_held", P.payments.review_withdrawal, row["payment_id"], False)
    assert P.payments.request_withdrawal(pid, 40_00, "AA", "w1")["status"] == "approved"   # client retry does nothing
    P.monitor.run_once(); assert not [a for a in P.monitor.state["alerts"] if "stuck" in a["key"]]

def _redeemable(P):
    pid = sw(P); P.coins.issue(pid, "SC", 100_00, key=k(), txn_type="amoe", counts_toward_playthrough=False); return pid

def test_repro_kill_between_approved_and_paying_strands_redemption(tmp_path):
    P = plat(tmp_path); pid = _redeemable(P); rid = P.sweeps.redeem(pid, 60_00, "US", "r1")["redemption_id"]; P.conn.close()
    child(tmp_path, f"""
        P.sweeps._pay=die
        P.sweeps.review_redemption('fin', {rid!r}, True)""")
    P = plat(tmp_path); P.clock.advance(days=3)
    assert P.sweeps.get_redemption(rid)["status"] == "approved" and P.coins.balances(pid)["sc_pending"] == 60_00
    assert P.bo_stuck_payments()["redemptions"] == []
    raises("not_stuck", P.sweeps.resolve_stuck, rid, "a"); raises("not_pending", P.sweeps.review_redemption, "a", rid, True, True)
    assert P.sweeps.summary()["redemptions_open"] == 0
    P.monitor.run_once(); assert not [a for a in P.monitor.state["alerts"] if "stuck" in a["key"]]

@pytest.mark.parametrize("where", ["before_psp", "after_psp"])
def test_control_kill_around_psp_deposit_recovers(tmp_path, where):
    P = plat(tmp_path); pid = cash(P); P.conn.close()
    child(tmp_path, ("P.psp.charge=die\n" if where == "before_psp" else "P.payments._complete_deposit=die\n") + f"P.payments.deposit({pid!r}, 50_00, 'tok_visa', 'AA', 'd1')")
    P = plat(tmp_path); P.clock.advance(minutes=20)
    row = P.bo_stuck_payments()["payments"][0]; P.payments.resolve_stuck(row["payment_id"])
    assert bal(P, pid)[0] == (0 if where == "before_psp" else 50_00); invariants(P)

@pytest.mark.parametrize("where", ["before_psp", "after_psp"])
def test_control_kill_around_psp_payout_recovers(tmp_path, where):
    P = plat(tmp_path); pid = _redeemable(P); rid = P.sweeps.redeem(pid, 60_00, "US", "r1")["redemption_id"]; P.conn.close()
    child(tmp_path, ("P.psp.payout=die\n" if where == "before_psp" else "P.sweeps._finish_pay=die\n") + f"P.sweeps.review_redemption('fin', {rid!r}, True)")
    P = plat(tmp_path); P.clock.advance(minutes=20); P.sweeps.resolve_stuck(rid, "a")
    b = P.coins.balances(pid); assert b["sc_pending"] == 0 and b["sc_redeemable"] == (100_00 if where == "before_psp" else 40_00); invariants(P)

def test_repro_kill_after_ledger_commit_loses_the_aml_case(tmp_path):
    P = plat(tmp_path); pid = cash(P); P.players.set_deposit_limit(pid, 500_000); P.clock.advance(hours=25); P.players.get(pid)
    P.conn.close()
    child(tmp_path, f"""
        P.clock.advance(hours=25)
        P.conn.execute("UPDATE players SET daily_deposit_limit=500000")
        P.players.open_case=die
        P.payments.deposit({pid!r}, 300_000, 'tok_visa', 'AA', 'd1')""")
    P = plat(tmp_path)
    assert P.wallet.player_balance(pid) == 300_000
    r = P.payments.deposit(pid, 300_000, "tok_visa", "AA", "d1"); assert r["status"] == "completed"
    assert P.players.open_cases(pid) == []        # 3,000.00 > 2,000.00 threshold, but no source-of-funds case exists or ever will

def test_repro_grace_period_counts_from_request_not_from_payout(tmp_path):
    """resolve_stuck() must wait 15 min after the PSP call; it measures from created_at, so a withdrawal reviewed later has no grace at all."""
    P = plat(tmp_path); pid = _redeemable(P); rid = P.sweeps.redeem(pid, 60_00, "US", "r1")["redemption_id"]
    P.clock.advance(hours=5)
    def boom(*a): raise TimeoutError("psp timeout")
    P.psp.payout = boom
    raises("payout_unconfirmed", P.sweeps.review_redemption, "fin", rid, True)      # the PSP call happened NOW
    assert P.sweeps.resolve_stuck(rid, "adm")["status"] == "failed"                  # 0 seconds later: accepted, coins returned
    assert P.coins.balances(pid)["sc_redeemable"] == 100_00

def test_repro_fee_change_makes_stuck_paid_redemption_unresolvable(tmp_path):
    P = plat(tmp_path); pid = _redeemable(P); rid = P.sweeps.redeem(pid, 60_00, "US", "r1")["redemption_id"]
    real = P.sweeps._finish_pay; P.sweeps._finish_pay = lambda *a: (_ for _ in ()).throw(RuntimeError("crash after PSP paid"))
    try: P.sweeps.review_redemption("fin", rid, True)
    except RuntimeError: pass
    P.sweeps._finish_pay = real; P.sweeps.set_setting("redemption", {"fee_pct": 5}); P.clock.advance(minutes=30)
    raises("psp_mismatch", P.sweeps.resolve_stuck, rid, "adm")           # player was paid 60.00; SC stay pending, never booked
    print(dict(P.sweeps.get_redemption(rid)))

def test_repro_fee_changes_between_request_and_payment(tmp_path):
    """The UI confirms '$60.00' at request time; the amount paid uses the fee at approval time and the fee is not stored."""
    P = plat(tmp_path); pid = _redeemable(P); rid = P.sweeps.redeem(pid, 60_00, "US", "r1")["redemption_id"]
    P.sweeps.set_setting("redemption", {"fee_pct": 50}); P.sweeps.review_redemption("fin", rid, True)
    assert P.conn.execute("SELECT amount FROM psp_ledger WHERE merchant_ref=?", (rid,)).fetchone()[0] == 30_00
    assert "fee" not in " ".join(P.sweeps.get_redemption(rid))
    assert P.sweeps.summary()["redeemed_usd"] == 60_00                  # back office overstates cash paid: 60.00 vs 30.00

def test_repro_retry_after_unconfirmed_purchase_returns_success(tmp_path):
    P = plat(tmp_path, sweeps_only=True); c = api(P); u, h, pid = signup(c)
    def boom(*a): raise TimeoutError()
    P.psp.charge = boom
    b = {"package_id": "p999", "idempotency_key": "ck1", "card_token": "tok_visa"}; g0 = P.coins.balances(pid)
    r1 = c.post("/api/store/purchase", json=b, headers=h); r2 = c.post("/api/store/purchase", json=b, headers=h)
    print(r1.status_code, r1.json(), "|", r2.status_code, r2.json()["status"], r2.json()["gc"])
    assert r1.status_code == 502 and r2.status_code == 201 and r2.json()["status"] == "pending" and P.coins.balances(pid) == g0

def test_repro_no_refund_chargeback_or_debit_path(tmp_path):
    P = plat(tmp_path); c = api(P); s = staff(P)
    paths = [r.path for r in c.app.routes if hasattr(r, "path")]
    assert not [p for p in paths if any(w in p.lower() for w in ("refund", "chargeback", "webhook", "reversal", "debit", "adjust"))]
    pid = cash(P, 10_00); r = c.post("/api/backoffice/credit", headers=s, json={"player": pid, "amount": -500, "reason": "fix", "idempotency_key": "x"}); assert r.status_code == 422

def test_repro_restored_backup_repeats_rng(tmp_path):
    """Restore = same seed + rolled back nonce: outcomes the player has already seen come out again."""
    import shutil
    P = Platform(tmp_path/"a", config=Config(two_person=False)); pid = cash(P, 10_000_00)
    b = tmp_path/"b"; b.mkdir(); dst = sqlite3.connect(b/"casino.db"); P.conn.backup(dst); dst.close(); shutil.copy(tmp_path/"a"/"ledger.key", b/"ledger.key")
    seen = [P.games.play_game(pid, "roulette", 100, {"bets":[{"type":"red","amount":100}]}, "AA", "mine")["outcome"]["number"] for _ in range(20)]
    Q = Platform(b, config=Config(two_person=False)); b0 = Q.wallet.player_balance(pid)
    wins = 0
    for n in seen: wins += Q.games.play_game(pid, "roulette", 500_00, {"bets":[{"type":"straight","value":n,"amount":500_00}]}, "AA", "mine")["payout"] > 0
    print("wins", wins, "of 20; profit", (Q.wallet.player_balance(pid)-b0)/100); assert wins == 20

def test_repro_restored_backup_reuses_event_ids(tmp_path):
    import shutil, json
    P = plat(tmp_path/"a"); pid = cash(P, 100_00); (tmp_path/"b").mkdir(); dst = sqlite3.connect(tmp_path/"b"/"casino.db"); P.conn.backup(dst); dst.close(); shutil.copy(tmp_path/"a"/"ledger.key", tmp_path/"b"/"ledger.key")
    P.payments.deposit(pid, 11_00, "tok_visa", "AA", "d1"); shutil.copytree(tmp_path/"a"/"lake", tmp_path/"b"/"lake")
    Q = plat(tmp_path/"b"); Q.payments.deposit(pid, 22_00, "tok_visa", "AA", "d2")
    ids = {}
    for f in (tmp_path/"b"/"lake").rglob("*.jsonl"):
        for l in f.read_text().splitlines(): e = json.loads(l); ids.setdefault(e["event_id"], set()).add(json.dumps(e["payload"], sort_keys=True))
    clash = {i for i, v in ids.items() if len(v) > 1}; print("event ids with different content:", len(clash)); assert clash
