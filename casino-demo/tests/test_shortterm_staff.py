"""Regression tests for the "Short-term" items of the round 3 audit (FM3-*): staff approvals and roles, free-entry and redemption
limits, settings, alerts and checks that must not hold up the players. Games are in test_shortterm_games.py."""
import json
import threading
import time
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.platform import Config, Platform
from tests.conftest import staff_headers

ROOT = Path(__file__).resolve().parent.parent
BACK = (ROOT / "casino" / "web" / "backoffice.html").read_text(encoding="utf-8")


def make(path, **kw):
    return Platform(path, server_seed="unit-test-seed", config=Config(**{"two_person": True, "sweeps_only": True, "signups_per_hour": 10**6, **kw}))


@pytest.fixture
def P(tmp_path):
    return make(tmp_path)


@pytest.fixture
def one(tmp_path):
    return make(tmp_path / "one", two_person=False)


def person(P, name="Alice Smith", dob="1990-01-01"):
    return P.register(name, dob, "US", "US-SWEEPS", "TX")["player_id"]


def give(P, pid, sc):
    P.coins.issue(pid, "SC", sc, key=f"t:{pid}:{sc}", txn_type="promo")
    P.conn.execute("UPDATE coin_state SET sc_wagered = sc_required WHERE player_id=?", (pid,))


def code_of(fn, *a, **k):
    with pytest.raises(ComplianceError) as e:
        fn(*a, **k)
    return e.value.code


def alerts(P):
    return {a["key"]: a for a in P.monitor.run_once()["alerts"]}


def card(P, pid, n=1):
    """n free-entry requests of one player, without the one-per-day limit."""
    out = []
    for i in range(n):
        P.conn.execute("UPDATE sweeps_amoe SET created_at=? WHERE player_id=?", ((P.clock.now() - timedelta(days=2)).isoformat(), pid))
        out.append(P.sweeps.amoe_request(pid)["request_id"])
    return out


# ------------------------------------------------------------------ FM3-027: free entry
def test_free_entry_needs_evidence(one):
    rid = card(one, person(one))[0]
    assert code_of(one.bo_review_amoe, "fin", rid, True, "  ") == "reason_required"
    assert one.bo_review_amoe("fin", rid, True, "scan 2026-12/017")["status"] == "approved"


def test_one_person_can_only_credit_so_many_cards_a_day(P):
    P.sweeps.set_setting("amoe", {**P.sweeps.settings()["amoe"], "staff_daily_sc": 1500})      # three cards of 5.00
    pid = person(P)
    rids = card(P, pid, 5)
    for rid in rids[:3]:
        assert P.bo_review_amoe("fin", rid, True, "scan 1")["status"] == "approved"
    r = P.bo_review_amoe("fin", rids[3], True, "scan 4")
    assert "pending_approval" in r and P.sweeps.amoe_view(rids[3])["status"] == "issued"
    assert P.bo_review_amoe("fin", rids[3], True, "scan 4")["pending_approval"] == r["pending_approval"]     # not a second request
    assert P.bo_review_amoe("fin2", rids[4], True, "scan 5")["status"] == "approved"                        # the limit is per person
    P.bo_decide("boss", r["pending_approval"], True, "")
    assert P.sweeps.amoe_view(rids[3])["status"] == "approved"
    P.clock.advance(hours=25)
    assert P.bo_review_amoe("fin", card(P, pid)[0], True, "scan 6")["status"] == "approved"


def test_many_free_entries_raise_an_alert(P):
    P.sweeps.set_setting("amoe", {**P.sweeps.settings()["amoe"], "alert_daily_sc": 1000})
    pid = person(P)
    a, b, c = card(P, pid, 3)
    P.bo_review_amoe("fin", a, True, "scan 1")
    assert "amoe_volume" not in alerts(P)
    P.bo_review_amoe("fin", b, True, "scan 2")
    P.bo_review_amoe("fin", c, True, "scan 3")
    assert alerts(P)["amoe_volume"]["severity"] == "warning"


# ------------------------------------------------------------------ FM3-069 / 089 / 082: decisions on old requests
def test_a_suspended_player_gets_no_coins(P):
    pid = person(P)
    rid = card(P, pid)[0]
    req = P.bo_credit("fin", pid, 2_000_00, "goodwill", "k", "SC")["pending_approval"]
    P.bo_suspend("sam", pid, True, "looks like fraud")
    assert code_of(P.bo_decide, "boss", req, True, "") == "account_suspended"
    assert code_of(P.bo_review_amoe, "fin", rid, True, "scan 1") == "account_suspended"
    assert P.coins.balances(pid)["sc_redeemable"] == 0
    assert P.bo_decide("boss", req, False, "")["status"] == "rejected"


