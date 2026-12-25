"""Sweepstakes model: Gold Coins, Sweeps Coins, store, free entry, rewards, VIP, referrals and redemptions."""
import uuid

import pytest
from fastapi.testclient import TestClient

from casino.api import create_app
from casino.compliance import ComplianceError
from casino.platform import Config, Platform
from casino.sweeps import DEFAULTS
from casino.wallet import InsufficientFunds
from conftest import staff_headers

J = "US-SWEEPS"


def new_player(P, name="Alice", state="TX", ref=None, dob="1990-01-01"):
    return P.register(name, dob, "US", J, state, ref)["player_id"]


def play(P, pid, coin, stake=100, game="coin-flip", params=None):
    return P.games.play_game(pid, game, stake, params or {"pick": "heads"}, "US", coin=coin)


def sound(P):
    assert P.wallet.trial_balance() == 0
    assert P.wallet.verify_chain() == []
    for r in P.conn.execute("SELECT a.account_id, b.balance, COALESCE((SELECT SUM(amount) FROM postings p WHERE p.account_id=a.account_id),0) t "
                            "FROM accounts a JOIN account_balances b USING (account_id)").fetchall():
        assert r["balance"] == r["t"], r["account_id"]
    for r in P.conn.execute("SELECT account_id, balance FROM account_balances WHERE balance<0 AND account_id LIKE 'player:%'").fetchall():
        raise AssertionError(f"negative player balance {dict(r)}")


# ------------------------------------------------------------------ sign-up, regions, bonus
def test_signup_grants_bonus_and_blocks_states(platform):
    pid = new_player(platform)
    b = platform.coins.balances(pid)
    assert b["gc"] == 150_000_00 and b["sc_locked"] == 2_00 and b["sc_redeemable"] == 0
    for st in ("AZ", "OR", "NY", "CA"):
        with pytest.raises(ComplianceError) as e:
            new_player(platform, "Bob", st)
        assert e.value.code == "region_blocked"
    for bad in (None, "", "ZZ", "T"):
        with pytest.raises(ComplianceError):
            new_player(platform, "Bob", bad)
    sound(platform)


def test_state_change_in_settings_locks_existing_players_out(platform):
    pid = new_player(platform, state="TX")
    play(platform, pid, "GC")
    platform.sweeps.set_setting("blocked_states", ["TX"])
    with pytest.raises(ComplianceError) as e:
        play(platform, pid, "GC")
    assert e.value.code == "region_blocked"


def test_cash_and_coin_models_do_not_mix(platform):
    pid = new_player(platform)
    with pytest.raises(ComplianceError):
        platform.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="cash")
    with pytest.raises(ComplianceError):
        platform.games.play_game(pid, "coin-flip", 100, {"pick": "heads"}, "US", coin="BTC")
    old = platform.register("Old", "1990-01-01", "AA", "JUR-A")["player_id"]
    with pytest.raises(ComplianceError):
        platform.games.play_game(old, "coin-flip", 100, {"pick": "heads"}, "AA", coin="GC")


# ------------------------------------------------------------------ playing with coins
def test_gc_and_sc_rounds_keep_the_ledger_balanced(platform):
    pid = new_player(platform)
    platform.coins.issue(pid, "SC", 500_00, key="seed-sc", txn_type="reward")
    for coin in ("GC", "SC"):
        for _ in range(60):
            r = play(platform, pid, coin, 100)
            assert r["coin"] == coin
    h = platform.games.history(pid, 5)
    assert {x["coin"] for x in h} <= {"GC", "SC"}
    sound(platform)


def test_sc_stake_uses_locked_bonus_first_and_cannot_overdraw(platform):
    pid = new_player(platform)                        # 2.00 SC, all locked
    with pytest.raises(InsufficientFunds):
        play(platform, pid, "SC", 3_00)               # more than the 2.00 they have
    r = play(platform, pid, "SC", 1_00)
    b = platform.coins.balances(pid)
    assert b["sc"] == 2_00 - 1_00 + r["payout"]
    sound(platform)


