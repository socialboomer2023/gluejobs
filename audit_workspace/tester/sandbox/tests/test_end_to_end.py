"""End-to-end: simulate 3 days of traffic through the API, run the full PySpark pipeline,
then prove the lake agrees with the operational systems and every compliance scenario surfaced.
"""
import csv
from pathlib import Path

import pytest
from pyspark.sql import functions as F

from etl.run_pipeline import run_all
from simulator.simulate import simulate

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(scope="module")
def world(tmp_path_factory, spark):
    data_dir = tmp_path_factory.mktemp("casino")
    log = simulate(data_dir, seed=42, players_per_jurisdiction=10, days=3)
    lake = str(data_dir / "lake")
    dq = run_all(spark, lake, str(ROOT / "config" / "jurisdictions.json"), verbose=False)
    gold = lambda t: spark.read.parquet(f"{lake}/gold/{t}")
    silver = lambda t: spark.read.parquet(f"{lake}/silver/{t}")
    return {"log": log, "p": log["platform"], "lake": lake, "dq": dq, "gold": gold, "silver": silver,
            "persona": log["personas"], "expect": log["expect"]}


# ---- operational side ------------------------------------------------------------

def test_ledger_is_balanced_and_untampered(world):
    assert world["expect"]["ledger_health"] == {"trial_balance": 0, "broken_chains": []}


def test_api_enforced_every_block(world):
    e = world["expect"]
    assert e["blocked_deposit_status"] == [403, 403]       # underage + sanctioned
    assert e["geo_block_status"] == 403
    assert e["limit_block_status"] == 403
    assert e["limit_still_blocked_status"] == 403          # increase still cooling off
    assert e["limit_after_cooloff_status"] == 201
    assert e["excluded_bet_status"] == 403
    assert e["declined_status"] == 402
    assert e["large_depositor_withdrawal_initial"] == "held"
    assert e["large_depositor_withdrawal_final"] == "paid"


# ---- pipeline quality --------------------------------------------------------------

def test_all_critical_data_quality_rules_pass(world):
    failed = [r for r in world["dq"] if not r["passed"] and r["severity"] == "critical"]
    assert failed == []


def test_duplicate_deliveries_are_removed_in_silver(world, spark):
    bronze = spark.read.parquet(f"{world['lake']}/bronze/events").filter("topic = 'game.round'")
    assert bronze.count() > bronze.select("event_id").distinct().count()   # redeliveries landed in bronze
    rounds = world["silver"]("game_rounds")
    assert rounds.count() == rounds.select("round_id").distinct().count()
    n_db = world["p"].conn.execute("SELECT COUNT(*) FROM transactions WHERE txn_type='bet'").fetchone()[0]
    assert rounds.count() == n_db


# ---- lake agrees with the operational systems ---------------------------------

def test_lake_balances_equal_wallet_balances(world):
    w = world["p"].wallet
    rows = world["gold"]("player_balances").collect()
    assert rows
    for r in rows:
        assert r.cash_balance == w.player_balance(r.player_id), r.player_id
        assert r.pending_withdrawal_balance == w.balance(f"player:{r.player_id}:pending_withdrawal")


def test_ggr_equals_house_game_revenue(world):
    w = world["p"].wallet
    house = sum(w.balance(f"house:game_revenue:{c}") for c in ("EUR", "USD"))
    assert world["gold"]("ggr_daily").agg(F.sum("ggr")).first()[0] == house


def test_retried_deposit_counted_once(world):
    r = world["expect"]["retried_deposit"]
    n = (world["silver"]("payments")
         .filter((F.col("player_id") == r["player_id"]) & (F.col("amount") == r["amount"])).count())
    assert n == 1


# ---- compliance outcomes visible to analysts and regulators --------------------

def test_structurer_raises_aml_alert(world):
    row = world["gold"]("aml_features").filter(F.col("player_id") == world["persona"]["structurer"]).first()
    assert row.flag_rapid_deposits and row.flag_structuring and row.flag_low_wagering
    assert row.aml_risk_score >= 3


def test_large_depositor_flagged(world):
    row = world["gold"]("aml_features").filter(F.col("player_id") == world["persona"]["large_depositor"]).first()
    assert row.flag_large_deposit


def test_loss_chaser_raises_rg_alert_every_day(world):
    rg = world["gold"]("rg_features").filter(F.col("player_id") == world["persona"]["loss_chaser"])
    assert rg.count() == 3
    assert rg.filter("rg_alert AND m_night_play AND m_stake_escalation").count() == 3


def test_regular_players_mostly_not_alerted(world):
    regulars = world["persona"]["regulars"]
    rg = world["gold"]("rg_features").filter(F.col("player_id").isin(regulars) & F.col("rg_alert"))
    assert rg.select("player_id").distinct().count() <= len(regulars) * 0.1


def test_psp_reconciliation_finds_the_injected_break_only(world):
    breaks = world["gold"]("recon_psp_breaks").collect()
    assert [(b.payment_id, b.break_type) for b in breaks] == [(world["expect"]["recon_break_payment_id"], "missing_at_psp")]


def test_regulatory_report_per_jurisdiction(world):
    rep = world["gold"]("regulatory_daily")
    totals = {r.jurisdiction: r for r in rep.groupBy("jurisdiction").agg(
        F.sum("kyc_rejections").alias("kyc"), F.sum("underage_rejections").alias("underage"),
        F.sum("self_exclusions").alias("excl"), F.sum("ggr").alias("ggr")).collect()}
    assert totals["JUR-A"].kyc == 1 and totals["JUR-A"].excl == 1      # sanctioned + self-excluder
    assert totals["JUR-B"].underage == 1
    for jur in ("JUR-A", "JUR-B"):
        files = list((Path(world["lake"]) / "gold" / "regulator_exports" / jur).glob("*.csv"))
        assert len(files) == 1
        with files[0].open() as fh:
            assert len(list(csv.DictReader(fh))) == 3   # one row per day
