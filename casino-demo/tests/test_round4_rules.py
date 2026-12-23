"""Round 4 audit: play-through, money-laundering rules, two-person payouts, tamper detection, win limit, staff, privacy, start-up rules."""
import json
import os
import sqlite3
import stat
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.platform import Config, Platform
from tests.conftest import staff_headers
from tests.test_round4_restore import buy, code_of, make, person, sound, win


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv("CASINO_LEDGER_KEY", raising=False)


@pytest.fixture
def P(tmp_path):
    return make(tmp_path / "d")


@pytest.fixture
def P2(tmp_path):
    return make(tmp_path / "d2", two_person=True)


def play(P, pid, stake, n=1, coin="SC"):
    for _ in range(n):
        P.games.play_game(pid, "coin-flip", stake, {"pick": "heads"}, "US" if coin != "cash" else "AA", coin=coin)


def left(P, pid):
    return P.sweeps.overview(pid)["playthrough"]["remaining"]


def redeem(P, pid, amount, key="r"):
    return P.sweeps.redeem(pid, amount, "US", key)["redemption_id"]


def approve(P, staff, rid, **k):
    return P.bo_review_redemption(staff, rid, True, **k)


# ---------------------------------------------------------------- play-through (EV4-002, EV4-016)
def test_play_before_a_purchase_does_not_count_for_it(P):
    pid = person(P); win(P, pid, 200_000)
    play(P, pid, 1000, 10)
    assert left(P, pid) == 0
    sc = P.sweeps.get_purchase(buy(P, pid)["purchase_id"])["sc"]
    assert left(P, pid) == sc
    play(P, pid, 500)
    assert left(P, pid) == sc - 500
    assert code_of(P.sweeps.redeem, pid, 5000, "US", "r") == "playthrough_not_met"
    play(P, pid, sc - 500)
    assert left(P, pid) == 0


def test_refund_frees_only_the_play_of_that_purchase(P):
    pid = person(P); win(P, pid, 200_000)
    a, b = buy(P, pid, key="a"), buy(P, pid, key="b")
    sc = P.sweeps.get_purchase(a["purchase_id"])["sc"]
    assert left(P, pid) == 2 * sc
    P.disputes.refund("fin", a["purchase_id"], None, "asked", False, "k")
    assert left(P, pid) == sc
    play(P, pid, sc)
    assert left(P, pid) == 0
    sound(P)


def test_take_back_uses_the_factor_the_coins_were_given_with(P):
    pid = person(P); win(P, pid, 200_000)
    b = buy(P, pid); sc = P.sweeps.get_purchase(b["purchase_id"])["sc"]
    P.sweeps.set_setting("playthrough_x", 3)
    P.coins.take(pid, "SC", sc // 2, key="t", txn_type="staff_debit")
    assert left(P, pid) == sc - sc // 2


def test_cash_deposit_needs_its_own_play(P):
    pid = person(P, cash=True)
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "a"); win_cash(P, pid, 100_000)
    play(P, pid, 5000, 5, "cash")
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "b")
    w = P.payments.request_withdrawal(pid, 5000, "AA", "w")
    assert w["status"] == "held" and w["hold_reason"] == "low_wagering_before_withdrawal"


