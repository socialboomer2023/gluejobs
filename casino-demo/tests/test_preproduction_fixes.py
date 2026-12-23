"""Regression tests for the "Before production" items of the round 3 audit (FM3-*): payouts, compliance, identity, free entry,
game rules and tamper checks. Refunds, disputes and payout accounts are in test_preproduction_payments.py, reports in
test_preproduction_reports.py."""
import json
import re
import sqlite3
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.platform import Config, Platform
from tests.conftest import staff_headers

ROOT = Path(__file__).resolve().parent.parent
PLACE = "PO Box 1, Austin TX 78701"


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    for k in ("CASINO_LEDGER_KEY", "CASINO_ADOPT_LEGACY", "CASINO_ANCHOR_FILE"):
        monkeypatch.delenv(k, raising=False)


def cfg(**kw):
    return Config(**{"two_person": False, "sweeps_only": True, "signups_per_hour": 10**6, **kw})


@pytest.fixture
def P(tmp_path):
    return Platform(tmp_path, server_seed="unit-test-seed", config=cfg())


def person(P, name="Alice Smith", dob="1990-01-01", state="TX"):
    return P.register(name, dob, "US", "US-SWEEPS", state)


def give(P, pid, sc, played=True):
    """Redeemable, played-through SC without a purchase."""
    P.coins.issue(pid, "SC", sc, key=f"t:{pid}:{sc}:{P.clock.now().isoformat()}", txn_type="promo")
    if played:
        P.conn.execute("UPDATE coin_state SET sc_wagered = sc_required WHERE player_id=?", (pid,))


def code_of(fn, *a, **k):
    with pytest.raises(ComplianceError) as e:
        fn(*a, **k)
    return e.value.code


def signup(c, name="alice1", person_name="Alice Smith", dob="1990-01-01", **kw):
    return c.post("/api/signup", json={"username": name, "password": "correct-horse-1", "name": person_name, "dob": dob, "state": "TX", **kw})


def auth(r):
    assert r.status_code == 201, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}, r.json()["player"]["player_id"]


# ------------------------------------------------------------------ FM3-016 / 019 / 021 / 044: payout states
def boom(*a, **k):
    raise ConnectionError("timeout")


def test_grace_period_counts_from_the_payout_call(P, monkeypatch):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    rid = P.sweeps.redeem(pid, 6000, "US", "k")["redemption_id"]
    P.clock.advance(hours=5)                      # waited for staff review
    real = P.psp.payout
    monkeypatch.setattr(P.psp, "payout", boom)
    assert code_of(P.sweeps.review_redemption, "fin", rid, True) == "payout_unconfirmed"
    monkeypatch.setattr(P.psp, "payout", real)
    assert code_of(P.sweeps.resolve_stuck, rid, "adm") == "too_recent"
    P.clock.advance(minutes=16)
    assert P.sweeps.resolve_stuck(rid, "adm")["status"] == "failed"
    assert P.coins.balances(pid)["sc_redeemable"] == 6000


def test_cash_grace_period_counts_from_the_payout_call(tmp_path, monkeypatch):
    P = Platform(tmp_path, config=cfg(sweeps_only=False))
    pid = P.register("Cash Player", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "d")
    w = P.payments.request_withdrawal(pid, 10_000, "AA", "w")
    P.clock.advance(hours=5)
    monkeypatch.setattr(P.psp, "payout", boom)
    assert code_of(P.payments.review_withdrawal, w["payment_id"], True, True) == "payout_unconfirmed"
    assert code_of(P.payments.resolve_stuck, w["payment_id"]) == "too_recent"


@pytest.mark.parametrize("answer", [None, False, "unknown"])
def test_no_refund_unless_the_provider_confirms_the_cancellation(P, monkeypatch, answer):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    rid = P.sweeps.redeem(pid, 6000, "US", "k")["redemption_id"]
    monkeypatch.setattr(P.psp, "payout", boom)
    code_of(P.sweeps.review_redemption, "fin", rid, True)
    P.clock.advance(minutes=20)
    monkeypatch.setattr(P.psp, "cancel", lambda *a: answer)
    assert code_of(P.sweeps.resolve_stuck, rid, "adm") == "psp_cancel_unconfirmed"
    assert P.sweeps.get_redemption(rid)["status"] == "paying" and P.coins.balances(pid)["sc_redeemable"] == 0


def test_payout_that_lands_while_cancelling_is_booked_as_paid(P, monkeypatch):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    rid = P.sweeps.redeem(pid, 6000, "US", "k")["redemption_id"]
    real = P.psp.payout
    monkeypatch.setattr(P.psp, "payout", boom)
    code_of(P.sweeps.review_redemption, "fin", rid, True)
    P.clock.advance(minutes=20)
    monkeypatch.setattr(P.psp, "cancel", lambda ref, d: real(6000, "USD", ref) and False)
    assert P.sweeps.resolve_stuck(rid, "adm")["status"] == "paid"
    assert P.wallet.trial_balance() == 0 and P.coins.balances(pid)["sc_redeemable"] == 0