def test_locked_bonus_is_never_redeemable_but_winnings_are(platform):
    pid = new_player(platform)
    P = platform
    # stake 1.00 of the locked bonus; force a 3.00 payout through the coin book
    p = P.players.get(pid)
    with P.wallet.atomic():
        P.coins.debit(p, "SC", "r1", 1_00, "t-bet1", J)
        P.coins.credit(p, "SC", "r1", 3_00, "t-win1", J)
    b = P.coins.balances(pid)
    assert b["sc_locked"] == 2_00 - 1_00 + 1_00          # the stake returns to the locked bucket...
    assert b["sc_redeemable"] == 2_00                       # ...only the 2.00 profit is redeemable
    sound(P)


# ------------------------------------------------------------------ store
def test_store_sells_gold_coins_and_gives_free_sweeps_coins(platform):
    pid = new_player(platform)
    before = platform.coins.balances(pid)
    r = platform.sweeps.purchase(pid, "p999", "tok_visa", "US", "k1")
    pk = next(x for x in DEFAULTS["packages"] if x["id"] == "p999")
    b = platform.coins.balances(pid)
    assert b["gc"] - before["gc"] == pk["gc"] and b["sc_redeemable"] == pk["sc"]
    assert platform.sweeps.purchase(pid, "p999", "tok_visa", "US", "k1")["purchase_id"] == r["purchase_id"]    # replay
    assert platform.coins.balances(pid) == b
    assert platform.coins.state(pid)["sc_required"] == pk["sc"]                  # 1x play-through on package SC
    sound(platform)


def test_store_rules(platform):
    pid = new_player(platform)
    with pytest.raises(ComplianceError):
        platform.sweeps.purchase(pid, "nope", "tok_visa", "US", "k")
    with pytest.raises(ComplianceError):
        platform.sweeps.purchase(pid, "p999", "tok_decline", "US", "k2")
    platform.players.set_deposit_limit(pid, 1500)        # $15 a day
    platform.sweeps.purchase(pid, "p999", "tok_visa", "US", "a")
    with pytest.raises(ComplianceError) as e:
        platform.sweeps.purchase(pid, "p999", "tok_visa", "US", "b")
    assert e.value.code == "deposit_limit_exceeded"
    sound(platform)


# ------------------------------------------------------------------ redemption
def test_cannot_buy_sc_only_gc_with_free_sc(platform):
    assert all(pk["gc"] > 0 for pk in DEFAULTS["packages"])
    assert not any("sc_price" in pk for pk in DEFAULTS["packages"])


def test_redemption_needs_1x_play_then_pays_out_after_review(platform):
    P = platform
    pid = new_player(P)
    P.sweeps.purchase(pid, "p1999", "tok_visa", "US", "k")          # +20 SC, needs 20 SC played
    with pytest.raises(ComplianceError) as e:
        P.sweeps.redeem(pid, 10_00, "US", "r0")
    assert e.value.code == "playthrough_not_met"
    # play 20 SC through (the 2.00 locked bonus is used first and also counts as played)
    while P.coins.state(pid)["sc_wagered"] < 20_00:
        play(P, pid, "SC", 2_00)
    bal = P.coins.balances(pid)["sc_redeemable"]
    assert bal > 0
    P.sweeps.set_setting("redemption", {"min_sc": 0})          # with bad luck less than the minimum is left: that must not decide this test
    with pytest.raises(ComplianceError) as e:
        P.sweeps.redeem(pid, bal + 1, "US", "r1")
    assert e.value.code == "insufficient_redeemable"
    amt = min(bal, 5_00)
    r = P.sweeps.redeem(pid, amt, "US", "r2")
    assert r["status"] == "pending_review"
    assert P.sweeps.redeem(pid, amt, "US", "r2")["redemption_id"] == r["redemption_id"]       # replay is a no-op
    assert P.coins.balances(pid)["sc_pending"] == amt
    paid = P.sweeps.review_redemption("staff", r["redemption_id"], True)
    assert paid["status"] == "paid" and P.coins.balances(pid)["sc_pending"] == 0
    with pytest.raises(ComplianceError):
        P.sweeps.review_redemption("staff", r["redemption_id"], True)                         # cannot pay twice
    sound(P)


def test_rejected_redemption_returns_the_coins(platform):
    P = platform
    pid = new_player(P)
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 50_00, key="x", txn_type="reward", counts_toward_playthrough=False)
    r = P.sweeps.redeem(pid, 50_00, "US", "r")
    assert P.coins.balances(pid)["sc_redeemable"] == 0
    P.sweeps.review_redemption("staff", r["redemption_id"], False)
    assert P.coins.balances(pid)["sc_redeemable"] == 50_00
    sound(P)


