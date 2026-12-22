"""Payout accounts, waiting period, return to source, refunds, disputes, provider messages and staff take-backs (FM3-043, 013, 007)."""
import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.disputes import sign_webhook
from casino.platform import Config, Platform
from tests.conftest import staff_headers

SECRET = "whsec-" + "a" * 32


def make(path, **kw):
    return Platform(path, server_seed="unit-test-seed", config=Config(**{"two_person": False, "sweeps_only": True, "signups_per_hour": 10**6,
                                                                        "webhook_secret": SECRET, **kw}))


@pytest.fixture
def P(tmp_path):
    return make(tmp_path)


def person(P, name="Alice Smith"):
    return P.register(name, "1990-01-01", "US", "US-SWEEPS", "TX")["player_id"]


def buy(P, pid, pk="p4999", key="b", token="tok_visa"):
    return P.sweeps.purchase(pid, pk, token, "US", key)


def played(P, pid):
    P.conn.execute("UPDATE coin_state SET sc_wagered = 10 * sc_required WHERE player_id=?", (pid,))


def win(P, pid, sc, key="win"):
    P.coins.issue(pid, "SC", sc, key=f"{key}:{pid}", txn_type="promo", counts_toward_playthrough=False)


def code_of(fn, *a, **k):
    with pytest.raises(ComplianceError) as e:
        fn(*a, **k)
    return e.value.code


def sound(P):
    assert P.wallet.trial_balance() == 0 and P.wallet.verify_chain() == []
    assert not P.conn.execute("SELECT 1 FROM account_balances WHERE balance<0 AND account_id LIKE 'player:%'").fetchone()


def usd(P, name):
    return P.wallet.balance(f"house:{name}:USD")


# ---------------------------------------------------------------- waiting period
def test_card_money_waits_before_it_is_paid_out(tmp_path):
    P = make(tmp_path, purchase_hold_days=14)
    pid = person(P); buy(P, pid); played(P, pid)
    r = P.sweeps.redeem(pid, 5000, "US", "r")
    assert r["status"] == "pending_review" and r["hold_until"]
    assert code_of(P.sweeps.review_redemption, "fin", r["redemption_id"], True) == "purchase_hold"
    P.clock.advance(days=13, hours=23)
    assert code_of(P.sweeps.review_redemption, "fin", r["redemption_id"], True, aml_override=True) == "purchase_hold"
    P.clock.advance(hours=2)
    assert P.sweeps.review_redemption("fin", r["redemption_id"], True)["status"] == "paid"


def test_automatic_payment_also_waits_and_no_purchase_means_no_wait(tmp_path):
    P = make(tmp_path, purchase_hold_days=14)
    P.sweeps.set_setting("redemption", {"manual_review": False})
    a, b = person(P), person(P, "Bob Jones")
    buy(P, a); played(P, a); win(P, b, 5000)
    assert P.sweeps.redeem(a, 5000, "US", "r")["status"] == "pending_review"
    assert P.sweeps.redeem(b, 5000, "US", "r")["status"] == "paid"


def test_reviewer_sees_where_the_money_came_from(P):
    pid = person(P); buy(P, pid); played(P, pid)
    P.sweeps.redeem(pid, 5000, "US", "r")
    row = P.sweeps.redemption_queue("open")[0]
    assert row["purchases_total"] == 4999 and row["last_purchase_at"]


# ---------------------------------------------------------------- payout account
@pytest.fixture
def strict(tmp_path):
    return make(tmp_path, require_payout_method=True, return_to_source=True)