def test_redemption_left_approved_by_a_crash_is_listed_and_returns_to_review(P, monkeypatch):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    rid = P.sweeps.redeem(pid, 6000, "US", "k")["redemption_id"]
    monkeypatch.setattr(P.sweeps, "_pay", lambda *a: None)            # the process dies between approval and payment
    P.sweeps.review_redemption("fin", rid, True)
    monkeypatch.undo()
    P.clock.advance(minutes=20)
    assert [r["redemption_id"] for r in P.sweeps.stuck_redemptions()] == [rid]
    assert P.sweeps.resolve_stuck(rid, "adm")["status"] == "pending_review"
    assert P.sweeps.review_redemption("fin2", rid, True)["status"] == "paid"
    assert P.sweeps.get_redemption(rid)["decided_by"] == "fin2"


def test_withdrawal_left_approved_by_a_crash_returns_to_review(tmp_path, monkeypatch):
    P = Platform(tmp_path, config=cfg(sweeps_only=False))
    pid = P.register("Cash Player", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "d")
    w = P.payments.request_withdrawal(pid, 10_000, "AA", "w")["payment_id"]
    monkeypatch.setattr(P.payments, "_payout", lambda *a: None)
    P.payments.review_withdrawal(w, True, True)
    monkeypatch.undo()
    P.clock.advance(minutes=20)
    assert [r["payment_id"] for r in P.payments.stuck()] == [w]
    assert P.payments.resolve_stuck(w)["status"] == "held"


def test_fee_is_fixed_when_the_player_asks(P):
    pid = person(P)["player_id"]
    give(P, pid, 1000)
    rid = P.sweeps.redeem(pid, 1000, "US", "k")["redemption_id"]
    P.sweeps.set_setting("redemption", {**P.sweeps.settings()["redemption"], "fee_pct": 10})
    P.sweeps.review_redemption("fin", rid, True)
    assert P.psp.lookup(rid, "withdrawal")[0]["amount"] == 1000


def test_unconfirmed_purchase_is_not_reported_as_done(P, monkeypatch):
    with TestClient(create_app(P)) as c:
        h, _ = auth(signup(c))
        monkeypatch.setattr(P.psp, "charge", boom)
        body = {"package_id": "p999", "idempotency_key": "same"}
        assert c.post("/api/store/purchase", json=body, headers=h).status_code == 502
        again = c.post("/api/store/purchase", json=body, headers=h)
        assert again.status_code == 202 and again.json()["status"] == "pending"
    html = (ROOT / "casino/web/index.html").read_text()
    assert "r.status !== 'completed'" in html


# ------------------------------------------------------------------ FM3-010 / 040 / 022 / 023 / 017: AML
def test_many_small_purchases_open_a_case_and_hold_the_payout(P):
    pid = person(P)["player_id"]
    for i in range(21):
        P.sweeps.purchase(pid, "p9999", "tok_visa", "US", f"b{i}")
        P.clock.advance(minutes=30)
    rules = {c["rule"] for c in P.players.open_cases(pid)}
    assert "cumulative_purchases" in rules and "purchase_velocity" in rules
    assert len(P.players.open_cases(pid)) == len(rules)                 # one open case per rule, not one per purchase
    P.conn.execute("UPDATE coin_state SET sc_wagered = sc_required WHERE player_id=?", (pid,))
    r = P.sweeps.redeem(pid, 10_000, "US", "r")
    assert r["status"] == "held"


def test_buy_and_cash_out_without_real_play_is_held(P):
    pid = person(P)["player_id"]
    for i in range(3):
        P.sweeps.purchase(pid, "p9999", "tok_visa", "US", f"b{i}")
    P.conn.execute("UPDATE coin_state SET sc_wagered = sc_required WHERE player_id=?", (pid,))
    r = P.sweeps.redeem(pid, 25_000, "US", "r")
    assert r["status"] == "held" and [c["rule"] for c in P.players.open_cases(pid)] == ["low_play_redemption"]


def test_ordinary_buyer_is_not_held(P):
    pid = person(P)["player_id"]
    P.sweeps.purchase(pid, "p1999", "tok_visa", "US", "b")
    P.conn.execute("UPDATE coin_state SET sc_wagered = 5 * sc_required WHERE player_id=?", (pid,))
    assert P.sweeps.redeem(pid, 1500, "US", "r")["status"] == "pending_review"


def test_declined_cards_open_a_case(P):
    pid = person(P)["player_id"]
    for i in range(5):
        code_of(P.sweeps.purchase, pid, "p199", "tok_decline", "US", f"b{i}")
    assert [c["rule"] for c in P.players.open_cases(pid)] == ["card_testing"]