def test_redemption_limits_follow_vip_tier(platform):
    P = platform
    pid = new_player(P)
    lim = P.sweeps.limits(pid)
    assert lim["daily"] == 3000_00 and lim["weekly"] == 15000_00                     # Iron
    with P.wallet.atomic():
        P.conn.execute("UPDATE coin_state SET sc_wagered=? WHERE player_id=?", (1_000_000_00, pid))   # Diamond
    lim = P.sweeps.limits(pid)
    assert lim["daily"] == 3000_00 + 7 * 2000_00 and lim["weekly"] == lim["daily"] * 5
    assert P.sweeps.vip(pid)["name"] == "Diamond"


def test_daily_and_weekly_limit_enforced(platform):
    P = platform
    pid = new_player(P)
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 5000_00, key="big", txn_type="reward", counts_toward_playthrough=False)
    P.sweeps.redeem(pid, 3000_00, "US", "a")
    with pytest.raises(ComplianceError) as e:
        P.sweeps.redeem(pid, 10_00, "US", "b")
    assert e.value.code == "daily_limit"


def test_open_aml_case_holds_redemption_and_suspended_is_blocked(platform):
    P = platform
    pid = new_player(P)
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="z", txn_type="reward", counts_toward_playthrough=False)
    P.players.open_case(pid, "test", "x")
    r = P.sweeps.redeem(pid, 10_00, "US", "q")
    assert r["status"] == "held"
    P.players.set_suspended(pid, "fraud check")
    with pytest.raises(ComplianceError) as e:
        P.sweeps.redeem(pid, 10_00, "US", "q2")
    assert e.value.code == "account_suspended"


# ------------------------------------------------------------------ free entry (AMOE)
def test_mail_in_free_entry(platform):
    P = platform
    pid = new_player(P)
    a = P.sweeps.amoe_request(pid)
    assert a["code"].startswith("AMOE-") and a["status"] == "issued"
    with pytest.raises(ComplianceError) as e:
        P.sweeps.amoe_request(pid)
    assert e.value.code == "amoe_limit"
    P.sweeps.amoe_review("staff", a["request_id"], True)
    assert P.coins.balances(pid)["sc_redeemable"] == DEFAULTS["amoe"]["sc"]
    assert P.coins.state(pid)["sc_required"] == DEFAULTS["amoe"]["sc"]
    with pytest.raises(ComplianceError):
        P.sweeps.amoe_review("staff", a["request_id"], True)                       # cannot credit twice
    sound(P)


# ------------------------------------------------------------------ rewards, streak, tasks, VIP, referral
def test_daily_wheel_streak_and_tasks(platform):
    P = platform
    pid = new_player(P)
    r = P.sweeps.claim(pid, "wheel")
    assert r["gc"] or r["sc"]
    with pytest.raises(ComplianceError) as e:
        P.sweeps.claim(pid, "wheel")
    assert e.value.code == "already_claimed"
    s = P.sweeps.claim(pid, "streak")
    assert s["gc"] == DEFAULTS["streak"]["gc_per_day"]
    with pytest.raises(ComplianceError):
        P.sweeps.claim(pid, "streak")
    with pytest.raises(ComplianceError):
        P.sweeps.claim(pid, "task:play10")                                          # not done yet
    for _ in range(10):
        play(P, pid, "GC", 100)
    P.sweeps.claim(pid, "task:play10")
    with pytest.raises(ComplianceError):
        P.sweeps.claim(pid, "task:play10")
    with pytest.raises(ComplianceError):
        P.sweeps.claim(pid, "weekly")                                               # Iron has no weekly bonus
    sound(P)


def test_vip_level_up_reward_needs_the_level(platform):
    P = platform
    pid = new_player(P)
    with pytest.raises(ComplianceError):
        P.sweeps.claim(pid, "level:1")
    with P.wallet.atomic():
        P.conn.execute("UPDATE coin_state SET sc_wagered=? WHERE player_id=?", (1_000_00, pid))
    P.sweeps.claim(pid, "level:1")
    assert P.sweeps.claim(pid, "weekly")["gc"] > 0
    with pytest.raises(ComplianceError):
        P.sweeps.claim(pid, "level:1")