# ---------------------------------------------------------------- money-laundering rules (EV4-003, EV4-010, TS4-015, TS4-016)
def low_play(P, split):
    pid = person(P); win(P, pid, 60_000)
    play(P, pid, 1000, 40)                                                                   # earlier play is no excuse
    for i in range(4):
        buy(P, pid, "p9999", f"b{i}")
    sc = left(P, pid)
    play(P, pid, 1000, -(-sc // 1000))
    st = [P.sweeps.get_redemption(redeem(P, pid, a, f"r{i}"))["status"] for i, a in enumerate(split)]
    return pid, st


@pytest.mark.parametrize("split", [[38_000], [19_000, 19_000]])
def test_low_play_rule_counts_all_requests_together(P, split):
    pid, st = low_play(P, split)
    assert "low_play_redemption" in {c["rule"] for c in P.players.open_cases(pid)} and st[-1] == "held"


def test_nightly_finding_comes_back_when_something_new_happened(P):
    pid = person(P)
    alert = {"player_id": pid, "flag_structuring": True, "structuring_at": P.clock.now().isoformat()}
    assert P.import_batch_alerts([alert]) == 1 and P.import_batch_alerts([alert]) == 0
    P.clock.advance(days=1)
    P.players.resolve_case(P.players.open_cases(pid)[0]["case_id"], "adm", "cleared")
    assert P.import_batch_alerts([alert]) == 0
    P.clock.advance(days=1)
    assert P.import_batch_alerts([{**alert, "structuring_at": P.clock.now().isoformat()}]) == 1


def test_rule_case_and_purchase_are_one_transaction(P, monkeypatch):
    pid = person(P)
    def crash(*a, **k):
        raise RuntimeError("power cut")
    monkeypatch.setattr(P.sweeps.rules, "after_purchase", crash)
    with pytest.raises(RuntimeError):
        buy(P, pid)
    assert P.coins.balances(pid)["sc_redeemable"] == 0                                       # not credited without the check


def test_waiting_period_counts_purchases_after_the_request(tmp_path):
    P = make(tmp_path / "d", purchase_hold_days=14)
    pid = person(P); win(P, pid, 50_000)
    rid = redeem(P, pid, 20_000)
    buy(P, pid)
    assert code_of(approve, P, "fin", rid) == "purchase_hold"
    P.clock.advance(days=15)
    assert approve(P, "fin", rid)["status"] == "paid"


# ---------------------------------------------------------------- second person (EV4-004, TS4-029, EV4-008)

def test_who_clears_a_case_cannot_pay_a_large_prize_alone(P2):
    P = P2; pid = person(P); win(P, pid, 500_000)
    P.players.open_case(pid, "x_rule", "d")
    first = redeem(P, pid, 250_000)
    P.bo_resolve_aml_case("ann", P.players.open_cases(pid)[0]["case_id"], "cleared", "fine for me")
    assert "pending_approval" in approve(P, "ann", first)
    P.sweeps.review_redemption("ann", first, False)
    again = redeem(P, pid, 250_000, "r2")                                                    # rejecting and asking again changes nothing
    r = approve(P, "ann", again)
    assert "pending_approval" in r
    assert P.bo_decide("bob", r["pending_approval"], True, "checked")
    assert P.sweeps.get_redemption(again)["status"] == "paid"


def test_small_parts_past_a_case_add_up(P2):
    P = P2; pid = person(P); win(P, pid, 500_000)
    P.players.open_case(pid, "x_rule", "d")
    a, b = redeem(P, pid, 60_000, "a"), redeem(P, pid, 60_000, "b")
    assert approve(P, "ann", a, aml_override=True)["status"] == "paid"
    assert "pending_approval" in approve(P, "ann", b, aml_override=True)


def test_nothing_is_paid_past_a_reported_case(P2):
    P = P2; pid = person(P); win(P, pid, 500_000)
    P.players.open_case(pid, "x_rule", "d"); cid = P.players.open_cases(pid)[0]["case_id"]
    a, b = redeem(P, pid, 150_000, "a"), redeem(P, pid, 20_000, "b")
    waiting = approve(P, "ann", a, aml_override=True)["pending_approval"]
    P.bo_resolve_aml_case("ann", cid, "reported", "sent to the authority")
    assert code_of(approve, P, "ann", b, aml_override=True) == "case_reported"
    assert code_of(P.bo_decide, "bob", waiting, True, "ok") == "case_reported"          # an older approval is no way round
    P.bo_resolve_aml_case("bob", cid, "released", "authority agrees")
    assert approve(P, "ann", b)["status"] == "paid"


def test_take_backs_have_a_daily_limit(P2):
    P = P2; pid = person(P); win(P, pid, 500_000)
    assert "pending_approval" not in P.bo_debit("fin", pid, 60_000, "wrong credit", "a", "SC")
    assert "pending_approval" in P.bo_debit("fin", pid, 60_000, "wrong credit", "b", "SC")


def test_payout_decision_is_logged_before_the_money_moves(P, monkeypatch):
    pid = person(P); win(P, pid, 50_000)
    rid = redeem(P, pid, 20_000); real = P.staff.audit
    def broken(who, action, detail):
        raise sqlite3.OperationalError("disk full")
    monkeypatch.setattr(P.staff, "audit", broken)
    with pytest.raises(sqlite3.OperationalError):
        approve(P, "fin", rid)
    assert P.sweeps.get_redemption(rid)["status"] == "pending_review" and not P.conn.execute("SELECT 1 FROM psp_ledger").fetchone()
    monkeypatch.setattr(P.staff, "audit", real)
    approve(P, "fin", rid)
    assert [r[0] for r in P.conn.execute("SELECT action FROM audit_log ORDER BY id")][-2:] == ["redemption_payout_decided", "redemption_approved"]


# ---------------------------------------------------------------- payouts (TS4-005, EV4-011, FM4-020)
def test_returned_prize_goes_to_another_account(tmp_path):
    P = make(tmp_path / "d", return_to_source=True, require_payout_method=True)
    pid = person(P); win(P, pid, 200_000)
    buy(P, pid); play(P, pid, 5000, 3)
    P.payouts.add(pid, "tok_bank_abc")
    rid = redeem(P, pid, 4999)
    approve(P, "fin", rid)
    dest = lambda r: [x["dest_kind"] for x in P.conn.execute("SELECT dest_kind FROM sweeps_redemptions WHERE redemption_id=?", (r,))]
    assert dest(rid) == ["card"]
    from tests.test_round4_restore import event, send
    send(P, event("payout.returned", rid, 4999, id_="1", reference="rt"))
    assert P.sweeps.get_redemption(rid)["status"] == "returned"
    P.clock.advance(days=2)
    assert dest(redeem(P, pid, 4999, "again")) == ["bank"]


def test_cash_goes_back_to_the_card_first(tmp_path):
    P = make(tmp_path / "d", return_to_source=True)
    pid = person(P, cash=True)
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "a")
    win_cash(P, pid, 50_000)
    assert code_of(P.payments.request_withdrawal, pid, 30_000, "AA", "w1") == "return_to_card_first"
    assert P.payments.request_withdrawal(pid, 10_000, "AA", "w2")["dest_kind"] == "card"
    assert P.payments.request_withdrawal(pid, 20_000, "AA", "w3")["dest_kind"] is None


def win_cash(P, pid, n):
    P.wallet.post(idempotency_key="w", txn_type="win", currency="USD", player_id=pid, jurisdiction="JUR-A",
                  legs=[(f"player:{pid}:cash", n), ("house:game_revenue:USD", -n)])
    play(P, pid, 5000, 3, "cash")


def test_large_or_first_cash_withdrawal_waits_for_finance(tmp_path):
    P = make(tmp_path / "d", cash_review_from=100_000)
    pid = person(P, cash=True)
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "a"); win_cash(P, pid, 500_000)
    w = P.payments.request_withdrawal(pid, 1000, "AA", "w1")
    assert (w["status"], w["hold_reason"]) == ("held", "large_or_first_withdrawal")
    P.bo_review_withdrawal("fin", w["payment_id"], True)
    assert P.payments.request_withdrawal(pid, 1000, "AA", "w2")["status"] == "paid"
    assert P.payments.request_withdrawal(pid, 300_000, "AA", "w3")["status"] == "held"