def test_cleared_rule_does_not_fire_again_on_the_same_history(P):
    pid = person(P)["player_id"]
    for i in range(21):
        P.sweeps.purchase(pid, "p9999", "tok_visa", "US", f"b{i}")
    for c in P.players.open_cases(pid):
        P.players.resolve_case(c["case_id"], "adm", "cleared")
    P.clock.advance(minutes=1)
    P.sweeps.purchase(pid, "p199", "tok_visa", "US", "later")
    assert P.players.open_cases(pid) == []


def test_staff_can_open_a_case(P):
    with TestClient(create_app(P)) as c:
        h, pid = auth(signup(c))
        sup, view = staff_headers(P, "support", "sam"), staff_headers(P, "viewer", "vic")
        url = f"/api/backoffice/players/{pid}/aml-case"
        assert c.post(url, json={"note": "police request 9"}, headers=view).status_code == 403
        assert c.post(url, json={"note": ""}, headers=sup).status_code == 422
        r = c.post(url, json={"note": "police request 9"}, headers=sup)
        assert r.status_code == 201 and P.players.open_cases(pid)[0]["rule"] == "staff_referral"
        give(P, pid, 6000)
        assert P.sweeps.redeem(pid, 6000, "US", "r")["status"] == "held"
        assert P.staff.audit_rows(5)[0]["action"] == "aml_case_opened"
        assert "aml-case" in (ROOT / "casino/web/backoffice.html").read_text()


def test_reported_case_keeps_blocking_until_another_admin_releases_it(tmp_path):
    P = Platform(tmp_path, config=cfg(two_person=True))
    pid = person(P)["player_id"]
    cid = P.players.open_case(pid, "staff_referral", "x")
    P.bo_resolve_aml_case("ann", cid, "reported", "filed the report")
    assert [c["case_id"] for c in P.players.open_cases(pid)] == [cid]
    assert code_of(P.bo_resolve_aml_case, "ann", cid, "released", "all done") == "same_person"
    assert code_of(P.bo_resolve_aml_case, "ann", cid, "cleared", "all done") == "not_open"
    P.bo_resolve_aml_case("bob", cid, "released", "authority agreed")
    assert P.players.open_cases(pid) == []


def test_case_can_be_escalated_and_still_blocks(P):
    pid = person(P)["player_id"]
    cid = P.players.open_case(pid, "staff_referral", "x")
    P.bo_resolve_aml_case("ann", cid, "escalated", "needs the officer")
    assert P.players.open_cases(pid)
    P.bo_resolve_aml_case("bob", cid, "cleared", "checked")
    assert not P.players.open_cases(pid)


def test_rejecting_one_withdrawal_keeps_the_others_case(tmp_path):
    P = Platform(tmp_path, config=cfg(sweeps_only=False))
    pid = P.register("Cash Player", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "d")
    a = P.payments.request_withdrawal(pid, 4000, "AA", "a")["payment_id"]
    b = P.payments.request_withdrawal(pid, 4000, "AA", "b")["payment_id"]
    P.payments.review_withdrawal(a, False, staff="fin")
    assert code_of(P.payments.review_withdrawal, b, True, False, "fin") == "aml_case_open"


def test_low_wagering_is_checked_again_when_staff_decide(tmp_path):
    P = Platform(tmp_path, config=cfg(sweeps_only=False))
    pid = P.register("Cash Player", "1980-01-01", "AA", "JUR-A")["player_id"]
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "d")
    a = P.payments.request_withdrawal(pid, 4000, "AA", "a")["payment_id"]
    for c in P.players.open_cases(pid):
        P.players.resolve_case(c["case_id"], "adm", "cleared")
    assert code_of(P.payments.review_withdrawal, a, True, False, "fin") == "aml_case_open"


def test_large_payout_past_an_open_case_needs_two_admins(tmp_path):
    P = Platform(tmp_path, config=cfg(two_person=True))
    pid = person(P)["player_id"]
    give(P, pid, 150_000)
    P.players.open_case(pid, "staff_referral", "x")
    rid = P.sweeps.redeem(pid, 150_000, "US", "r")["redemption_id"]
    r = P.bo_review_redemption("ann", rid, True, aml_override=True)
    assert r["pending_approval"] and P.sweeps.get_redemption(rid)["status"] == "held"
    assert P.bo_decide("bob", r["pending_approval"], True, "")["result"]["status"] == "paid"


SECRETS = ("police", "sanctions", "aml", "hold_reason", "kyc_reason", "suspended_reason", "decided_by", "psp_reference")