def test_referral_pays_only_after_purchases_reach_1000_and_friend_plays(platform):
    P = platform
    a = new_player(P, "Ref")
    code = P.sweeps.overview(a)["referral"]["code"]
    b = new_player(P, "Friend", ref=code)
    assert P.coins.balances(a)["sc_redeemable"] == 0
    P.players.set_deposit_limit(b, 5_000_00)                                   # the operator's maximum
    for i in range(9):
        P.sweeps.purchase(b, "p9999", "tok_visa", "US", f"k{i}")             # $899.91
    play(P, b, "GC")
    P.sweeps.check_referral(b)
    assert P.coins.balances(a)["sc_redeemable"] == 0                           # not yet $1,000
    P.sweeps.purchase(b, "p9999", "tok_visa", "US", "k-last")                  # $999.90, still under
    P.sweeps.purchase(b, "p199", "tok_visa", "US", "k-more")                   # >= $1,000
    assert P.coins.balances(a)["sc_redeemable"] == DEFAULTS["referral"]["reward_sc"]
    P.sweeps.check_referral(b)                                                  # never paid twice
    assert P.coins.balances(a)["sc_redeemable"] == DEFAULTS["referral"]["reward_sc"]
    sound(P)


def test_self_referral_and_bad_code_pay_nothing(platform):
    P = platform
    pid = new_player(P, "X", ref="NOPE00")
    assert P.sweeps.overview(pid)["referral"]["friends"] == 0
    row = P.conn.execute("SELECT referred_by FROM sweeps_players WHERE player_id=?", (pid,)).fetchone()
    assert row["referred_by"] is None


# ------------------------------------------------------------------ settings
def test_settings_are_validated(platform):
    S = platform.sweeps
    with pytest.raises(ComplianceError):
        S.set_setting("blocked_states", ["XX"])
    with pytest.raises(ComplianceError):
        S.set_setting("packages", [{"id": "a", "price": -1, "gc": 1, "sc": 0}])
    with pytest.raises(ComplianceError):
        S.set_setting("redemption", {"daily_base_usd": "lots"})
    with pytest.raises(ComplianceError):
        S.set_setting("nonsense", 1)
    S.set_setting("blocked_states", ["tx", "az"])
    assert S.settings()["blocked_states"] == ["AZ", "TX"]


# ------------------------------------------------------------------ HTTP: player + back office
@pytest.fixture
def sweeps_client(tmp_path):
    P = Platform(tmp_path, server_seed="seed", config=Config(two_person=True, sweeps_only=True))
    P.sweeps.set_setting("redemption", {"min_sc": 0})      # small amounts on purpose; the minimum itself is tested in test_shortterm_staff.py
    return TestClient(create_app(P)), P


def signup(c, name="alice", state="TX", ref=None):
    r = c.post("/api/signup", json={"username": name, "password": "correct-horse", "name": name.title(),
                                    "dob": "1990-01-01", "state": state, "ref": ref})
    return r


def test_http_signup_play_store_redeem(sweeps_client):
    c, P = sweeps_client
    assert signup(c, "blocked", "OR").status_code == 403
    assert signup(c, "nostate", None).status_code == 422
    r = signup(c)
    assert r.status_code == 201, r.text
    h = {"Authorization": "Bearer " + r.json()["token"]}
    cfg = c.get("/api/config").json()
    assert list(cfg["jurisdictions"]) == ["US-SWEEPS"] and cfg["sweepstakes"]["packages"]
    me = c.get("/api/me", headers=h).json()
    assert me["sweeps"]["balances"]["gc"] == 150_000_00
    assert c.post("/api/deposit", json={"amount": 100, "idempotency_key": "k"}, headers=h).status_code == 409   # no cash in this model
    p = c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "coin": "GC"}, headers=h)
    assert p.status_code == 201 and p.json()["coin"] == "GC"
    p = c.post("/api/play", json={"game_id": "coin-flip", "stake": 100, "params": {"pick": "heads"}, "coin": "SC"}, headers=h)
    assert p.status_code == 201
    b = c.post("/api/store/purchase", json={"package_id": "p499", "idempotency_key": "x1"}, headers=h)
    # the SC round's result is now player-specific, so the redeemable balance is the package SC plus any profit (payout - 100 stake) from that round
    assert b.status_code == 201 and b.json()["balances"]["sc_redeemable"] == 5_00 + max(0, p.json()["payout"] - 100)
    assert c.post("/api/redeem", json={"amount": 1_00, "idempotency_key": "r1"}, headers=h).status_code == 409   # play-through
    assert c.get("/api/rewards", headers=h).json()["wheel"]["available"]
    assert c.post("/api/rewards/claim", json={"kind": "wheel"}, headers=h).status_code == 201
    assert c.post("/api/rewards/claim", json={"kind": "wheel"}, headers=h).status_code == 409
    assert c.post("/api/amoe", headers=h).status_code == 201
    assert c.get("/api/jackpots?coin=GC").status_code == 200
    sound(P)


