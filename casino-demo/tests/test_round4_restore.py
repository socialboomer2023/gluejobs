"""Round 4 audit: official restore, provider messages, cash disputes, names and dates of birth, jackpot games in the reports."""
import json
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.disputes import sign_webhook
from casino.platform import Config, Platform
from tests.conftest import staff_headers

ROOT = Path(__file__).resolve().parent.parent
SECRET = "whsec-" + "a" * 32
JUR = str(ROOT / "config" / "jurisdictions.json")


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv("CASINO_LEDGER_KEY", raising=False)


def make(path, **kw):
    return Platform(path, server_seed="unit-test-seed", config=Config(**{"two_person": False, "signups_per_hour": 10**6, "webhook_secret": SECRET, **kw}))


def person(P, name="Alice Smith", dob="1990-01-01", cash=False):
    return P.register(name, dob, "AA" if cash else "US", "JUR-A" if cash else "US-SWEEPS", None if cash else "TX")["player_id"]


def win(P, pid, sc, key="win"):
    P.coins.issue(pid, "SC", sc, key=f"{key}:{pid}", txn_type="promo", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")


def buy(P, pid, pk="p4999", key="b"):
    return P.sweeps.purchase(pid, pk, "tok_visa", "US", key)


def code_of(fn, *a, **k):
    with pytest.raises(ComplianceError) as e:
        fn(*a, **k)
    return e.value.code


def sound(P):
    assert P.wallet.trial_balance() == 0 and P.wallet.verify_chain() == [] and P.staff.verify_audit()
    assert not P.conn.execute("SELECT 1 FROM account_balances WHERE balance<0 AND account_id LIKE 'player:%'").fetchone()


def tool(data, *a):
    r = subprocess.run([sys.executable, str(ROOT / "tools/backup_db.py"), "--data-dir", str(data), *map(str, a)], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr + r.stdout
    return r


def restored(tmp_path, before, after, start=True, **kw):
    """`before` runs, a backup is made, `after` runs, the backup is restored."""
    data, out = tmp_path / "d", tmp_path / "b"
    P = make(data, **kw)
    P.start_session()
    ctx = before(P)
    P.conn.execute("PRAGMA wal_checkpoint(FULL)")
    tool(data, "--out", out)
    P.clock.advance(hours=1)
    after(P, ctx)
    now = P.clock.now()
    P.conn.close()
    tool(data, "--restore", next(out.glob("*.db")))
    P = make(data, **kw)
    P.clock.set(now)
    if start:
        P.start_session()
    return P, ctx


# ---------------------------------------------------------------- restore: money
def test_prize_paid_after_the_backup_is_not_paid_again(tmp_path):
    def before(P):
        a, b = person(P), person(P, "Bob Jones")
        win(P, a, 20000); win(P, b, 20000)
        return a, b, P.sweeps.redeem(a, 10000, "US", "early")["redemption_id"]

    def after(P, ctx):
        a, b, rid = ctx
        P.sweeps.review_redemption("fin", rid, True)                                      # asked before, paid after the backup
        late = P.sweeps.redeem(b, 15000, "US", "late")["redemption_id"]                   # asked and paid after the backup
        P.sweeps.review_redemption("fin", late, True)

    P, (a, b, rid) = restored(tmp_path, before, after)
    assert {r["id"]: r["kind"] for r in P.recovery.status()["report"]["payments"]}[rid] == "prize"
    assert code_of(P.sweeps.redeem, b, 15000, "US", "again") == "maintenance"
    assert code_of(P.sweeps.review_redemption, "fin", rid, True) == "not_pending"
    assert code_of(P.recovery.reopen, "adm", "x") == "payments_unsettled"
    assert P.recovery.settle_all("adm")["unsettled_payments"] == 0
    assert P.sweeps.get_redemption(rid)["status"] == "paid"
    assert P.coins.balances(b)["sc_redeemable"] == 5000 and P.coins.balances(a)["sc_redeemable"] == 10000
    assert len(P.conn.execute("SELECT * FROM psp_ledger WHERE direction='withdrawal'").fetchall()) == 2
    P.recovery.reopen("adm", "compared with the provider")
    assert P.sweeps.redeem(a, 5000, "US", "next")["status"] == "held"                     # a case looks at everybody whose money was affected
    sound(P)


def test_prize_from_winnings_the_backup_does_not_know_becomes_a_debt(tmp_path):
    def after(P, pid):
        win(P, pid, 20000)
        P.sweeps.review_redemption("fin", P.sweeps.redeem(pid, 20000, "US", "r")["redemption_id"], True)

    P, pid = restored(tmp_path, person, after)
    P.recovery.settle_all("adm")
    assert P.disputes.debt(pid) == 20000 and P.coins.balances(pid)["sc_redeemable"] == 0
    win(P, pid, 25000, "new")
    assert P.disputes.settle_debt("fin", pid) == {"player_id": pid, "settled": 20000, "debt": 0}
    sound(P)


def test_purchase_after_the_backup_is_credited_and_unpaid_one_is_not(tmp_path):
    def after(P, pid):
        buy(P, pid)
        real = P.psp.charge
        P.psp.charge = lambda *a: (_ for _ in ()).throw(TimeoutError())
        assert code_of(buy, P, pid, "p999", "lost") == "payment_unconfirmed"
        P.psp.charge = real

    P, pid = restored(tmp_path, person, after)
    sc = P.coins.balances(pid)["sc_redeemable"]
    P.recovery.settle_all("adm")
    st = {r["package_id"]: r["status"] for r in P.conn.execute("SELECT * FROM sweeps_purchases").fetchall()}
    assert st == {"p4999": "completed", "p999": "failed"} or st["p4999"] == "completed" and st["p999"] == "pending"
    assert P.coins.balances(pid)["sc_redeemable"] > sc
    assert buy(P, pid)["status"] == "completed" and P.conn.execute("SELECT COUNT(*) FROM psp_ledger").fetchone()[0] == 1    # the same request again
    sound(P)


def test_cash_withdrawal_after_the_backup_is_not_paid_again(tmp_path):
    def before(P):
        pid = person(P, cash=True)
        P.payments.deposit(pid, 40000, "tok_visa", "AA", "d")
        P.conn.execute("INSERT INTO game_rounds (round_id, player_id, game_id, stake, payout, params, outcome, created_at, coin) VALUES ('x',?,?,?,?,?,?,?,'cash')",
                       (pid, "coin-flip", 40000, 40000, "{}", "{}", P.clock.now().isoformat()))
        P.wallet.post(idempotency_key="bet", txn_type="bet", currency="USD", player_id=pid, legs=[(f"player:{pid}:cash", -40000), ("house:game_revenue:USD", 40000)])
        P.wallet.post(idempotency_key="pay", txn_type="payout", currency="USD", player_id=pid, legs=[(f"player:{pid}:cash", 40000), ("house:game_revenue:USD", -40000)])
        return pid

    def after(P, pid):
        assert P.payments.request_withdrawal(pid, 40000, "AA", "w")["status"] == "paid"
        P.payments.deposit(pid, 5000, "tok_visa", "AA", "d2")

    P, pid = restored(tmp_path, before, after)
    assert code_of(P.payments.request_withdrawal, pid, 40000, "AA", "w2") == "maintenance"
    P.recovery.settle_all("adm")
    assert P.wallet.player_balance(pid) == 5000
    assert sum(r[0] for r in P.conn.execute("SELECT amount FROM psp_ledger WHERE direction='withdrawal'").fetchall()) == 40000
    sound(P)


# ---------------------------------------------------------------- restore: protection
def test_protections_come_back_and_only_the_stricter_way(tmp_path):
    def before(P):
        ids = {n: person(P, n) for n in ("Excl One", "Susp Two", "Limit Three", "Close Four", "Free Five")}
        P.players.set_suspended(ids["Free Five"], "old matter")
        for n, role in (("adm1", "admin"), ("adm2", "admin")):
            P.staff.create_user(n, "a-long-staff-password", role)
        P.auth.create_user("free5", "correct-horse-1", ids["Free Five"]) if hasattr(P.auth, "create_user") else None
        return ids

    def after(P, ids):
        P.players.self_exclude(ids["Excl One"], 365)
        P.players.set_suspended(ids["Susp Two"], "fraud"); P.players.open_case(ids["Susp Two"], "staff_referral", "police")
        P.players.set_loss_limit(ids["Limit Three"], 700); P.players.set_deposit_limit(ids["Limit Three"], 900)
        P.privacy.close(ids["Close Four"], True)
        P.players.set_suspended(ids["Free Five"], None)
        P.staff.set_active("adm2", False)
        new = person(P, "New Six"); P.players.self_exclude(new, 100)
        ids["New Six"] = new

    P, ids = restored(tmp_path, before, after)
    P.recovery.reopen("adm1", "checked")
    p = lambda n: P.players.get(ids[n])
    play = lambda n: code_of(P.games.play_game, ids[n], "coin-flip", 100, {"pick": "heads"}, "US", coin="GC")
    assert play("Excl One") == "self_excluded" and play("Susp Two") == "account_suspended" and play("Close Four") == "account_closed"
    assert P.players.open_cases(ids["Susp Two"])
    assert (p("Limit Three")["daily_loss_limit"], p("Limit Three")["daily_deposit_limit"]) == (700, 900)
    assert p("Free Five")["suspended_reason"] == "old matter"                             # never the more lenient way
    assert P.players.is_excluded(p("New Six")) and code_of(person, P, "New Six") == "account_not_available"
    assert P.staff.is_disabled("adm2") and not P.staff.is_disabled("adm1")
    sound(P)


def test_open_round_cancelled_by_the_restore_is_not_play(tmp_path):
    def before(P):
        pid = person(P); win(P, pid, 5000)
        P.games.play_game(pid, "gem-mines", 1000, {"mines": 3}, "US", coin="SC")
        assert P.coins.state(pid)["sc_wagered"] == 1000
        return pid
    P, pid = restored(tmp_path, before, lambda P, pid: None)
    assert P.coins.state(pid)["sc_wagered"] == 0


def test_reopening_needs_a_second_admin_and_the_health_page_says_so(tmp_path):
    P, _ = restored(tmp_path, person, lambda P, c: None, two_person=True)
    with TestClient(create_app(P)) as c:
        a, b, f = staff_headers(P, username="adm-a"), staff_headers(P, username="adm-b"), staff_headers(P, "finance")
        assert any(x["key"] == "restore_hold" for x in P.monitor.run_once()["alerts"])
        assert c.post("/api/backoffice/recovery/open", json={"note": "checked"}, headers=f).status_code == 403
        r = c.post("/api/backoffice/recovery/open", json={"note": "checked"}, headers=a).json()
        assert c.get("/api/backoffice/recovery", headers=f).json()["on_hold"]
        assert c.post(f"/api/backoffice/approvals/{r['pending_approval']}", json={"approve": True, "note": ""}, headers=a).status_code == 403
        assert c.post(f"/api/backoffice/approvals/{r['pending_approval']}", json={"approve": True, "note": ""}, headers=b).status_code == 200
        assert not c.get("/api/backoffice/recovery", headers=f).json()["on_hold"]


def test_unreadable_previous_database_is_said_and_still_holds(tmp_path):
    P, pid = restored(tmp_path, person, lambda P, c: None, start=False)
    next((tmp_path / "d").glob("replaced-*/casino.db")).write_bytes(b"not a database" * 100)
    P.start_session()
    st = P.recovery.status()
    assert st["on_hold"] and not st["previous_readable"] and any("could not be read" in x for x in st["report"]["by_hand"])


def test_crash_between_start_anchor_and_commit_does_not_block_the_next_start(tmp_path):
    P = make(tmp_path)
    person(P)
    P.staff.audit("x", "y", {})
    real, calls = P.anchors.write, []
    P.anchors.write = lambda *a, **k: calls.append(P.conn.in_transaction) or real(*a, **k)
    P.start_session()
    assert calls == [False]


# ---------------------------------------------------------------- provider messages
def event(kind, ref, amount=4999, id_="1", reference="case1", currency="USD"):
    return {"id": id_, "type": kind, "data": {"merchant_ref": ref, "reference": reference, "amount": amount, "currency": currency}}


def send(P, ev):
    body = json.dumps(ev).encode()
    return P.disputes.receive(body, sign_webhook(SECRET, int(P.clock.now().timestamp()), body))["result"]


def test_message_that_arrives_too_early_is_applied_when_it_fits(tmp_path):
    P = make(tmp_path); pid = person(P)
    real, seen = P.psp.charge, []
    def charge(token, amount, cur, ref):
        seen.append(send(P, event("dispute.opened", ref)))
        return real(token, amount, cur, ref)
    P.psp.charge = charge
    b = buy(P, pid)
    assert seen == ["unmatched"]
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "disputed" and P.players.get(pid)["suspended_reason"]
    assert P.disputes.messages() == [] and send(P, event("dispute.opened", b["purchase_id"])) == "duplicate"
    sound(P)


def test_dispute_with_an_amount_that_does_not_fit_stops_the_player_and_can_be_closed(tmp_path):
    P = make(tmp_path); pid = person(P); b = buy(P, pid)
    assert send(P, event("dispute.opened", b["purchase_id"], 99999)) == "unmatched"
    assert P.players.get(pid)["suspended_reason"] and len(P.players.open_cases(pid)) == 1
    assert send(P, event("dispute.opened", b["purchase_id"], 99999)) == "unmatched" and len(P.players.open_cases(pid)) == 1
    alert = lambda: [a for a in P.monitor.run_once()["alerts"] if a["key"] == "psp_messages"]
    assert alert()
    with TestClient(create_app(P)) as c:
        f = staff_headers(P, "finance")
        m = c.get("/api/backoffice/provider-messages", headers=f).json()
        assert m[0]["amount"] == 99999
        assert c.post("/api/backoffice/provider-messages/close", json={"event_id": "1", "note": "booked by hand"}, headers=f).status_code == 200
    assert not alert() and send(P, event("dispute.opened", b["purchase_id"], 99999)) == "duplicate"


def test_charge_confirmed_after_we_gave_up_is_shown_to_staff(tmp_path):
    P = make(tmp_path); pid = person(P)
    P.psp.charge = lambda *a: (_ for _ in ()).throw(TimeoutError())
    code_of(buy, P, pid)
    ref = P.conn.execute("SELECT purchase_id FROM sweeps_purchases").fetchone()[0]
    P.clock.advance(hours=1)
    assert P.sweeps.resolve_stuck_purchase(ref)["status"] == "failed"
    assert send(P, event("charge.succeeded", ref)) == "unmatched" and "WAS charged" in P.disputes.messages()[0]["why"]


def test_refund_is_booked_at_the_amount_the_provider_gave_back(tmp_path):
    P = make(tmp_path); pid = person(P); b = buy(P, pid)
    P.psp.refund = lambda *a: (_ for _ in ()).throw(TimeoutError())
    code_of(P.disputes.refund, "fin", b["purchase_id"], 4999, "x")
    rid = P.conn.execute("SELECT reversal_id FROM sweeps_reversals").fetchone()[0]
    assert send(P, event("refund.succeeded", rid, 500, reference="re1")) == "applied"
    assert P.sweeps.get_purchase(b["purchase_id"])["refunded"] == 500 and P.sweeps.summary()["purchases_usd"] == 4499
    assert P.wallet.balance("house:sales:USD") == 4499
    sound(P)


def test_partly_lost_dispute_keeps_the_rest_of_the_sale(tmp_path):
    P = make(tmp_path); pid = person(P); b = buy(P, pid)
    assert send(P, event("dispute.opened", b["purchase_id"], 1000)) == "applied"
    assert send(P, event("dispute.opened", b["purchase_id"], 500, "2", "case2")) == "applied"
    assert send(P, event("dispute.lost", b["purchase_id"], 1000, "3")) == "applied"
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "disputed"
    assert send(P, event("dispute.won", b["purchase_id"], 500, "4", "case2")) == "applied"
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "completed" and P.sweeps.summary()["purchases_usd"] == 3999
    sound(P)


def test_debt_can_be_settled_and_a_won_dispute_gives_it_back(tmp_path):
    P = make(tmp_path); pid = person(P); b = buy(P, pid)
    sc = b["sc"]
    P.coins.take(pid, "SC", sc, key="lose", txn_type="staff_debit")                       # the coins have been used
    send(P, event("dispute.opened", b["purchase_id"]))
    assert P.disputes.debt(pid) == sc
    win(P, pid, sc + 1000)
    P.disputes.settle_debt("fin", pid)
    assert P.disputes.debt(pid) == 0 and P.coins.balances(pid)["sc_redeemable"] == 1000
    send(P, event("dispute.won", b["purchase_id"], id_="2"))
    assert P.coins.balances(pid)["sc_redeemable"] == sc + 1000
    sound(P)


# ---------------------------------------------------------------- the same for the cash model
def clearing(P):
    return P.wallet.balance("house:psp_clearing:USD")


def test_cash_dispute_refund_and_returned_payout_are_booked(tmp_path):
    P = make(tmp_path); pid = person(P, cash=True)
    d = P.payments.deposit(pid, 10000, "tok_visa", "AA", "d")
    P.wallet.post(idempotency_key="bet", txn_type="bet", currency="USD", player_id=pid, legs=[(f"player:{pid}:cash", -7000), ("house:game_revenue:USD", 7000)])
    assert send(P, event("refund.succeeded", d["payment_id"], 1000, "0", "re0")) == "applied"
    assert P.wallet.player_balance(pid) == 2000 and clearing(P) == -9000
    assert send(P, event("dispute.opened", d["payment_id"], 9000)) == "applied"
    assert P.wallet.player_balance(pid) == 0 and clearing(P) == 0 and P.payments.debt(pid) == 7000
    assert P.players.get(pid)["suspended_reason"] and P.players.open_cases(pid)
    P.admin_credit(pid, 8000, "winnings")
    assert P.bo_settle_debt("fin", pid)["debt"] == 0 and P.wallet.player_balance(pid) == 1000
    assert send(P, event("dispute.won", d["payment_id"], 9000, "2")) == "applied"
    assert P.wallet.player_balance(pid) == 10000 and clearing(P) == -9000 and P.wallet.balance("house:payment_losses:USD") == 0
    sound(P)


def test_cash_payout_the_bank_sent_back_returns_to_the_player(tmp_path):
    P = make(tmp_path); pid = person(P, cash=True)
    P.wallet.post(idempotency_key="w", txn_type="payout", currency="USD", player_id=pid, legs=[(f"player:{pid}:cash", 5000), ("house:game_revenue:USD", -5000)])
    w = P.payments.request_withdrawal(pid, 5000, "AA", "w")
    assert w["status"] == "paid"
    assert send(P, event("payout.returned", w["payment_id"], 5000)) == "applied"
    assert P.wallet.player_balance(pid) == 5000 and clearing(P) == 0 and P.payments._get(w["payment_id"])["status"] == "returned"
    sound(P)


# ---------------------------------------------------------------- names and dates of birth
@pytest.mark.parametrize("name", ["李伟", "Иван Петров", "محمد علي", "राम कुमार", "김민준"])
def test_names_in_every_script_are_recognised(tmp_path, name):
    P = make(tmp_path)
    P.players.self_exclude(person(P, name), 365)
    assert code_of(person, P, name) == "account_not_available"
    assert person(P, "Somebody Else")


@pytest.mark.parametrize("name", ["", " ", "-", "...", "123"])
def test_a_name_needs_letters(tmp_path, name):
    assert code_of(person, make(tmp_path), name) == "invalid_params"


def test_small_differences_in_other_scripts_still_match(tmp_path):
    from casino.identity import same_name
    assert same_name("Петров Иван", "иван  петров") and same_name("李 伟", "李伟") and same_name("Łukasz Søren", "Lukasz Soren")
    assert not same_name("李伟", "王芳") and not same_name("राम", "रीमा")


def test_unreadable_sanctions_entry_does_not_match_everybody():
    from casino.compliance import _name_key, sanctions_keys
    keys = sanctions_keys({"-", "Владимир Плохой"})
    assert "" not in keys and _name_key("ВЛАДИМИР плохой") in keys


@pytest.mark.parametrize("dob", ["19900101", "1990-W01-1", "1990W011", "1990-1-1", None])
def test_only_one_spelling_of_a_date_is_accepted(tmp_path, dob):
    P = make(tmp_path)
    assert code_of(person, P, dob=dob) == "invalid_params" and code_of(person, P, dob=dob, cash=True) == "invalid_params"


def test_dates_stored_in_another_spelling_are_corrected_and_the_exclusion_covers_them(tmp_path):
    P = make(tmp_path)
    a, b = person(P), person(P, "Alice  Smith")
    P.conn.execute("UPDATE players SET dob='19900101' WHERE player_id=?", (b,))
    P.players.self_exclude(a, 365)
    assert not P.players.is_excluded(P.players.get(b))
    P.conn.close()
    P = make(tmp_path)
    assert P.players.get(b)["dob"] == "1990-01-01" and P.players.is_excluded(P.players.get(b))


# ---------------------------------------------------------------- reports
def pipeline(P, spark):
    from etl.run_pipeline import run_all
    P.psp.export_settlement_files(P.lake)
    dq = run_all(spark, str(P.lake), JUR, verbose=False)
    assert not [r for r in dq if not r["passed"] and r["severity"] == "critical"]
    return lambda layer, t: [r.asDict() for r in spark.read.parquet(f"{P.lake}/{layer}/{t}").collect()]


def test_reports_work_with_jackpot_games_and_an_old_pool(tmp_path, spark):
    P = make(tmp_path); pid = person(P); win(P, pid, 100000)
    P.conn.execute("INSERT INTO jackpots (game_id, pool) VALUES ('olympus-gold@SC', 123456)")
    P.games._book_old_pools()
    for i in range(5):
        P.games.play_game(pid, "olympus-gold", 1000, {}, "US", coin="SC"); P.games.play_game(pid, "olympus-gold", 1000, {}, "US", coin="GC")
    read = pipeline(P, spark)
    stakes = {r["currency"]: r["stakes"] for r in read("gold", "ggr_daily")}
    assert stakes == {"SC": 5000, "GC": 5000}


def test_reports_follow_the_ledger_after_a_restore(tmp_path, spark):
    def after(P, pid):
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC", round_id="lost1")
        buy(P, pid)
    def before(P):
        pid = person(P)
        P.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="GC", round_id="kept1")
        return pid
    P, pid = restored(tmp_path, before, after)
    P.recovery.settle_all("adm")
    read = pipeline(P, spark)
    assert [r["round_id"] for r in read("silver", "game_rounds")] == ["kept1"]
    ids = {r[0] for r in P.conn.execute("SELECT txn_id FROM transactions").fetchall()}
    assert {r["txn_id"] for r in read("silver", "wallet_postings")} == ids
    assert [(r["amount"], r["status"]) for r in read("silver", "payments")] == [(4999, "completed")]
    assert read("gold", "player_balances")[0]["player_id"] == pid


def test_staff_cannot_take_coins_back_while_a_debt_is_open(tmp_path):
    """Otherwise the player pays twice: once by the take-back, once when the debt is settled."""
    P = make(tmp_path); pid = person(P); b = buy(P, pid)
    P.coins.take(pid, "SC", b["sc"], key="lose", txn_type="staff_debit")
    send(P, event("dispute.opened", b["purchase_id"]))
    win(P, pid, b["sc"] + 1000)
    assert code_of(lambda: P.bo_debit("fin", pid, 500, "by mistake", "k1", "SC")) == "debt_open"
    P.bo_settle_debt("fin", pid)
    P.bo_debit("fin", pid, 500, "by mistake", "k2", "SC")
    assert P.coins.balances(pid)["sc_redeemable"] == 500
    sound(P)