def test_player_never_sees_compliance_notes(P):
    with TestClient(create_app(P)) as c:
        h, pid = auth(signup(c))
        give(P, pid, 6000)
        P.players.open_case(pid, "staff_referral", "police request 123")
        red = c.post("/api/redeem", json={"amount": 6000, "idempotency_key": "r"}, headers=h)
        assert red.json()["status"] == "pending_review"                # not 'held': that would tip the player off
        buy = c.post("/api/store/purchase", json={"package_id": "p199", "idempotency_key": "b"}, headers=h)
        P.players.set_suspended(pid, "police request 123")
        P.conn.execute("UPDATE players SET kyc_reason='sanctions_match' WHERE player_id=?", (pid,))
        texts = [red.text, buy.text]
        for method, path, body in (("get", "/api/me", None), ("get", "/api/redemptions", None), ("get", "/api/amoe", None),
                                   ("post", "/api/deposit-limit", {"daily_deposit_limit": 1000}), ("post", "/api/self-exclusion", {"days": 1})):
            r = getattr(c, method)(path, headers=h, **({"json": body} if body else {}))
            assert r.status_code == 200, (path, r.text)
            texts.append(r.text)
        assert c.get("/api/me", headers=h).json()["suspended"] is True
        for t in texts:
            assert not [s for s in SECRETS if s in t.lower()], t


def test_rejected_signup_does_not_say_why(P):
    with TestClient(create_app(P)) as c:
        r = signup(c, person_name="Ivan Sanctioned")
        assert "sanction" not in r.text


# ------------------------------------------------------------------ FM3-004: prizes of excluded and blocked players
def test_excluded_player_can_still_redeem_but_not_play_or_buy(P):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    P.players.self_exclude(pid, 365)
    assert P.sweeps.redeem(pid, 6000, "US", "r")["status"] == "pending_review"
    assert code_of(P.sweeps.purchase, pid, "p199", "tok_visa", "US", "b") == "self_excluded"
    assert code_of(P.games.play_game, pid, "coin-flip", 100, {}, "US", coin="GC") == "self_excluded"


def test_player_of_a_newly_blocked_state_can_redeem_but_not_play(P):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    P.sweeps.set_setting("blocked_states", P.sweeps.settings()["blocked_states"] + ["TX"])
    assert P.sweeps.redeem(pid, 6000, "US", "r")["status"] == "pending_review"
    assert code_of(P.sweeps.purchase, pid, "p199", "tok_visa", "US", "b") == "region_blocked"


def test_suspended_player_cannot_redeem_and_the_rule_can_be_switched_off(P):
    pid = person(P)["player_id"]
    give(P, pid, 6000)
    P.players.set_suspended(pid, "fraud")
    assert code_of(P.sweeps.redeem, pid, 6000, "US", "r") == "account_suspended"
    P.players.set_suspended(pid, None)
    P.players.self_exclude(pid, 5)
    P.sweeps.set_setting("wind_down", {"excluded_can_redeem": False})
    assert code_of(P.sweeps.redeem, pid, 6000, "US", "r2") == "self_excluded"


# ------------------------------------------------------------------ FM3-005 / 046: one person, one account
@pytest.mark.parametrize("name", ["Alice Smith", "alice  SMITH", "Smith Alice", "Álice Smith", "Alice Marie Smith", "Alise Smith", "A. Alice Smith"])
def test_exclusion_follows_the_person(P, name):
    P.players.self_exclude(person(P)["player_id"], 365)
    n = P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0]
    assert code_of(person, P, name) == "account_not_available"
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == n
    P.clock.advance(days=366)
    person(P, name)


def test_suspended_person_cannot_start_again(P):
    P.players.set_suspended(person(P)["player_id"], "chargeback fraud")
    assert code_of(person, P) == "account_not_available"


def test_a_different_person_is_not_refused(P):
    P.players.self_exclude(person(P)["player_id"], 365)
    person(P, "Alice Smith", "1990-01-02")
    person(P, "Robert Jones", "1990-01-01")


def test_one_account_and_one_bonus_per_person(tmp_path):
    P = Platform(tmp_path, config=cfg(one_account_per_person=True))
    person(P)
    assert code_of(person, P, "Smith, Alice") == "account_not_available"


def test_excluding_one_account_excludes_the_persons_other_accounts(P):
    a, b = person(P)["player_id"], person(P)["player_id"]
    P.players.self_exclude(a, 30)
    assert P.players.get(b)["self_excluded_until"]


def test_page_no_longer_suggests_a_new_account():
    assert "new account to keep playing" not in (ROOT / "casino/web/index.html").read_text()


# ------------------------------------------------------------------ FM3-057: operator maximum
def test_player_cannot_raise_the_limit_above_the_operator_maximum(P):
    pid = person(P)["player_id"]
    top = P.jurisdictions["US-SWEEPS"]["max_daily_deposit_limit"]
    assert code_of(P.players.set_deposit_limit, pid, top + 1) == "limit_too_high"
    P.conn.execute("UPDATE players SET daily_deposit_limit=? WHERE player_id=?", (10**9, pid))      # set before this rule existed
    assert P.players.get(pid)["daily_deposit_limit"] == top


# ------------------------------------------------------------------ FM3-018 / 033 / 041 / 032: free entry
def test_store_stays_closed_until_a_real_free_entry_address_is_set(tmp_path):
    P = Platform(tmp_path, config=cfg(env="prod", allow_mock_kyc=True))
    pid = person(P)["player_id"]
    assert code_of(P.sweeps.purchase, pid, "p999", "tok_visa", "US", "b") == "store_closed"
    P.sweeps.set_setting("amoe", {**P.sweeps.settings()["amoe"], "address": PLACE})
    assert P.sweeps.purchase(pid, "p999", "tok_visa", "US", "b")["status"] == "completed"