def test_old_cash_accounts_can_only_withdraw(tmp_path):
    P = make(tmp_path / "d"); pid = person(P, cash=True)
    P.payments.deposit(pid, 10_000, "tok_visa", "AA", "a"); win_cash(P, pid, 10_000)
    P.conn.close()
    P = make(tmp_path / "d", sweeps_only=True)
    assert code_of(P.payments.deposit, pid, 1000, "tok_visa", "AA", "b") == "cash_closed"
    assert code_of(play, P, pid, 500, 1, "cash") == "cash_closed"
    assert P.payments.request_withdrawal(pid, 5000, "AA", "w")["status"] == "paid"


# ---------------------------------------------------------------- closed and excluded players, referral (EV4-013..015, TS4-009, TS4-030)
def test_closed_account_can_collect_the_last_coins(P):
    pid = person(P); win(P, pid, 500)
    assert code_of(P.sweeps.redeem, pid, 500, "US", "a") == "below_minimum"
    P.privacy.close(pid, True)
    assert P.sweeps.redeem(pid, 500, "US", "b")["status"] == "pending_review"


@pytest.mark.parametrize("how", ["exclude", "close"])
def test_no_free_entry_coins_for_who_has_left(P, how):
    pid = person(P); code = P.sweeps.amoe_request(pid, "US")
    P.players.self_exclude(pid, 30) if how == "exclude" else P.privacy.close(pid, False)
    with pytest.raises(ComplianceError):
        P.bo_review_amoe("sam", code["request_id"], True, "scan 12")
    assert P.coins.balances(pid)["sc_redeemable"] == 0