def test_requests_run_out(P):
    pid = person(P)
    req = P.bo_credit("fin", pid, 2_000_00, "goodwill", "k", "SC")["pending_approval"]
    P.clock.advance(hours=P.config.approval_valid_hours + 1)
    assert code_of(P.bo_decide, "boss", req, True, "") == "approval_expired"
    assert [a["status"] for a in P.staff.list_approvals()] == ["expired"]
    assert P.coins.balances(pid)["sc_redeemable"] == 0 and P.staff.verify_audit()


def test_requests_of_a_disabled_colleague_are_cancelled(P):
    pid = person(P)
    P.staff.create_user("fin", "a-long-staff-password", "finance")
    a = P.bo_credit("fin", pid, 2_000_00, "goodwill", "k", "SC")["pending_approval"]
    P.staff.set_active("fin", False)
    assert P.staff.get_approval(a)["status"] == "cancelled" and code_of(P.bo_decide, "boss", a, True, "") == "not_pending"
    b = P.staff.request_approval("credit", {"player_id": pid, "amount": 100, "reason": "late", "key": "z", "coin": "SC"}, "x", "fin")["pending_approval"]
    assert code_of(P.bo_decide, "boss", b, True, "") == "requester_inactive"


def test_an_old_request_does_not_undo_a_newer_setting(P):
    a = P.bo_set_sweeps_setting("anna", "playthrough_x", 2)["pending_approval"]
    b = P.bo_set_sweeps_setting("anna", "playthrough_x", 3)["pending_approval"]
    P.bo_decide("boss", b, True, "")
    assert code_of(P.bo_decide, "boss", a, True, "") == "outdated"
    assert P.sweeps.settings()["playthrough_x"] == 3 and P.staff.get_approval(a)["status"] == "cancelled"
    for game, other in (("reef-blaster", "reef-blaster"), ("@slots", "blue-dragon")):
        x = P.bo_set_rtp("anna", game, 9000)["pending_approval"]
        y = P.bo_set_rtp("anna", other, 8000)["pending_approval"]
        P.bo_decide("boss", y, True, "")
        assert code_of(P.bo_decide, "boss", x, True, "") == "outdated"
        assert P.games.rtp_bp(other) == 8000


def test_waiting_requests_are_never_pushed_off_the_list(P):
    a = P.staff.request_approval("credit", {}, "the old one", "fin")["pending_approval"]
    for i in range(130):
        P.clock.advance(seconds=1)
        x = P.staff.request_approval("credit", {"i": i}, f"n{i}", "fin")["pending_approval"]
        P.staff.close_approval(x, "rejected", "boss", "")
    assert a in [r["approval_id"] for r in P.staff.list_approvals()]


def test_a_double_click_makes_one_request(P):
    pid = person(P)
    P.sweeps.purchase(pid, "p499", "tok_visa", "US", "b")
    pur = P.conn.execute("SELECT purchase_id FROM sweeps_purchases").fetchone()[0]
    for f in (lambda: P.bo_credit("fin", pid, 2_000_00, "goodwill", "k", "SC"), lambda: P.bo_debit("fin", pid, 2_000_00, "mistake", "k", "SC"),
              lambda: P.bo_refund("fin", pur, 100, "asked for it", False, "k")):
        assert f()["pending_approval"] == f()["pending_approval"]


# ------------------------------------------------------------------ FM3-028 / 072: settings
def test_vip_rewards_have_a_ceiling_and_a_shape(P):
    vip = P.sweeps.settings()["vip"]
    bad = lambda v, key="vip": code_of(P.sweeps.set_setting, key, v)
    for wrong in ([1], [[]], {}, [None], "x", [{**vip[0], "name": ""}], [{**vip[0], "name": 5}], [{**vip[0], "sc_played": "0"}]):
        assert bad(wrong) == "invalid_params", wrong
    for field in ("level_sc", "weekly_sc", "monthly_sc", "birthday_sc"):
        assert bad([vip[0], {**vip[1], field: 100_01}]) == "invalid_params"
    assert bad([vip[0], {**vip[1], "weekly_gc": 10**13}]) == "invalid_params"
    P.sweeps.set_setting("vip", vip)                                                              # the default passes