@pytest.mark.parametrize("bad", [{"per_day": 0}, {"sc": 0}, {"code_valid_days": 0}, {"address": "  "}])
def test_free_entry_cannot_be_switched_off(P, bad):
    assert code_of(P.sweeps.set_setting, "amoe", {**P.sweeps.settings()["amoe"], **bad}) == "invalid_params"


def test_card_that_arrived_in_time_is_accepted_when_the_queue_is_slow(P):
    pid = person(P)["player_id"]
    r = P.sweeps.amoe_request(pid)
    day10 = (P.clock.now() + timedelta(days=10)).date().isoformat()
    P.clock.advance(days=20)
    late = P.clock.now().date().isoformat()
    assert code_of(P.sweeps.amoe_review, "fin", r["request_id"], True) == "code_expired"
    assert code_of(P.sweeps.amoe_review, "fin", r["request_id"], True, "", late) == "code_expired"
    assert code_of(P.sweeps.amoe_review, "fin", r["request_id"], True, "", "2099-01-01") == "invalid_params"
    assert code_of(P.sweeps.amoe_review, "fin", r["request_id"], True, "", "2001-01-01") == "invalid_params"
    v = P.sweeps.amoe_review("fin", r["request_id"], True, "", day10)
    assert v["status"] == "approved" and v["received_on"] == day10


def test_any_code_can_be_found_and_dead_ones_close(P):
    pid = person(P)["player_id"]
    for i in range(230):
        P.conn.execute("INSERT INTO sweeps_amoe (request_id, player_id, code, status, sc, created_at) VALUES (?,?,?,?,?,?)",
                       (f"r{i}", pid, f"AMOE-{i:08d}", "issued", 500, P.clock.now().isoformat()))
    assert [r["code"] for r in P.sweeps.amoe_queue(q="amoe-00000229")] == ["AMOE-00000229"]
    assert len(P.sweeps.amoe_queue(offset=200)) == 30
    P.clock.advance(days=200)
    assert P.sweeps.amoe_queue() == []
    assert P.conn.execute("SELECT DISTINCT status FROM sweeps_amoe").fetchall()[0][0] == "expired"


def test_location_is_checked_on_every_player_action(tmp_path):
    P = Platform(tmp_path, config=cfg(geo_header="CF-IPCountry", geo_region_header="CF-Region-Code"))
    with TestClient(create_app(P)) as c:
        kp, us, ca = {"CF-IPCountry": "KP"}, {"CF-IPCountry": "US", "CF-Region-Code": "TX"}, {"CF-IPCountry": "US", "CF-Region-Code": "CA"}
        body = {"username": "alice1", "password": "correct-horse-1", "name": "Alice", "dob": "1990-01-01", "state": "TX"}
        for bad in (kp, ca, {"CF-IPCountry": "US"}, {}):
            assert c.post("/api/signup", json=body, headers=bad).status_code == 403, bad
        assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 0
        h, _ = auth(c.post("/api/signup", json=body, headers=us))
        for path, b in (("/api/rewards/claim", {"kind": "wheel"}), ("/api/amoe", None), ("/api/play", {"game_id": "coin-flip", "stake": 100}),
                        ("/api/store/purchase", {"package_id": "p199", "idempotency_key": "k"})):
            for bad in (kp, ca):
                assert c.post(path, json=b, headers={**h, **bad}).status_code == 403, path
            assert c.post(path, json=b, headers={**h, **us}).status_code in (200, 201), path


# ------------------------------------------------------------------ FM3-025 / 036: abandoned rounds, win cap
def open_mines(P, pid, picks):
    r = P.games.play_game(pid, "gem-mines", 1000, {"mines": 3}, "US", coin="SC")
    mines = json.loads(P.conn.execute("SELECT state FROM open_rounds WHERE round_id=?", (r["round_id"],)).fetchone()[0])["mines"]
    for cell in [x for x in range(25) if x not in mines][:picks]:
        last = P.games.act(pid, r["round_id"], "reveal", {"cell": cell}, "US")
    return r["round_id"], (last["outcome"]["multiplier"] if picks else None)


def finished(P, rid):
    r = P.conn.execute("SELECT * FROM game_rounds WHERE round_id=?", (rid,)).fetchone()
    return r["payout"], json.loads(r["outcome"])


def test_abandoned_winning_round_is_paid_at_its_current_value(P):
    pid = person(P)["player_id"]
    give(P, pid, 5000)
    rid, mult = open_mines(P, pid, 4)
    P.clock.advance(hours=25)
    P.players.set_suspended(pid, "check")                       # the player could not act: still paid
    assert P.games.expire_open_rounds() == 1
    payout, out = finished(P, rid)
    assert payout == int(round(1000 * mult)) and mult > 1.4 and out["expired"] is True


