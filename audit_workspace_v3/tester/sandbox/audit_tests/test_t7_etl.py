import os, pytest, random
from h import *
@pytest.fixture(scope="module")
def gold(tmp_path_factory):
    os.environ.setdefault("SPARK_LOCAL_IP", "127.0.0.1")
    from etl.common import get_spark; from etl.run_pipeline import run_all
    d = tmp_path_factory.mktemp("etl"); P = plat(d, two_person=False)
    a = sw(P); P.sweeps.purchase(a, "p9999", "tok_visa", "US", "x"); need = 105_00
    while not P.sweeps.overview(a)["playthrough"]["met"]:
        if P.coins.balances(a)["sc"] < 500: P.admin_credit(a, 100_00, "topup", coin="SC")
        P.games.play_game(a, "baccarat", 500, {"bet": "banker"}, "US", coin="SC")
    for g in ("coin-flip", "neon-sevens", "lucky-wheel"): P.games.play_game(a, g, 100, {}, "US", coin="SC")
    for _ in range(20): P.games.play_game(a, "coin-flip", 500_00, {}, "US", coin="GC")
    r = P.sweeps.redeem(a, min(P.coins.balances(a)["sc_redeemable"], 20_00), "US", "r"); P.sweeps.review_redemption("f", r["redemption_id"], True)
    P.psp.export_settlement_files(P.lake); sp = get_spark("t"); sp.sparkContext.setLogLevel("ERROR")
    run_all(sp, str(P.lake), str(Path(__file__).resolve().parent.parent/"config"/"jurisdictions.json"), verbose=False)
    yield P, a, lambda t: [x.asDict() for x in sp.read.parquet(str(P.lake/"gold"/t)).collect()]
    sp.stop()
def test_repro_regulator_report_multiplies_active_players(gold):
    P, a, rd = gold; r = rd("regulatory_daily")[0]; print({k_: r[k_] for k_ in ("new_registrations", "active_players", "rounds")}); assert r["new_registrations"] == 1 and r["active_players"] == 4
def test_repro_every_redeeming_sweeps_player_is_flagged_low_wagering(gold):
    P, a, rd = gold; r = rd("aml_features")[0]; print({k_: r[k_] for k_ in ("deposits_total", "wagered", "wager_to_deposit_ratio", "flag_low_wagering", "aml_alert")}, "true SC wagered", P.coins.state(a)["sc_wagered"]); assert r["flag_low_wagering"] and r["wagered"] == 0 and P.sweeps.overview(a)["playthrough"]["met"]
def test_repro_rg_markers_mix_gold_and_sweeps_coins(gold):
    P, a, rd = gold; r = rd("rg_features")[0]; print({k_: r[k_] for k_ in ("first_stake", "max_stake", "m_stake_escalation", "stakes", "net_loss")}); assert r["m_stake_escalation"] and r["max_stake"] == 500_00