def test_tasks_need_a_title_and_unique_names(P):
    t = P.sweeps.settings()["tasks"]
    for wrong in ([{k: v for k, v in t[0].items() if k != "title"}], [{**t[0], "title": " "}], [t[0], t[0]], [{**t[0], "id": ""}]):
        assert code_of(P.sweeps.set_setting, "tasks", wrong) == "invalid_params"
    P.sweeps.set_setting("tasks", t)
    P.sweeps.rewards(person(P))


def test_a_partial_change_keeps_the_other_fields(P):
    P.sweeps.set_setting("redemption", {"min_sc": 20_00, "weekly_multiplier": 3})
    P.sweeps.set_setting("redemption", {"fee_pct": 2})
    r = P.sweeps.settings()["redemption"]
    assert (r["min_sc"], r["weekly_multiplier"], r["fee_pct"]) == (20_00, 3, 2)
    a = P.staff.get_approval(P.bo_set_sweeps_setting("anna", "redemption", {"fee_pct": 5})["pending_approval"])
    assert a["payload"]["value"] == {**r, "fee_pct": 5} and a["payload"]["current"] == r          # the approver sees everything


def test_a_setting_saved_by_an_older_version_gets_the_new_fields(P):
    old = {k: v for k, v in P.sweeps.settings()["amoe"].items() if k not in ("staff_daily_sc", "alert_daily_sc")}
    P.conn.execute("INSERT INTO sweeps_settings VALUES ('amoe', ?)", (json.dumps(old),))
    assert P.sweeps.settings()["amoe"]["staff_daily_sc"] > 0


# ------------------------------------------------------------------ FM3-073: two admins
def test_prod_needs_two_admins_or_an_explicit_exception(tmp_path):
    ok = dict(env="prod", allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True)
    assert "admin" in " ".join(Config(**ok).startup_problems(3, 0, admins=1))
    assert Config(**ok).startup_problems(3, 0, admins=2) == []
    assert "CASINO_ACCEPT_SINGLE_ADMIN" in " ".join(Config(**ok, two_person=False).startup_problems(3, 0, admins=5))
    for two in (True, False):
        assert Config(**ok, two_person=two, accept_single_admin=True).startup_problems(3, 0, admins=1) == []
    P = make(tmp_path / "x", **ok)
    P.staff.create_user("boss", "a-long-staff-password", "admin")
    P.staff.create_user("fin", "a-long-staff-password", "finance")
    with pytest.raises(SystemExit) as e:
        create_app(P)
    assert "create_staff" in str(e.value)


def test_the_trial_launcher_says_that_one_admin_is_accepted():
    bat = (ROOT / "run_trial.bat").read_bytes()
    assert b"CASINO_ACCEPT_SINGLE_ADMIN=1" in bat and b"\r\n" in bat and b"\n" not in bat.replace(b"\r\n", b"")


# ------------------------------------------------------------------ FM3-055 / 084: roles
SECRETS = ("Alice Smith", "Smith", "looks like fraud", "staff_referral", "police", "AMOE-", "a@example.com", "Bank")


def test_the_viewer_role_sees_no_personal_details(P):
    pid = person(P)
    P.conn.execute("UPDATE players SET email='a@example.com' WHERE player_id=?", (pid,))
    P.auth.create_user("alice1", "correct-horse-1", pid)
    card(P, pid)
    P.payouts.add(pid, "tok_bank_abc")
    P.bo_open_case("sam", pid, "police request")
    P.bo_suspend("sam", pid, True, "looks like fraud")
    c = TestClient(create_app(P))
    v, s = staff_headers(P, "viewer"), staff_headers(P, "support")
    q = lambda h, text: c.get("/api/backoffice/players", params={"q": text}, headers=h).json()
    assert q(v, "smith") == [] and len(q(s, "smith")) == 1 and len(q(v, "alice1")) == 1
    for path in ("/api/backoffice/players?q=alice1", f"/api/backoffice/players/{pid}", "/api/backoffice/summary", "/api/backoffice/health"):
        text = c.get(path, headers=v).text
        assert not [x for x in SECRETS if x in text], path
    full = c.get(f"/api/backoffice/players/{pid}", headers=s).text
    assert "looks like fraud" in full and "police" in full
    assert c.get("/api/backoffice/aml-cases", headers=v).status_code == 403