def test_abandoned_round_without_a_move_returns_the_stake_and_the_play(P):
    pid = person(P)["player_id"]
    give(P, pid, 5000)
    before = P.coins.state(pid)["sc_wagered"]
    rid, _ = open_mines(P, pid, 0)
    P.clock.advance(hours=25)
    P.games.expire_open_rounds()
    assert finished(P, rid)[0] == 1000 and P.coins.state(pid)["sc_wagered"] == before      # no free play-through


@pytest.mark.parametrize("game", ["blackjack", "video-poker", "multihand-blackjack", "pairs-blackjack", "mob-hilo", "pharaoh-mines"])
def test_every_multi_step_game_can_be_finished_by_the_system(P, game):
    pid = person(P)["player_id"]
    P.coins.issue(pid, "GC", 10**8, key="gc", txn_type="promo")
    for i in range(25):
        r = P.games.play_game(pid, game, 1000, {}, "US", client_seed=f"s{i}", coin="GC")
        if r["status"] == "open":
            want = None
            if game == "video-poker":
                from casino.table_games import VP_PAY, poker_rank
                want = 1000 * VP_PAY.get(poker_rank(r["outcome"]["hand"]), 0)
            P.clock.advance(hours=25)
            P.games.expire_open_rounds()
            payout, _ = finished(P, r["round_id"])
            assert payout >= 0 and (want is None or payout == want)
    assert not P.conn.execute("SELECT 1 FROM open_rounds").fetchone() and P.wallet.trial_balance() == 0


def test_cap_and_expiry_rule_are_published(P):
    with TestClient(create_app(P)) as c:
        r = c.get("/api/config").json()
    assert r["rules"]["max_win"]["US-SWEEPS"] == 200 * P.jurisdictions["US-SWEEPS"]["max_stake"]
    assert r["rules"]["open_round_hours"] == 24
    html = (ROOT / "casino/web/index.html").read_text()
    assert "CFG.rules.max_win" in html and "CFG.rules.open_round_hours" in html


def test_capped_jackpot_leaves_the_unpaid_part_in_the_pool(P, monkeypatch):
    from casino import games as g
    pid = person(P)["player_id"]
    P.coins.issue(pid, "GC", 10**8, key="gc", txn_type="promo")
    P.conn.execute("INSERT INTO jackpots (game_id, pool) VALUES ('sands-of-the-sphinx@GC', 50000000)")
    gid = "sands-of-the-sphinx"

    def fake(stake, params, seeds, ctx, *a):
        ctx.jackpot_reset(gid, 100, 40_000_000)
        return 40_000_000, {"win": True, "total": 40_000_000}
    monkeypatch.setitem(g.GAMES, gid, (g.GAMES[gid][0], fake))
    r = P.games.play_game(pid, gid, 1000, {}, "US", coin="GC")
    cap = 200 * P.jurisdictions["US-SWEEPS"]["max_stake"]
    row = P.conn.execute("SELECT * FROM jackpots WHERE game_id=?", (gid + "@GC",)).fetchone()
    assert r["payout"] == cap and row["last_won"] == cap and row["pool"] == 50_000_000 - cap


# ------------------------------------------------------------------ FM3-039 / 048 / 052 / 034: tamper checks
def raw(P):
    c = sqlite3.connect(P.data_dir / "casino.db", isolation_level=None)
    for t in ("postings_no_update", "postings_no_delete", "transactions_no_update", "transactions_no_delete", "audit_no_delete",
              "audit_no_update", "approvals_no_delete", "approvals_decide_once"):
        c.execute(f"DROP TRIGGER IF EXISTS {t}")
    return c


@pytest.mark.parametrize("field,value", [("created_at", "2020-01-01T00:00:00+00:00"), ("jurisdiction", "JUR-B")])
def test_dates_and_jurisdiction_of_a_transaction_are_signed(P, field, value):
    person(P)
    assert P.wallet.verify_chain() == []
    raw(P).execute(f"UPDATE transactions SET {field}=?", (value,))
    assert P.wallet.verify_chain() != []


def test_replace_cannot_go_around_the_append_only_rule(P):
    person(P)
    row = P.conn.execute("SELECT * FROM transactions LIMIT 1").fetchone()
    with pytest.raises(sqlite3.DatabaseError):
        P.conn.execute("INSERT OR REPLACE INTO transactions VALUES (?,?,?,?,?,?,?,?)", tuple(row))


def test_ledger_signed_by_the_earlier_version_still_verifies(P):
    from casino.wallet import chain_digest
    assert chain_digest(b"k", 1, "p", "t", "a", 1, 1, ("b", "SC", None, "x", "i")) == \
        "%s" % __import__("hmac").new(b"k", b"v1|p|t|a|1|1|b|SC|None|x|i", "sha256").hexdigest()


