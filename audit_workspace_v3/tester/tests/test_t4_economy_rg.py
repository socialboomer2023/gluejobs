import json, random, pytest
from datetime import timedelta
from h import *

def play_through(P, pid, need, stake=500):
    while need > 0:
        b = P.coins.balances(pid)["sc"]; s = min(stake, need if need >= 100 else 100, b)
        if s < 100: break
        P.games.play_game(pid, "baccarat", s, {"bet": "banker"}, "US", coin="SC"); need -= s

def test_repro_top_package_is_profitable_for_the_player(tmp_path):
    """$99.99 buys 105 redeemable SC. 1x play-through on baccarat banker (98.94%) costs ~1.1 SC: player keeps ~$3.9 of house money per package."""
    P = plat(tmp_path); P.sweeps.set_setting('signup_bonus', {'gc': 100, 'sc': 0}); n = 600; res = []   # sign-up bonus off, so only the package is measured
    for i in range(n):
        pid = sw(P); P.sweeps.purchase(pid, "p9999", "tok_visa", "US", "a"); play_through(P, pid, 105_00, 100)
        ov = P.sweeps.overview(pid); assert ov["playthrough"]["met"]; red = ov["balances"]["sc_redeemable"]
        res.append(red - 99_99)
    m = sum(res)/n; sd = (sum((x-m)**2 for x in res)/(n-1))**.5
    print(f"mean player profit per $99.99 package: ${m/100:.2f} +- {1.96*sd/n**.5/100:.2f} (95% CI), n={n}; exact expectation 105*0.98942-99.99 = {105*0.98942-99.99:.2f}")
    assert m > 0

def test_repro_banked_playthrough_means_zero_play(tmp_path):
    """Lifetime SC wagered counts for coins bought LATER: once a surplus exists, buy 105 SC for $99.99 and redeem $105 with no play at all."""
    P = plat(tmp_path); pid = sw(P); P.coins.issue(pid, "SC", 100_00, key="seed", txn_type="amoe")
    n = 0
    while P.coins.state(pid)["sc_wagered"] < P.coins.state(pid)["sc_required"] + 1050_00:
        if P.coins.balances(pid)["sc"] < 5_00: P.coins.issue(pid, "SC", 100_00, key=f"s{n}", txn_type="amoe")
        P.games.play_game(pid, "baccarat", 5_00, {"bet": "banker"}, "US", coin="SC"); n += 1
    b0 = P.coins.balances(pid)["sc_redeemable"]
    for i in range(10): P.sweeps.purchase(pid, "p9999", "tok_visa", "US", f"b{i}")
    w = P.coins.state(pid)["sc_wagered"]; r = P.sweeps.redeem(pid, 1050_00, "US", "r"); print("paid $999.90, redeemed $1,050.00 without a single bet:", r["status"]); assert P.coins.state(pid)["sc_wagered"] == w
    P.sweeps.review_redemption("fin", r["redemption_id"], True)
    assert P.players.open_cases(pid) == []

def test_repro_no_realtime_aml_rule_can_fire_in_sweepstakes(tmp_path):
    P = plat(tmp_path); pid = sw(P); thr = P.jurisdictions["US-SWEEPS"]["aml_large_deposit_threshold"]
    assert max(p["price"] for p in P.sweeps.packages()) < thr
    for i in range(50): P.sweeps.purchase(pid, "p9999", "tok_visa", "US", f"b{i}")
    print("spent $4,999.50 in one day in 50 purchases; AML cases:", P.players.open_cases(pid)); assert P.players.open_cases(pid) == []
    n = P.conn.execute("SELECT COUNT(*) FROM outbox").fetchone()[0]
    raises("deposit_limit_exceeded", P.sweeps.purchase, pid, "p9999", "tok_visa", "US", "over")
    assert not list((tmp_path/"lake"/"landing").glob("payment.blocked")), "limit hit is never published for RG monitoring"