def test_lifting_a_suspension_needs_a_reason_and_the_right_person(P):
    pid = person(P)
    c = TestClient(create_app(P))
    sup, fin, adm = (staff_headers(P, r) for r in ("support", "finance", "admin"))
    go = lambda h, on, reason="", **kw: c.post(f"/api/backoffice/players/{pid}/suspend", json={"suspend": on, "reason": reason, **kw}, headers=h)
    assert go(sup, True, "asked for a break").status_code == 200
    assert go(sup, False).status_code == 422                                                     # why?
    assert go(sup, False, "player called back").status_code == 200
    for how in ("compliance", "finance", "system", "case"):
        if how == "compliance":
            go(sup, True, "chargeback fraud", compliance=True)
        elif how == "finance":
            go(fin, True, "strange deposits")
        elif how == "system":
            P.players.set_suspended(pid, "card payment disputed")
        else:
            go(sup, True, "asked for a break")
            P.bo_open_case("sam", pid, "police request")
        r = go(sup, False, "seems fine")
        assert r.status_code == 403 and r.json()["error"] == "forbidden", how
        assert go(fin if how != "system" else adm, False, "checked the papers").status_code == 200
    assert '"compliance": true' in json.dumps([a["detail"] for a in P.staff.audit_rows()])


# ------------------------------------------------------------------ FM3-031 / 087 / 059 / 042: alerts and lists
def test_profile_ledger_shows_both_coins(P):
    pid = person(P)
    give(P, pid, 5000)
    for coin in ("GC", "SC"):
        P.games.play_game(pid, "coin-flip", 100, {}, "US", coin=coin)
    prof = P.player_profile(pid)
    assert {"GC", "SC"} <= {r["currency"] for r in prof["ledger"]} and {"bet", "signup_bonus"} <= {r["txn_type"] for r in prof["ledger"]}
    by = {r["coin"]: r for r in prof["play_by_coin"]}
    assert by["GC"]["stakes"] == by["SC"]["stakes"] == 100 and by["GC"]["rounds"] == 1


def test_figures_are_kept_apart_per_currency(P):
    pid = person(P)
    give(P, pid, 5000)
    P.games.play_game(pid, "coin-flip", 300, {}, "US", coin="GC")
    P.games.play_game(pid, "coin-flip", 100, {}, "US", coin="SC")
    st = P.monitor.run_once()
    cur = {r["coin"]: r for r in st["money"]["by_coin"]}
    assert cur["GC"]["stakes"] == 300 and cur["SC"]["stakes"] == 100
    b = P.coins.balances(pid)
    assert cur["SC"]["player_liability"] == b["sc_redeemable"] + b["sc_pending"] and cur["GC"]["player_liability"] == b["gc"]
    assert {(g["game_id"], g["coin"], g["stakes"]) for g in st["games"]} == {("coin-flip", "GC", 300), ("coin-flip", "SC", 100)}
    assert all("coin" in w for w in st["money"]["biggest_wins"])


def test_open_compliance_cases_are_listed(P):
    pid = person(P)
    P.bo_open_case("sam", pid, "police request")
    c = TestClient(create_app(P))
    r = c.get("/api/backoffice/aml-cases", headers=staff_headers(P, "support")).json()
    assert [(x["player_id"], x["rule"], x["status"]) for x in r] == [(pid, "staff_referral", "open")]
    assert "/api/backoffice/aml-cases'" in BACK


def test_waiting_prizes_raise_an_alert(P):
    pid = person(P)
    give(P, pid, 200_00)
    P.sweeps.redeem(pid, 50_00, "US", "a")
    assert alerts(P)["redemptions_waiting"]["severity"] == "info"
    P.conn.execute("UPDATE sweeps_redemptions SET created_at=?", (P.monitor._ago(3 * 86400),))
    assert alerts(P)["redemptions_waiting"]["severity"] == "warning"
    P.conn.execute("UPDATE sweeps_redemptions SET hold_until='2999-01-01T00:00:00+00:00'")                  # nothing for staff to do yet
    assert "redemptions_waiting" not in alerts(P)


def test_a_broken_staff_log_is_a_critical_alert(P):
    P.staff.create_user("anna", "a-long-staff-password", "admin")
    P.staff.audit("anna", "x", {"a": 1})
    assert "audit_chain" not in alerts(P)
    P.conn.execute("DROP TRIGGER IF EXISTS audit_no_update")
    for (name,) in P.conn.execute("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='audit_log'").fetchall():
        P.conn.execute(f"DROP TRIGGER {name}")
    P.conn.execute("UPDATE audit_log SET detail='{}' WHERE id=(SELECT MAX(id) FROM audit_log)")
    P.monitor._last_chain_check = 0
    assert alerts(P)["audit_chain"]["severity"] == "critical"