def friends(P, suspended=False):
    ref = person(P, "Rita Ref")
    code = P.conn.execute("SELECT referral_code FROM sweeps_players WHERE player_id=?", (ref,)).fetchone()[0]
    pid = P.register("Fred Friend", "1991-01-01", "US", "US-SWEEPS", "TX", code)["player_id"]
    need = P.sweeps.settings()["referral"]
    if suspended:
        P.bo_suspend("fin", ref, True, "look at this")
    ids, i = [], 0
    while not P.conn.execute("SELECT 1 FROM sweeps_claims WHERE player_id=? AND kind='referral'", (ref,)).fetchone() and i < 12:
        ids.append(buy(P, pid, "p9999", f"b{i}")["purchase_id"]); i += 1
        play(P, pid, 100, coin="GC"); P.sweeps.check_referral(pid)
    return ref, pid, ids


def test_referral_reward_goes_back_with_the_refunds(P):
    ref, pid, ids = friends(P)
    b = P.coins.balances(ref)
    assert b["sc_locked"] + b["sc_redeemable"] > 200
    before = b["sc_redeemable"]
    assert before > 0
    for i, x in enumerate(ids):
        P.disputes.refund("fin", x, None, "asked", True, f"k{i}")
    assert P.coins.balances(ref)["sc_redeemable"] < before
    sound(P)


def test_referral_is_paid_when_the_suspension_ends(P):
    ref, pid, ids = friends(P, suspended=True)
    assert P.coins.balances(ref)["sc_redeemable"] == 0
    P.bo_suspend("fin", ref, False, "all fine")
    assert P.coins.balances(ref)["sc_redeemable"] > 0


def blackjack(P, pid):
    for i in range(60):
        r = P.games.play_game(pid, "blackjack", 1000, {}, "US", coin="SC", round_id=f"bj{i}")
        if r["status"] == "open" and "double" in r["outcome"]["actions"]:
            return r
        while r["status"] == "open":
            r = P.games.act(pid, r["round_id"], "stand", {}, "US")
    raise AssertionError("no hand to double")


def test_excluded_player_can_finish_but_not_double(P):
    pid = person(P); win(P, pid, 200_000)
    r = blackjack(P, pid)
    P.players.self_exclude(pid, 30)
    have = P.coins.balances(pid)
    assert code_of(P.games.act, pid, r["round_id"], "double", {}, "US") == "self_excluded"
    assert P.coins.balances(pid) == have
    assert P.games.act(pid, r["round_id"], "stand", {}, "US")["status"] == "settled"