def test_nothing_is_paid_without_a_verified_account(strict):
    P = strict
    pid = person(P); win(P, pid, 5000)
    assert code_of(P.sweeps.redeem, pid, 5000, "US", "r") == "payout_method_required"
    assert code_of(P.payouts.add, pid, "tok_bank_other") == "payout_method_rejected"          # account in somebody else's name
    m = P.payouts.add(pid, "tok_bank_abcd")
    r = P.sweeps.redeem(pid, 5000, "US", "r")
    assert r["dest_kind"] == "bank" and r["dest_ref"] == m["method_id"]
    seen = []
    real = P.psp.payout
    P.psp.payout = lambda *a, **k: seen.append(k) or real(*a, **k)
    P.sweeps.review_redemption("fin", r["redemption_id"], True)
    assert seen[0]["destination"]["token"] == "tok_bank_abcd"


def test_changed_account_waits_a_day_and_old_one_is_retired(strict):
    P = strict
    pid = person(P); win(P, pid, 5000)
    P.payouts.add(pid, "tok_bank_abcd")
    P.payouts.add(pid, "tok_bank_thief")
    assert code_of(P.sweeps.redeem, pid, 5000, "US", "r") == "payout_method_waiting"
    P.clock.advance(hours=25)
    assert P.sweeps.redeem(pid, 5000, "US", "r")["dest_label"].endswith("hief")


def test_queued_request_is_not_redirected_to_a_new_account(strict):
    P = strict
    pid = person(P); win(P, pid, 5000)
    first = P.payouts.add(pid, "tok_bank_abcd")
    r = P.sweeps.redeem(pid, 5000, "US", "r")
    P.payouts.add(pid, "tok_bank_efgh")
    assert P.sweeps.get_redemption(r["redemption_id"])["dest_ref"] == first["method_id"]


def test_account_is_added_with_the_password_and_shown_masked(strict):
    P = strict
    with TestClient(create_app(P)) as c:
        r = c.post("/api/signup", json={"username": "alice1", "password": "correct-horse-1", "name": "Alice Smith", "dob": "1990-01-01", "state": "TX"})
        h = {"Authorization": "Bearer " + r.json()["token"]}
        body = {"token": "tok_bank_abcd", "password": "wrong-password-1"}
        assert c.post("/api/payout-method", json=body, headers=h).status_code == 401
        assert c.post("/api/payout-method", json={**body, "password": "correct-horse-1"}, headers=h).status_code == 201
        m = c.get("/api/payout-method", headers=h)
        assert m.json()["method"]["label"] == "Bank account ••abcd" and "tok_bank" not in m.text


# ---------------------------------------------------------------- return to source
def test_purchases_go_back_to_their_card_first(strict):
    P = strict
    pid = person(P); buy(P, pid); played(P, pid); win(P, pid, 10_000)
    P.payouts.add(pid, "tok_bank_abcd")
    r = P.sweeps.redeem(pid, 12_000, "US", "r")
    rows = P.sweeps.redemptions_for(pid)
    assert sorted((x["dest_kind"], x["amount"]) for x in rows) == [("bank", 12_000 - 4999), ("card", 4999)]
    assert r["parts"] == 2 and r["total"] == 12_000
    assert P.sweeps.redeem(pid, 12_000, "US", "r")["redemption_id"] == r["redemption_id"]              # same key: nothing new
    assert len(P.sweeps.redemptions_for(pid)) == 2
    P.sweeps.redeem(pid, 1000, "US", "r2")
    assert P.sweeps.redemptions_for(pid)[0]["dest_kind"] == "bank"                                       # the card has been repaid
    sound(P)


def test_only_card_money_needs_no_bank_account_and_two_cards_are_kept_apart(strict):
    P = strict
    pid = person(P); buy(P, pid, "p999", "a", "tok_visa"); buy(P, pid, "p999", "b", "tok_mastercard"); played(P, pid)
    P.sweeps.redeem(pid, 1500, "US", "r")
    assert sorted((x["dest_ref"], x["amount"]) for x in P.sweeps.redemptions_for(pid)) == [("tok_mastercard", 501), ("tok_visa", 999)]