def test_http_back_office_for_sweeps(sweeps_client):
    c, P = sweeps_client
    r = signup(c)
    h = {"Authorization": "Bearer " + r.json()["token"]}
    pid = r.json()["player"]["player_id"]
    a1 = staff_headers(c, "admin", "adm1")
    a2 = staff_headers(c, "admin", "adm2")
    fin = staff_headers(c, "finance", "fin1")
    sup = staff_headers(c, "support", "sup1")
    for path in ("/api/backoffice/sweeps/settings", "/api/backoffice/redemptions", "/api/backoffice/amoe"):
        assert c.get(path).status_code == 401 and c.get(path, headers=h).status_code == 401, path
    # credit coins
    x = c.post("/api/backoffice/credit", json={"player": "alice", "amount": 10_00, "coin": "SC", "reason": "trial top-up", "idempotency_key": "sw1"}, headers=fin)
    assert x.status_code == 201 and x.json()["coin"] == "SC"
    assert c.post("/api/backoffice/credit", json={"player": "alice", "amount": 10_00, "coin": "XX", "reason": "trial", "idempotency_key": "sw2"}, headers=fin).status_code == 422
    big = c.post("/api/backoffice/credit", json={"player": "alice", "amount": 500_000_00, "coin": "GC", "reason": "big credit", "idempotency_key": "sw3"}, headers=fin)
    assert big.status_code == 201 and big.json().get("pending_approval")
    aid = big.json()["pending_approval"]
    assert c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True}, headers=fin).status_code == 403          # finance cannot approve
    assert c.post(f"/api/backoffice/approvals/{aid}", json={"approve": True}, headers=a1).status_code == 200
    # settings: a blocked-state change waits for a second admin; a text setting applies at once
    s = c.post("/api/backoffice/sweeps/settings", json={"key": "blocked_states", "value": ["AZ", "OR", "FL"]}, headers=a1)
    assert s.status_code == 200 and s.json().get("pending_approval")
    assert signup(c, "stillok", "FL").status_code == 201
    assert c.post("/api/backoffice/sweeps/settings", json={"key": "blocked_states", "value": ["ZZ"]}, headers=a1).status_code == 422
    assert c.post("/api/backoffice/sweeps/settings", json={"key": "amoe", "value": {"address": "PO Box 1, Las Vegas NV"}}, headers=a1).status_code == 200
    assert c.post("/api/backoffice/sweeps/settings", json={"key": "amoe", "value": {"address": "x"}}, headers=sup).status_code == 403
    appr = s.json()["pending_approval"]
    assert c.post(f"/api/backoffice/approvals/{appr}", json={"approve": True}, headers=a2).status_code == 200
    assert signup(c, "late", "FL").status_code == 403
    assert "FL" in c.get("/api/backoffice/sweeps/settings", headers=a1).json()["settings"]["blocked_states"]
    # free entry + redemption queues
    amoe = c.post("/api/amoe", headers=h).json()
    q = c.get("/api/backoffice/amoe", headers=sup).json()
    assert any(i["request_id"] == amoe["request_id"] for i in q)
    assert c.post(f"/api/backoffice/amoe/{amoe['request_id']}/review", json={"approve": True}, headers=sup).status_code == 403
    assert c.post(f"/api/backoffice/amoe/{amoe['request_id']}/review", json={"approve": True, "note": "scan 17"}, headers=fin).status_code == 200
    summ = c.get("/api/backoffice/summary", headers=sup).json()
    assert "sweeps" in summ and summ["sweeps"]["amoe_waiting"] == 0
    prof = c.get(f"/api/backoffice/players/{pid}", headers=sup).json()
    assert prof["sweeps"]["balances"]["gc"] > 0
    P.monitor.run_once()
    assert not [a for a in P.monitor.state["alerts"] if a["severity"] == "critical"], P.monitor.state["alerts"]
    sound(P)