# ---------------------------------------------------------------- win limit (TS4-010)
def test_mines_ends_at_the_win_limit(P):
    pid = person(P); win(P, pid, 5_000_000)
    P.jurisdictions["US-SWEEPS"]["max_win"] = 60_000
    for i in range(40):
        r = P.games.play_game(pid, "gem-mines", 50_000, {"mines": 1}, "US", coin="SC", round_id=f"m{i}")
        for cell in range(25):
            r = P.games.act(pid, r["round_id"], "reveal", {"cell": cell}, "US")
            if r["status"] != "open":
                break
            assert 50_000 * r["outcome"]["multiplier"] < 60_000
        if r["payout"]:
            break
    assert r["payout"] == 60_000 and r["outcome"]["max_win_reached"] and P.conn.execute("SELECT COUNT(*) FROM open_rounds").fetchone()[0] == 0
    sound(P)


# ---------------------------------------------------------------- tamper detection (TS4-007, TS4-008)
def critical(P):
    P.monitor._last_chain_check = 0
    return {a["title"]: a["detail"] for a in P.monitor.fresh(0)["alerts"] if a["severity"] == "critical"}


def raw(P):
    P.conn.execute("PRAGMA wal_checkpoint(FULL)")
    c = sqlite3.connect(P.data_dir / "casino.db", isolation_level=None, timeout=10)
    c.execute("PRAGMA writable_schema=0")
    for (n,) in c.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall():
        c.execute(f"DROP TRIGGER {n}")
    return c


def test_deleting_the_newest_entries_with_old_signed_ends_is_noticed(P):
    pid = person(P); win(P, pid, 20_000)
    c = raw(P)
    heads = c.execute("SELECT * FROM chain_heads").fetchall()
    row, tx = c.execute("SELECT MAX(rowid) FROM postings").fetchone()[0], c.execute("SELECT MAX(rowid) FROM transactions").fetchone()[0]
    assert critical(P) == {}
    win(P, pid, 7000, "second")
    c.execute("DELETE FROM postings WHERE rowid>?", (row,)); c.execute("DELETE FROM transactions WHERE rowid>?", (tx,))
    c.execute("DELETE FROM chain_heads"); c.executemany(f"INSERT INTO chain_heads VALUES ({','.join('?' * len(heads[0]))})", heads)
    c.execute("UPDATE account_balances SET balance=(SELECT COALESCE(SUM(amount),0) FROM postings p WHERE p.account_id=account_balances.account_id)")
    assert critical(P)