# ---------------------------------------------------------------- refunds
def test_full_refund_takes_the_coins_back(P):
    pid = person(P); before = P.coins.balances(pid)
    b = buy(P, pid)
    r = P.bo_refund("fin", b["purchase_id"], None, "changed their mind")
    assert r["status"] == "completed" and P.coins.balances(pid) == before
    assert usd(P, "sales") == 0 and usd(P, "psp_clearing") == 0
    assert P.coins.state(pid)["sc_required"] == 0
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "refunded"
    assert code_of(P.bo_refund, "fin", b["purchase_id"], None, "again") == "not_refundable"
    sound(P)


def test_partial_refund_and_no_more_than_paid(P):
    pid = person(P); b = buy(P, pid, "p999")
    P.bo_refund("fin", b["purchase_id"], 333, "partly")
    assert P.coins.balances(pid)["sc_redeemable"] == 1000 - 1000 * 333 // 999
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "completed"
    assert code_of(P.bo_refund, "fin", b["purchase_id"], 667, "too much") == "invalid_amount"
    P.bo_refund("fin", b["purchase_id"], 666, "rest")
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "refunded" and P.coins.balances(pid)["sc_redeemable"] == 0
    sound(P)


def test_refund_of_used_coins_needs_an_explicit_decision(P):
    pid = person(P); b = buy(P, pid)
    P.coins.take(pid, "SC", 4000, key="spent", txn_type="staff_debit")
    assert code_of(P.bo_refund, "fin", b["purchase_id"], None, "used") == "coins_already_used"
    r = P.bo_refund("fin", b["purchase_id"], None, "goodwill", allow_used=True)
    assert r["status"] == "completed" and r["sc_short"] == 4000
    sound(P)


def test_refund_outcome_unknown_is_resolved_from_the_providers_answer(P, monkeypatch):
    pid = person(P); b = buy(P, pid); coins = P.coins.balances(pid)["sc_redeemable"]
    real = P.psp.refund
    monkeypatch.setattr(P.psp, "refund", lambda *a, **k: (_ for _ in ()).throw(ConnectionError()))
    assert code_of(P.bo_refund, "fin", b["purchase_id"], None, "x") == "payment_unconfirmed"
    rid = P.bo_stuck_payments(0)["refunds"][0]["reversal_id"]
    assert P.coins.balances(pid)["sc_redeemable"] == 0                     # ring-fenced meanwhile
    monkeypatch.setattr(P.psp, "refund", real)
    P.clock.advance(minutes=20)
    assert P.bo_resolve_stuck("adm", "refund", rid)["status"] == "failed"
    assert P.coins.balances(pid)["sc_redeemable"] == coins and usd(P, "sales") == 4999
    sound(P)


def test_refund_needs_a_second_person(tmp_path):
    P = make(tmp_path, two_person=True)
    pid = person(P); b = buy(P, pid)
    a = P.bo_refund("ann", b["purchase_id"], None, "x")["pending_approval"]
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "completed"
    assert P.bo_decide("bob", a, True, "")["result"]["status"] == "completed"


# ---------------------------------------------------------------- provider messages
def event(type_, ref, amount=4999, id_="ev1", reference="dp_1", **kw):
    return json.dumps({"id": id_, "type": type_, "data": {"merchant_ref": ref, "reference": reference, "amount": amount, "currency": "USD", **kw}})


def send(P, c, body, secret=SECRET, ts=None, sig=None):
    ts = ts if ts is not None else int(P.clock.now().timestamp())
    return c.post("/api/psp/webhook", content=body, headers={"X-Webhook-Signature": sig or sign_webhook(secret, ts, body.encode())})


@pytest.fixture
def web(P):
    with TestClient(create_app(P)) as c:
        yield c