def test_changed_approval_is_noticed_and_not_executed(tmp_path):
    P = Platform(tmp_path, config=cfg(two_person=True))
    pid = person(P)["player_id"]
    a = P.bo_credit("ann", pid, 200_000, "goodwill", "k", "SC")["pending_approval"]
    assert P.staff.verify_audit()
    raw(P).execute("UPDATE approvals SET payload=replace(payload,'200000','900000')")
    assert not P.staff.verify_audit()
    assert code_of(P.bo_decide, "bob", a, True, "") == "approval_changed"
    assert P.coins.balances(pid)["sc_redeemable"] == 0


def test_deleted_newest_rows_stay_visible_after_the_next_write(P):
    pid = person(P)["player_id"]
    give(P, pid, 5000)
    c = raw(P)
    t = c.execute("SELECT txn_id FROM transactions WHERE txn_type='promo'").fetchone()[0]
    legs = c.execute("SELECT account_id, amount FROM postings WHERE txn_id=?", (t,)).fetchall()
    c.execute("DELETE FROM postings WHERE txn_id=?", (t,))
    c.execute("DELETE FROM transactions WHERE txn_id=?", (t,))
    for a, amt in legs:
        c.execute("UPDATE account_balances SET balance=balance-? WHERE account_id=?", (amt, a))
    P.coins.issue(pid, "SC", 100, key="ordinary", txn_type="promo")
    P.coins.issue(pid, "SC", 100, key="ordinary2", txn_type="promo")
    assert f"player:{pid}:sc" in P.wallet.verify_chain()


def test_older_copy_of_the_database_is_refused(tmp_path):
    import shutil
    data, old = tmp_path / "d", tmp_path / "old.db"
    P = Platform(data, config=cfg())
    pid = person(P)["player_id"]
    P.start_session()
    P.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    shutil.copy(data / "casino.db", old)
    give(P, pid, 5000)
    P.anchor()
    P.conn.close()
    for f in ("casino.db", "casino.db-wal", "casino.db-shm"):
        (data / f).unlink(missing_ok=True)
    shutil.copy(old, data / "casino.db")
    with pytest.raises(SystemExit, match="older"):
        Platform(data, config=cfg())


def test_ordinary_restart_and_official_restore_pass_the_copy_check(tmp_path):
    data = tmp_path / "d"
    P = Platform(data, config=cfg())
    pid = person(P)["player_id"]
    P.start_session(); P.anchor(); P.conn.close()
    P = Platform(data, config=cfg())
    P.anchor()
    tool = lambda *a: subprocess.run([sys.executable, str(ROOT / "tools/backup_db.py"), "--data-dir", str(data), *a], capture_output=True, text=True)
    assert tool("--out", str(tmp_path / "b")).returncode == 0
    give(P, pid, 5000)
    P.anchor(); P.conn.close()
    r = tool("--restore", str(next((tmp_path / "b").glob("*.db"))))
    assert r.returncode == 0, r.stderr + r.stdout
    P = Platform(data, config=cfg())
    P.start_session(); P.anchor(); P.conn.close()
    Platform(data, config=cfg())
    kinds = [json.loads(x)["kind"] for x in (data / "anchors.jsonl").read_text().splitlines()]
    assert "restored" in kinds


def test_forged_anchor_is_refused(tmp_path):
    P = Platform(tmp_path, config=cfg())
    person(P); P.start_session(); P.anchor(); P.conn.close()
    f = tmp_path / "anchors.jsonl"
    f.write_text(re.sub(r'"rows": \d+', '"rows": 1', f.read_text()))
    with pytest.raises(SystemExit, match="anchor"):
        Platform(tmp_path, config=cfg())


def test_staff_tool_and_server_writing_together_keep_the_audit_chain(tmp_path):
    a = Platform(tmp_path, config=cfg())
    code = ("import sys;from pathlib import Path;from casino.platform import Platform,Config;P=Platform(Path(sys.argv[1]),config=Config());"
            "[P.staff.audit('tool','x',{'i':i}) for i in range(150)]")
    ps = [subprocess.Popen([sys.executable, "-c", code, str(tmp_path)], cwd=ROOT) for _ in range(2)]
    for i in range(150):
        a.staff.audit("server", "y", {"i": i})
    assert [p.wait() for p in ps] == [0, 0]
    assert a.staff.verify_audit() and a.conn.execute("SELECT COUNT(*) FROM audit_log WHERE staff IN ('tool','server')").fetchone()[0] == 450