def test_deleting_the_newest_staff_log_rows_is_noticed(P):
    P.staff.audit("ann", "one", {}); c = raw(P)
    head = {t: c.execute(f"SELECT * FROM {t}").fetchall() for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'audit%head%'").fetchall()}
    P.staff.audit("ann", "two", {})
    assert P.staff.verify_audit()
    c.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
    for t, rows in head.items():
        c.execute(f"DELETE FROM {t}"); c.executemany(f"INSERT INTO {t} VALUES ({','.join('?' * len(rows[0]))})", rows) if rows else None
    assert not P.staff.verify_audit()


def test_changed_role_and_payout_account_are_noticed_and_refused(tmp_path):
    P = make(tmp_path / "d", require_payout_method=True)
    P.staff.create_user("eve", "a-long-staff-password", "viewer")
    pid = person(P); win(P, pid, 50_000); P.payouts.add(pid, "tok_bank_abc"); P.clock.advance(days=3)
    rid = redeem(P, pid, 20_000)
    assert critical(P) == {}
    c = raw(P)
    c.execute("UPDATE staff_users SET role='admin' WHERE username='eve'"); c.execute("UPDATE payout_methods SET token='tok_bank_mine'")
    assert "Records were changed outside the application" in critical(P)
    assert code_of(P.staff.login, "eve", "a-long-staff-password") == "staff_record_changed"
    assert code_of(approve, P, "fin", rid) == "payout_record_changed"
    assert P.sweeps.get_redemption(rid)["status"] != "paid"


def test_invented_play_and_prize_requests_are_noticed(P):
    pid = person(P); c = raw(P)
    c.execute("INSERT OR REPLACE INTO coin_state (player_id, sc_required, sc_wagered) VALUES (?,0,99999)", (pid,))
    c.execute("INSERT INTO sweeps_redemptions (redemption_id, player_id, amount, status, created_at) VALUES ('fake',?,5000,'pending_review','2026-01-01')", (pid,))
    text = critical(P)["Records were changed outside the application"]
    assert "more play" in text and "fake" in text


def test_impossible_rows_are_refused_by_the_database(P):
    pid = person(P)
    for who, amount, status in ((pid, -5, "held"), (pid, 5, "nonsense"), ("nobody", 5, "held")):
        with pytest.raises(sqlite3.IntegrityError):
            P.conn.execute("INSERT INTO sweeps_redemptions (redemption_id, player_id, amount, status, created_at) VALUES ('x',?,?,?,'2026-01-01')", (who, amount, status))


def test_lost_balance_cache_is_rebuilt_without_an_alarm(P, tmp_path):
    pid = person(P); win(P, pid, 5000)
    P.conn.execute("DELETE FROM account_balances"); P.conn.close()
    P = make(tmp_path / "d")
    assert P.wallet.verify_chain() == [] and P.coins.balances(pid)["sc_redeemable"] == 5000


def test_asking_for_the_summary_does_not_put_off_the_other_checks(P):
    calls = []
    real = P.monitor.audit_ok; P.monitor.audit_ok = lambda conn: calls.append(1) or real(conn)
    P.monitor._last_chain_check = 0
    P.monitor.chain_status()
    assert calls


# ---------------------------------------------------------------- staff sign-in (TS4-012, TS4-021, FM4-068)
def test_failed_staff_sign_ins_are_logged_and_raise_an_alert(P):
    P.staff.create_user("ann", "a-long-staff-password", "admin")
    with TestClient(create_app(P)) as c:
        for i in range(3):
            c.post("/api/staff/login", json={"username": "ann", "password": f"wrong-password-{i}"})
        c.post("/api/staff/login", json={"username": "MyS3cretPassword", "password": "x" * 12})
    log = [r["detail"] for r in P.conn.execute("SELECT detail FROM audit_log WHERE action='staff_login_failed'")]
    assert len(log) == 2 and "ann" in log[0] and "s3cret" not in "".join(log).lower()
    for i in range(8):
        P.staff.login_failed("ann", "1.2.3.4")
    assert any("failed staff sign-ins" in a["title"] for a in P.monitor.fresh(0)["alerts"])


def test_a_new_authenticator_secret_does_not_reuse_the_mask(P):
    P.staff.create_user("ann", "a-long-staff-password", "admin")
    import base64
    def enrol():
        s = P.staff.enroll_mfa("ann")["secret"].replace(" ", "")
        plain = base64.b32decode(s + "=" * (-len(s) % 8))
        stored = bytes.fromhex(P.conn.execute("SELECT totp_secret FROM staff_users").fetchone()[0].rpartition(":")[2])
        return bytes(a ^ b for a, b in zip(plain, stored))
    assert enrol() != enrol()


# ---------------------------------------------------------------- people (TS4-022, EV4-017, FM4-056)
def test_similar_name_is_looked_at_by_staff_and_same_name_is_refused(tmp_path):
    P = make(tmp_path / "d", one_account_per_person=True)
    person(P, "Joan Smith")
    other = person(P, "John Smith")
    assert "possible_same_person" in {c["rule"] for c in P.players.open_cases(other)}
    for same in ("Joan Smith", "SMITH joan", "Joan M Smith"):
        assert code_of(person, P, same) == "account_not_available"
    ex = person(P, "Maria Lopez", "1980-05-05"); P.players.self_exclude(ex, 30)
    assert code_of(person, P, "Marta Lopez", "1980-05-05") == "account_not_available"


def test_tax_list_adds_up_the_accounts_of_a_person(P):
    for i, name in enumerate(("Alice Smith", "Smith Alice")):
        pid = person(P, name); win(P, pid, 40_000)
        approve(P, "fin", redeem(P, pid, 40_000))
    rows = P.privacy.tax_report(P.clock.now().year)["rows"]
    assert len(rows) == 1 and rows[0]["prizes_usd"] == 80_000 and rows[0]["accounts"] == 2 and rows[0]["over_threshold"]


def test_impossible_people_get_no_account_and_refused_ones_no_coins(P):
    assert code_of(person, P, "Old Man", "1890-01-01") == "invalid_params"
    r = person(P, "Ivan Sanctioned")
    assert P.players.get(r)["kyc_status"] == "rejected" and not any(v for k, v in P.coins.balances(r).items())
    with TestClient(create_app(P)) as c:
        body = {"username": "bad\ud800", "password": "correct-horse-1", "name": "A\ud800 B", "dob": "1990-01-01", "jurisdiction": "US-SWEEPS", "state": "TX"}
        assert c.post("/api/signup", content=json.dumps(body), headers={"content-type": "application/json"}).status_code == 422
        assert c.post("/api/login", content=json.dumps({"username": "abc", "password": "\ud800" * 12}), headers={"content-type": "application/json"}).status_code in (401, 422)


# ---------------------------------------------------------------- privacy (TS4-011, EV4-020)
def test_deletion_deletes_and_says_what_is_kept(P):
    with TestClient(create_app(P)) as c:
        r = c.post("/api/signup", json={"username": "alice1", "password": "correct-horse-1", "name": "Alice Smith", "dob": "1990-01-01", "email": "a@example.com",
                                        "jurisdiction": "US-SWEEPS", "state": "TX"}).json()
        pid = r["player"]["player_id"]; P.payouts.add(pid, "tok_bank_abc"); win(P, pid, 500)
        P.privacy.close(pid, True); q = P.privacy.requests()[0]["request_id"]
        adm = staff_headers(P, "admin", "ann")
        done = lambda: c.post(f"/api/backoffice/privacy-requests/{q}", json={"outcome": "done", "note": "ok then"}, headers=adm)
        assert done().json()["error"] == "balance_left"                                      # coins the player could never collect afterwards
        P.coins.take(pid, "SC", 500, key="t", txn_type="staff_debit")
        assert "e-mail address" in done().json()["erased"]
        assert c.post("/api/login", json={"username": "alice1", "password": "correct-horse-1"}).status_code == 401
    dump = "\n".join(P.conn.iterdump())
    assert "alice1" not in dump and "a@example.com" not in dump and "tok_bank_abc" not in dump
    assert P.players.get(pid)["name"] == "Alice Smith"
    assert critical(P) == {}
    P.clock.advance(days=5 * 366 + 2)
    assert P.privacy.purge_due() == 1 and P.players.get(pid)["name"] == "(deleted)" and P.privacy.purge_due() == 0


def test_own_data_file_is_complete(P):
    pid = person(P); P.sweeps.amoe_request(pid, "US"); buy(P, pid)
    d = P.privacy.export(pid)
    assert d["sweepstakes"][0]["us_state"] == "TX" and d["free_entries"] and d["friends_invited"] == 0
    assert {"rewards", "payment_attempts", "refunds_and_disputes", "requests"} <= set(d)


# ---------------------------------------------------------------- start, files, modes (EV4-009, EV4-028, FM4-052, FM4-053, TS4-014)
def test_prod_needs_a_source_for_the_state():
    ok = dict(env="prod", allow_mock_psp=True, allow_mock_kyc=True, geo_header="CF-IPCountry", trust_proxy=True, accept_single_admin=True)
    assert any("CASINO_GEO_REGION_HEADER" in x for x in Config(**ok).startup_problems(1))
    assert Config(**ok, geo_region_header="X-State").startup_problems(1) == []


@pytest.mark.skipif(os.name != "posix", reason="file modes")
def test_database_is_readable_by_its_owner_only(P):
    person(P)
    for f in P.data_dir.glob("casino.db*"):
        assert stat.S_IMODE(f.stat().st_mode) == 0o600, f
    assert stat.S_IMODE(P.data_dir.stat().st_mode) == 0o700


def test_hand_made_restore_mark_is_refused(P, tmp_path):
    person(P); P.start_session()
    P.conn.execute("CREATE TABLE backup_info (created_at TEXT NOT NULL)"); P.conn.execute("INSERT INTO backup_info VALUES ('2026-01-01')")
    P.conn.close()
    with pytest.raises(SystemExit, match="restore mark"):
        make(tmp_path / "d").start_session()


def test_demo_mode_does_not_open_trial_accounts(tmp_path):
    P = make(tmp_path / "d", env="prod"); P.start_session(); P.conn.close()
    with pytest.raises(SystemExit, match="run_trial.bat"):
        make(tmp_path / "d", single_writer=True).start_session()
    make(tmp_path / "e", single_writer=True).start_session()


def test_event_written_late_keeps_its_day(P, monkeypatch):
    pid = person(P); day = P.clock.now().date().isoformat(); real = P.bus.publish
    monkeypatch.setattr(P.bus, "publish", lambda *a, **k: (_ for _ in ()).throw(OSError("disk")))
    play(P, pid, 100, coin="GC")
    monkeypatch.setattr(P.bus, "publish", real)
    P.clock.advance(days=2)
    P.wallet.flush_outbox()
    ev = [json.loads(x) for f in P.lake.rglob("*.jsonl") for x in f.read_text().splitlines()]
    rounds = [e for e in ev if "round" in json.dumps(e) and "coin-flip" in json.dumps(e)]
    assert rounds and all(e["event_ts"].startswith(day) for e in rounds)


def test_health_check_is_red_without_a_database(P):
    c = TestClient(create_app(P))
    assert c.get("/healthz").status_code == 200
    P.conn.close()
    assert c.get("/healthz").status_code == 503


# ---------------------------------------------------------------- upgrades (EV4-021, TS4-019)
def test_interrupted_upgrade_does_not_publish_the_seed_of_an_open_round(P, tmp_path):
    pid = person(P); win(P, pid, 5000)
    P.games.play_game(pid, "gem-mines", 100, {"mines": 3}, "US", coin="SC")
    P.conn.execute("UPDATE open_rounds SET seed_id=NULL"); P.conn.close()
    P = Platform(tmp_path / "d", config=Config(two_person=False, single_writer=True)); P.start_session()
    assert P.conn.execute("SELECT COUNT(*) FROM server_seeds").fetchone()[0] == 2
    assert not [r for r in P.conn.execute("SELECT revealed_at FROM server_seeds WHERE seed_id=1") if r[0]]


def test_support_does_not_see_that_a_case_was_reported(P):
    pid = person(P); P.players.open_case(pid, "x_rule", "d"); P.bo_resolve_aml_case("ann", P.players.open_cases(pid)[0]["case_id"], "reported", "sent it")
    with TestClient(create_app(P)) as c:
        sup, fin = staff_headers(P, "support"), staff_headers(P, "finance")
        for path in (f"/api/backoffice/players/{pid}", "/api/backoffice/aml-cases"):
            assert "reported" not in c.get(path, headers=sup).text and "reported" in c.get(path, headers=fin).text
        assert c.get("/api/backoffice/redemptions?offset=99999999999999999999", headers=fin).status_code == 422


def test_play_session_is_known_after_a_reload(P):
    pid = person(P)
    play(P, pid, 100, coin="GC"); P.clock.advance(hours=1); play(P, pid, 100, coin="GC")
    for _ in range(3):
        P.clock.advance(minutes=20); play(P, pid, 100, coin="GC")
    s = P.games.play_session(pid)
    assert s["minutes"] == 60 and set(s["net"]) == {"GC"}