def test_tiny_and_endless_prize_requests_are_refused(P):
    rc = P.sweeps.settings()["redemption"]
    assert rc["min_sc"] >= 10_00 and rc["max_open"] >= 1
    pid = person(P)
    give(P, pid, 2_000_00)
    assert code_of(P.sweeps.redeem, pid, rc["min_sc"] - 1, "US", "x") == "below_minimum"
    for i in range(rc["max_open"]):
        P.sweeps.redeem(pid, rc["min_sc"], "US", f"k{i}")
    assert code_of(P.sweeps.redeem, pid, rc["min_sc"], "US", "more") == "too_many_open"
    P.players.self_exclude(pid, 30)
    P.conn.execute("DELETE FROM sweeps_redemptions")
    assert P.sweeps.redeem(pid, 1_00, "US", "last")["status"] == "pending_review"        # leaving: the last coins can be collected


def test_the_queue_of_prizes_has_pages(P):
    pid = person(P)
    for i in range(205):
        P.conn.execute("INSERT INTO sweeps_redemptions (redemption_id, player_id, amount, status, created_at, idempotency_key) VALUES (?,?,100,'pending_review',?,?)",
                       (f"r{i:03}", pid, f"2026-01-01T00:{i // 60:02}:{i % 60:02}", f"k{i}"))
    c, h = TestClient(create_app(P)), staff_headers(P, "finance")
    page = lambda off: [r["redemption_id"] for r in c.get(f"/api/backoffice/redemptions?offset={off}", headers=h).json()]
    assert len(page(0)) == 200 and page(200) == [f"r{i}" for i in range(200, 205)]


# ------------------------------------------------------------------ FM3-038 / 083: checks do not hold up the players
def test_long_checks_run_outside_the_player_lock(P, monkeypatch):
    c = TestClient(create_app(P))
    h = staff_headers(P, "admin")
    real, started = P.monitor._verify_chain, threading.Event()

    def slow(conn):
        started.set()
        time.sleep(1.5)
        return real(conn)
    monkeypatch.setattr(P.monitor, "_verify_chain", slow)
    monkeypatch.setattr(P.wallet, "verify_chain", lambda: (_ for _ in ()).throw(AssertionError("verified on the players' connection")))
    monkeypatch.setattr(P.staff, "verify_audit", (lambda f: lambda conn=None: f(conn) if conn else (_ for _ in ()).throw(AssertionError("same")))(P.staff.verify_audit))
    with c:
        for path in ("/api/backoffice/ledger", "/api/backoffice/health?fresh=true", "/api/backoffice/summary"):
            P.monitor._last_chain_check = 0
            started.clear()
            out = []
            t = threading.Thread(target=lambda: out.append(c.get(path, headers=h)))
            t.start()
            assert started.wait(5), path
            t0 = time.time()
            assert c.get("/api/jackpots").status_code == 200
            assert time.time() - t0 < 1.0, path
            t.join()
            assert out[0].status_code == 200, out[0].text
        assert c.get("/api/backoffice/audit", headers=h).json()["chain_ok"] is True


def test_a_staff_request_never_sends_alerts(P, monkeypatch):
    sent = []
    monkeypatch.setattr(P.monitor.notifier, "send", lambda *a: sent.append(a))
    for _ in range(40):
        P.metrics.record(True, 400.0, 5.0, 201)
    c, h = TestClient(create_app(P)), staff_headers(P, "viewer")
    assert "slow_play" in {a["key"] for a in c.get("/api/backoffice/health?fresh=true", headers=h).json()["alerts"]}
    assert sent == []
    P.monitor.run_once()
    assert sent


# ------------------------------------------------------------------ FM3-049: the back-office page
def test_the_back_office_keeps_one_key_per_form():
    for fn in ("credit", "debit", "refund"):
        body = BACK.split(f"async function {fn}(")[1].split("\n}")[0]
        assert "crypto.randomUUID()" not in body and "once(" in body, fn
    assert "Reserved" not in BACK.split("SETTING_HELP")[1].split("};")[0] and "fee_pct 0-50" in BACK