def test_purchase_uses_the_card_token_and_declines_leave_nothing_behind(sweeps_client):
    client, P = sweeps_client
    r0 = signup(client, "buyer1")
    h = {"Authorization": "Bearer " + r0.json()["token"]}
    before = client.get("/api/me", headers=h).json()["sweeps"]["balances"]
    for tok in ("tok_decline", "tok_insufficient"):
        r = client.post("/api/store/purchase", json={"package_id": "p499", "idempotency_key": "k-" + tok, "card_token": tok}, headers=h)
        assert r.status_code == 402, r.text
    assert client.get("/api/me", headers=h).json()["sweeps"]["balances"] == before          # no coins for a declined card
    assert client.post("/api/store/purchase", json={"package_id": "p499", "idempotency_key": "k1", "card_token": "4242 4242"}, headers=h).status_code == 422   # a card number is never accepted
    ok = client.post("/api/store/purchase", json={"package_id": "p499", "idempotency_key": "k2", "card_token": "tok_visa"}, headers=h)
    again = client.post("/api/store/purchase", json={"package_id": "p499", "idempotency_key": "k2", "card_token": "tok_visa"}, headers=h)
    assert ok.status_code == 201 and again.json()["purchase_id"] == ok.json()["purchase_id"]    # same key = charged once
    after = client.get("/api/me", headers=h).json()["sweeps"]["balances"]
    assert after["gc"] - before["gc"] == 6000000


# ---- defects found by the end-to-end audit (tools/e2e_audit.py) -------------------------------------------------------
def test_underage_and_impossible_birth_dates_never_create_an_account(sweeps_client):
    c, P = sweeps_client
    for i, dob in enumerate(("2012-06-01", "2999-01-01", "not-a-date")):
        r = c.post("/api/signup", json={"username": f"kid{i}x", "password": "correct-horse-1", "name": "K", "dob": dob, "state": "TX"})
        assert r.status_code in (403, 422), (dob, r.text)
    assert P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0] == 0          # no account, no sign-up bonus
    assert P.wallet.trial_balance() == 0


def test_late_free_entry_code_cannot_be_credited(sweeps_client):
    c, P = sweeps_client
    r = signup(c)
    h = {"Authorization": "Bearer " + r.json()["token"]}
    fin = staff_headers(c, "finance", "fin9")
    code = c.post("/api/amoe", headers=h).json()
    P.clock.advance(days=P.sweeps.settings()["amoe"]["code_valid_days"] + 1)
    fin = staff_headers(c, "finance", "fin9")
    assert c.post(f"/api/backoffice/amoe/{code['request_id']}/review", json={"approve": True, "note": "scan 18"}, headers=fin).status_code == 409
    assert c.post(f"/api/backoffice/amoe/{code['request_id']}/review", json={"approve": False, "note": "late"}, headers=fin).status_code == 200


def test_only_an_admin_can_release_a_redemption_held_by_an_aml_case(sweeps_client):
    c, P = sweeps_client
    r = signup(c)
    pid = r.json()["player"]["player_id"]
    with P.wallet.atomic():
        P.coins.issue(pid, "SC", 10_00, key="held-test", txn_type="reward", counts_toward_playthrough=False)
    P.players.open_case(pid, "test", "x")
    h = {"Authorization": "Bearer " + r.json()["token"]}
    rid = c.post("/api/redeem", json={"amount": 5_00, "idempotency_key": "hh"}, headers=h).json()["redemption_id"]
    fin, adm = staff_headers(c, "finance", "fin8"), staff_headers(c, "admin", "adm8")
    assert c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=fin).status_code == 403
    assert len(P.players.open_cases(pid)) == 1
    assert c.post(f"/api/backoffice/redemptions/{rid}/review", json={"approve": True}, headers=adm).status_code == 200
    # releasing the redemption does not close the AML case (audit FM-007); it stays open until an admin resolves it
    assert P.conn.execute("SELECT status FROM aml_cases").fetchone()[0] == "open"
    cid = P.players.open_cases(pid)[0]["case_id"]
    assert c.post(f"/api/backoffice/aml-cases/{cid}/resolve", json={"outcome": "cleared", "note": "reviewed"}, headers=adm).status_code == 200
    assert P.conn.execute("SELECT status FROM aml_cases").fetchone()[0] == "cleared_by_adm8"