def test_repro_self_excluded_person_reregisters_at_once(tmp_path):
    P = plat(tmp_path, sweeps_only=True); c = api(P); _, h, pid = signup(c, name="Jane Roe", dob="1980-05-05")
    c.post("/api/self-exclusion", headers=h, json={"days": 180}); assert c.post("/api/play", headers=h, json={"game_id": "coin-flip", "stake": 100}).status_code == 403
    _, h2, p2 = signup(c, name="Jane Roe", dob="1980-05-05"); r = c.post("/api/play", headers=h2, json={"game_id": "coin-flip", "stake": 100, "coin": "SC"})
    b = c.post("/api/store/purchase", headers=h2, json={"package_id": "p9999", "idempotency_key": "x"}); print("same name+dob, new account: play", r.status_code, "buy", b.status_code); assert r.status_code == 201 and b.status_code == 201
    t = (ROOT_WEB / "index.html").read_text(); assert "you would need a new account to keep playing" in t

def test_repro_suspended_and_sanctioned_no_identity_link(tmp_path):
    P = plat(tmp_path); a = sw(P, name="Bad Actor", dob="1970-01-01"); P.bo_suspend("adm", a, True, "fraud ring"); b = sw(P, name="Bad Actor", dob="1970-01-01")
    P.games.play_game(b, "coin-flip", 100, {}, "US", coin="SC")

def test_repro_self_excluded_can_place_new_wager_by_doubling(tmp_path):
    P = plat(tmp_path)
    for i in range(60):
        pid = cash(P, 100_00); r = P.games.play_game(pid, "blackjack", 10_00, {}, "AA")
        if r["status"] == "open": break
    P.players.self_exclude(pid, 180); b = P.wallet.player_balance(pid)
    r2 = P.games.act(pid, r["round_id"], "double", {}, "AA"); bet = [x["txn_type"] for x in P.conn.execute("SELECT txn_type FROM transactions WHERE ref_id=? ORDER BY rowid", (r["round_id"],))]
    print("ledger after exclusion:", bet, "stake", r2["stake"]); assert bet.count("bet") == 2 and r2["stake"] == 20_00

def test_repro_self_excluded_or_state_blocked_cannot_redeem(tmp_path):
    P = plat(tmp_path); a, b = sw(P), sw(P, state="FL")
    for x in (a, b): P.coins.issue(x, "SC", 500_00, key=k(), txn_type="amoe", counts_toward_playthrough=False)
    P.players.self_exclude(a, 3650); raises("self_excluded", P.sweeps.redeem, a, 500_00, "US", "r")
    P.sweeps.set_setting("blocked_states", P.sweeps.settings()["blocked_states"] + ["FL"]); raises("region_blocked", P.sweeps.redeem, b, 500_00, "US", "r")
    c = cash(P, 100_00); P.players.self_exclude(c, 3650); assert P.payments.request_withdrawal(c, 50_00, "AA", "w")["status"] == "held"   # cash model allows it: inconsistent

def test_repro_expiry_forfeits_a_winning_position_and_suspension_forces_it(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_00); r = P.games.play_game(pid, "gem-mines", 50_00, {"mines": 10}, "AA")
    st = json.loads(P.conn.execute("SELECT state FROM open_rounds").fetchone()[0]); safe = [i for i in range(25) if i not in st["mines"]]
    for cell in safe[:3]: v = P.games.act(pid, r["round_id"], "reveal", {"cell": cell}, "AA")
    worth = v["outcome"]["multiplier"] * 50; P.bo_suspend("adm", pid, True, "routine KYC refresh")
    raises("account_suspended", P.games.act, pid, r["round_id"], "cashout", {}, "AA")
    P.clock.advance(hours=25); q = cash(P, 10_00); P.games.play_game(q, "gem-mines", 1_00, {"mines": 1}, "AA")      # someone else's round start triggers the expiry
    row = dict(P.conn.execute("SELECT * FROM game_rounds WHERE round_id=?", (r["round_id"],)).fetchone()); P.bo_suspend("adm", pid, False, "ok")
    print(f"position was worth {worth:.2f}; settled payout {row['payout']}; balance {P.wallet.player_balance(pid)}"); assert row["payout"] == 0 and P.wallet.player_balance(pid) == 50_00
    t = (ROOT_WEB / "index.html").read_text().lower(); assert "forfeit" not in t and "24 hours to finish" not in t and "abandon" not in t      # not disclosed