# ------------------------------------------------------------------ FM3-037: player protection, terms, privacy
def test_loss_limit_stops_play_for_the_day(P, monkeypatch):
    import casino.games as g
    monkeypatch.setitem(g.GAMES, "coin-flip", ("Coin flip", lambda *a: (0, {"result": "tails"})))       # always lost: luck must not decide this test
    with TestClient(create_app(P)) as c:
        h, pid = auth(signup(c))
        give(P, pid, 100_000)
        assert c.post("/api/loss-limit", json={"daily_loss_limit": 2000}, headers=h).status_code == 200
        codes = [c.post("/api/play", json={"game_id": "coin-flip", "stake": 500, "coin": "SC", "client_seed": f"s{i}"}, headers=h) for i in range(6)]
        assert [r.status_code for r in codes] == [201] * 4 + [403] * 2 and codes[4].json()["error"] == "loss_limit"
        lost = P.conn.execute("SELECT SUM(stake-payout) FROM game_rounds WHERE player_id=? AND coin='SC'", (pid,)).fetchone()[0]
        assert lost == 2000
        assert c.post("/api/play", json={"game_id": "coin-flip", "stake": 500, "coin": "GC"}, headers=h).status_code == 201      # no value, no limit
        assert c.post("/api/loss-limit", json={"daily_loss_limit": 90_000}, headers=h).json()["daily_loss_limit"] == 2000     # raising waits
        P.clock.advance(days=1, minutes=1)
        assert P.players.get(pid)["daily_loss_limit"] == 90_000


def test_terms_acceptance_is_recorded_and_required_when_switched_on(tmp_path):
    P = Platform(tmp_path, config=cfg(require_terms=True, terms_version="2026-12"))
    with TestClient(create_app(P)) as c:
        assert signup(c).json()["error"] == "terms_required"
        assert signup(c, accepted_terms="2020-01").json()["error"] == "terms_required"
        _, pid = auth(signup(c, accepted_terms="2026-12", email="a@example.com"))
        row = P.conn.execute("SELECT * FROM terms_acceptance WHERE player_id=?", (pid,)).fetchone()
        assert row["version"] == "2026-12" and row["accepted_at"]
        assert signup(c, "bob22", "Bob Two", accepted_terms="2026-12", email="not-an-address").status_code == 422
        assert c.get("/api/config").json()["terms_version"] == "2026-12"


def test_player_can_download_their_data_and_ask_for_deletion(P):
    with TestClient(create_app(P)) as c:
        h, pid = auth(signup(c, email="a@example.com"))
        P.players.open_case(pid, "staff_referral", "police request 123")
        d = c.get("/api/my-data", headers=h)
        assert d.status_code == 200 and d.json()["profile"]["name"] == "Alice Smith" and d.json()["ledger"]
        assert not [s for s in SECRETS if s in d.text.lower()]
        assert c.post("/api/close-account", json={"erase": True, "password": "wrong-password-1"}, headers=h).status_code == 401
        assert c.post("/api/close-account", json={"erase": True, "password": "correct-horse-1"}, headers=h).status_code == 200
        assert c.get("/api/me", headers=h).status_code == 401
        adm = staff_headers(P, "admin", "ann")
        q = c.get("/api/backoffice/privacy-requests", headers=adm).json()
        assert q[0]["player_id"] == pid and q[0]["kind"] == "erase"


def test_prize_totals_per_person_for_tax_reporting(P):
    pid = person(P)["player_id"]
    give(P, pid, 250_000)
    rid = P.sweeps.redeem(pid, 250_000, "US", "r")["redemption_id"]
    P.sweeps.review_redemption("fin", rid, True)
    with TestClient(create_app(P)) as c:
        fin = staff_headers(P, "finance", "fin")
        r = c.get("/api/backoffice/tax-report?year=2026", headers=fin).json()
        assert r["rows"][0]["prizes_usd"] == 250_000 and r["rows"][0]["over_threshold"] is True
        assert c.get("/api/backoffice/tax-report?year=2025", headers=fin).json()["rows"] == []


def test_reality_check_is_offered(P):
    with TestClient(create_app(P)) as c:
        assert c.get("/api/config").json()["rules"]["reality_check_minutes"] == 60
    assert "realityCheck" in (ROOT / "casino/web/index.html").read_text()


# ------------------------------------------------------------------ production switches
def test_production_defaults_are_strict(monkeypatch):
    for k in list(__import__("os").environ):
        if k.startswith("CASINO_"):
            monkeypatch.delenv(k)
    c = Config.from_env()
    assert c.one_account_per_person and c.require_payout_method and c.return_to_source and c.require_terms and c.purchase_hold_days == 14
    monkeypatch.setenv("CASINO_ENV", "dev")
    d = Config.from_env()
    assert not d.one_account_per_person and d.purchase_hold_days == 0


def test_production_refuses_weakened_payout_controls():
    ok = dict(env="prod", allow_mock_psp=False, allow_mock_kyc=True, allow_no_geo=True, one_account_per_person=True, require_payout_method=True,
              return_to_source=True, purchase_hold_days=14, require_terms=True, webhook_secret="x" * 32)
    base = Config(**ok).startup_problems(1)
    for weak in ({"require_payout_method": False}, {"purchase_hold_days": 0}, {"webhook_secret": None}):
        assert len(Config(**{**ok, **weak}).startup_problems(1)) == len(base) + 1, weak
        trial = {**ok, "allow_mock_psp": True}
        assert Config(**{**trial, **weak}).startup_problems(1) == []              # a no-money trial may