def test_messages_must_be_signed_fresh_and_enabled(P, web, tmp_path):
    b = buy(P, person(P)); body = event("dispute.opened", b["purchase_id"]); now = int(P.clock.now().timestamp())
    for bad in ({"secret": "other"}, {"ts": now - 3600}, {"ts": now + 3600}, {"sig": "x"}, {"sig": f"t={now}"}, {"sig": "t=abc,v1=é".encode()}):
        assert send(P, web, body, **bad).status_code == 401, bad
    assert web.post("/api/psp/webhook", content=body).status_code == 401
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "completed"
    Q = make(tmp_path / "q", webhook_secret=None)
    with TestClient(create_app(Q)) as c:
        assert send(Q, c, body).status_code == 404


def test_lost_dispute(P, web):
    pid = person(P); b = buy(P, pid); win(P, pid, 10_000); played(P, pid)
    r = P.sweeps.redeem(pid, 12_000, "US", "r")["redemption_id"]
    body = event("dispute.opened", b["purchase_id"])
    assert send(P, web, body).json()["result"] == "applied"
    assert P.players.get(pid)["suspended_reason"] and [c["rule"] for c in P.players.open_cases(pid)] == ["payment_dispute"]
    assert P.sweeps.get_redemption(r)["status"] == "rejected"                                   # nothing leaves while disputed
    assert P.coins.balances(pid)["sc_redeemable"] == 10_000 and usd(P, "sales") == 0
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "disputed"
    assert send(P, web, body).json()["result"] == "duplicate"
    assert send(P, web, event("dispute.opened", b["purchase_id"], 1)).status_code == 409          # same id, other content
    assert send(P, web, event("dispute.lost", b["purchase_id"], id_="ev2")).json()["result"] == "applied"
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "charged_back" and usd(P, "sales") == 0
    sound(P)


def test_won_dispute_gives_everything_back_but_staff_reinstate(P, web):
    pid = person(P); b = buy(P, pid); bal = P.coins.balances(pid)
    send(P, web, event("dispute.opened", b["purchase_id"]))
    send(P, web, event("dispute.won", b["purchase_id"], id_="ev2"))
    assert P.coins.balances(pid) == bal and usd(P, "sales") == 4999
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "completed" and P.players.get(pid)["suspended_reason"]
    sound(P)


def test_messages_out_of_order(P, web):
    pid = person(P); a, b = buy(P, pid, key="a"), buy(P, pid, key="b")
    send(P, web, event("dispute.lost", a["purchase_id"], id_="1", reference="dp_a"))
    send(P, web, event("dispute.opened", a["purchase_id"], id_="2", reference="dp_a"))
    assert P.sweeps.get_purchase(a["purchase_id"])["status"] == "charged_back"
    send(P, web, event("dispute.won", b["purchase_id"], id_="3", reference="dp_b"))
    send(P, web, event("dispute.opened", b["purchase_id"], id_="4", reference="dp_b"))
    assert P.sweeps.get_purchase(b["purchase_id"])["status"] == "completed"
    assert usd(P, "sales") == 4999
    sound(P)


def test_spent_coins_become_a_debt_that_later_prizes_pay_off(P, web):
    pid = person(P); b = buy(P, pid)
    P.coins.take(pid, "SC", 5000, key="spent", txn_type="staff_debit")
    send(P, web, event("dispute.lost", b["purchase_id"]))
    assert P.coins.balances(pid)["sc_redeemable"] == 0 and P.disputes.debt(pid) == 5000
    P.players.set_suspended(pid, None); win(P, pid, 6000); played(P, pid)
    assert code_of(P.sweeps.redeem, pid, 6000, "US", "r") == "insufficient_redeemable"
    assert P.sweeps.redeem(pid, 1000, "US", "r")["amount"] == 1000
    sound(P)


def test_returned_payout_gives_the_coins_back(P, web):
    pid = person(P); win(P, pid, 5000)
    r = P.sweeps.redeem(pid, 5000, "US", "r")["redemption_id"]
    P.sweeps.review_redemption("fin", r, True)
    for i in ("1", "2"):
        send(P, web, event("payout.returned", r, 5000, id_=i, reference="rt_1"))
    assert P.sweeps.get_redemption(r)["status"] == "returned" and P.coins.balances(pid)["sc_redeemable"] == 5000
    assert usd(P, "prize_payouts") == 0
    sound(P)