def test_repro_one_open_round_blocks_seed_rotation(tmp_path):
    P = Platform(tmp_path, config=Config()); pid = cash(P, 100_00)
    for day in range(5):
        r = P.games.play_game(pid, "gem-mines", 1_00, {"mines": 1}, "AA"); raises("round_in_progress", P.games.rotate_seed); P.clock.advance(hours=25)

def test_repro_vip_and_package_grants_escape_the_hard_cap(tmp_path):
    P = plat(tmp_path); v = P.sweeps.settings()["vip"]; v[0]["weekly_sc"] = 1_000_000_00; P.sweeps.set_setting("vip", v); pid = sw(P)
    r = P.sweeps.claim(pid, "weekly"); print("granted SC", r["sc"]/100); assert r["sc"] == 1_000_000_00
    P.sweeps.set_setting("playthrough_x", 0); assert P.sweeps.overview(pid)["playthrough"]["met"]

def test_repro_amoe_can_be_credited_to_suspended_or_excluded(tmp_path):
    P = plat(tmp_path); pid = sw(P); r = P.sweeps.amoe_request(pid); P.bo_suspend("a", pid, True, "fraud"); P.bo_review_amoe("fin", r["request_id"], True, ""); assert P.coins.balances(pid)["sc_redeemable"] == 5_00

def test_repro_signup_bonus_farm(tmp_path):
    """20 sign-ups/hour/address, no duplicate-person check; the 2 SC 'unredeemable' bonus converts to redeemable SC in a few bets."""
    P = plat(tmp_path); tot = 0; N = 400
    for i in range(N):
        pid = sw(P, name="Same Person")
        while P.coins.balances(pid)["sc_locked"] >= 100: P.games.play_game(pid, "baccarat", 100, {"bet": "banker"}, "US", coin="SC") if P.coins.balances(pid)["sc_locked"] >= 100 else None
        tot += P.coins.balances(pid)["sc_redeemable"]
        assert P.sweeps.overview(pid)["playthrough"]["met"]
    print(f"average redeemable SC per free account: {tot/N/100:.2f}"); assert tot/N > 100

def test_control_locked_bonus_never_redeemable_directly(tmp_path):
    P = plat(tmp_path); pid = sw(P); raises("insufficient_redeemable", P.sweeps.redeem, pid, 1, "US", "r")

def test_repro_profile_hides_coin_ledger(tmp_path):
    P = plat(tmp_path); c = api(P); _, h, pid = signup(c); P.sweeps.purchase(pid, "p999", "tok_visa", "US", "a"); c.post("/api/play", headers=h, json={"game_id": "coin-flip", "stake": 100, "coin": "SC"})
    prof = c.get(f"/api/backoffice/players/{pid}", headers=staff(P)).json(); print("ledger rows shown:", len(prof["ledger"]), "deposits shown:", prof["deposits"]); assert prof["ledger"] == [] and prof["deposits"] == 0
    P.monitor.run_once(); m = P.monitor.state["money"]; print("Money tab:", {x: m[x] for x in ("deposits", "player_liability", "staff_credits", "stakes")}); assert m["deposits"] == 0 and m["player_liability"] == 0
    c.post("/api/play", headers=h, json={"game_id": "coin-flip", "stake": 500_00, "coin": "GC"}); P.monitor.run_once(); assert P.monitor.state["money"]["stakes"] == 501_00   # GC (no value) and SC added together

from pathlib import Path
ROOT_WEB = Path(__file__).resolve().parent.parent / "casino" / "web"
