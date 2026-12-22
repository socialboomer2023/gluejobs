from h import *
def test_val_001_vip_tier_raises_the_redemption_cap_so_50_packages_fit_in_a_day(tmp_path):
    P = plat(tmp_path); P.sweeps.set_setting("signup_bonus", {"gc": 100, "sc": 0}); pid = sw(P); lim0 = P.sweeps.limits(pid)["daily"]
    for i in range(50): P.sweeps.purchase(pid, "p9999", "tok_visa", "US", f"b{i}")
    raises("deposit_limit_exceeded", P.sweeps.purchase, pid, "p199", "tok_visa", "US", "x")
    while not P.sweeps.overview(pid)["playthrough"]["met"]: P.games.play_game(pid, "roulette", 100_00, {"bets": [{"type": "red", "amount": 50_00}, {"type": "black", "amount": 50_00}]}, "US", coin="SC")
    ov = P.sweeps.overview(pid); red = ov["balances"]["sc_redeemable"]; print("limit before", lim0/100, "after 5,250 SC played:", ov["vip"]["name"], ov["limits"]["daily"]/100, "weekly", ov["limits"]["weekly"]/100, "| redeemable", red/100)
    assert lim0 == 3000_00 and ov["limits"]["daily"] == 7000_00; r = P.sweeps.redeem(pid, red, "US", "r"); P.sweeps.review_redemption("fin", r["redemption_id"], True); assert P.sweeps.get_redemption(r["redemption_id"])["status"] == "paid" and P.players.open_cases(pid) == []