def test_confirmations_finish_stuck_payments(P, web, monkeypatch):
    pid = person(P); real = P.psp.charge
    def late(*a):
        real(*a); raise ConnectionError()
    monkeypatch.setattr(P.psp, "charge", late)
    code_of(buy, P, pid)
    pur = P.conn.execute("SELECT purchase_id FROM sweeps_purchases").fetchone()[0]
    send(P, web, event("charge.succeeded", pur))
    assert P.sweeps.get_purchase(pur)["status"] == "completed" and P.coins.balances(pid)["sc_redeemable"] == 5000


def test_unknown_or_wrong_messages_are_kept_for_staff(P, web):
    b = buy(P, person(P))
    assert send(P, web, event("dispute.opened", "nope")).json()["result"] == "unmatched"
    assert send(P, web, event("dispute.opened", b["purchase_id"], 9999, id_="2")).json()["result"] == "unmatched"
    assert send(P, web, event("something.else", b["purchase_id"], id_="3")).json()["result"] == "ignored"
    assert send(P, web, "[1]").status_code == 422
    P.monitor.run_once()
    assert "psp_messages" in [a["key"] for a in P.monitor.state["alerts"]]


# ---------------------------------------------------------------- staff take-back
def test_staff_can_take_back_a_wrong_credit(P, web):
    pid = person(P); fin = staff_headers(P, "finance")
    c0 = P.coins.state(pid)["sc_required"]
    P.bo_credit("ann", pid, 50_000, "typing error", "k", "SC")
    body = {"player": pid, "amount": 50_000, "reason": "wrong player", "idempotency_key": "d1", "coin": "SC"}
    assert web.post("/api/backoffice/debit", json=body, headers=staff_headers(P, "support")).status_code == 403
    for _ in range(2):
        assert web.post("/api/backoffice/debit", json=body, headers=fin).status_code == 201
    assert P.coins.balances(pid)["sc_redeemable"] == 0 and P.coins.state(pid)["sc_required"] == c0
    assert web.post("/api/backoffice/debit", json={**body, "idempotency_key": "d2"}, headers=fin).status_code == 402
    assert "staff_debit" in [r["action"] for r in P.staff.audit_rows(10)]
    sound(P)


def test_large_take_back_needs_approval_and_cash_works(tmp_path):
    P = make(tmp_path, two_person=True, sweeps_only=False)
    pid = P.register("Cash Player", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 90_000, "tok_visa", "AA", "d")
    P.bo_debit("ann", pid, 20_000, "correction", "a")
    assert P.wallet.player_balance(pid) == 70_000
    P.admin_credit(pid, 500_000, "test credit")
    a = P.bo_debit("ann", pid, 500_000, "correction", "b")["pending_approval"]
    assert P.wallet.player_balance(pid) == 570_000
    P.bo_decide("bob", a, True, "")
    assert P.wallet.player_balance(pid) == 70_000
    sound(P)


def test_request_from_an_earlier_version_is_not_paid_without_an_account(strict):
    P = strict
    pid = person(P); win(P, pid, 5000)
    P.payouts.add(pid, "tok_bank_abcd")
    r = P.sweeps.redeem(pid, 5000, "US", "r")["redemption_id"]
    P.conn.execute("UPDATE sweeps_redemptions SET dest_kind=NULL, dest_ref=NULL, dest_label=NULL")       # as written before destinations existed
    P.conn.execute("UPDATE payout_methods SET status='replaced'")
    assert code_of(P.sweeps.review_redemption, "fin", r, True) == "payout_method_required"
    P.payouts.add(pid, "tok_bank_efgh"); P.clock.advance(hours=25)
    assert P.sweeps.review_redemption("fin", r, True)["dest_label"].endswith("efgh")
