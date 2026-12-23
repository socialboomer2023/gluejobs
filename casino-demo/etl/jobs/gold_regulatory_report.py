"""Gold: daily regulatory summary per jurisdiction, exported as CSV per licence.

Each regulator prescribes its own file format; the demo produces one generic summary that a
per-regulator formatter would map to the official layout.
"""
from __future__ import annotations

from pathlib import Path

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import get_spark, job_args, load_jurisdictions, read_table, write_table


LAG_DAYS = 3


def run(spark: SparkSession, lake_root: str, config_path: str) -> None:
    keys = ["jurisdiction", "report_date"]
    players = read_table(spark, lake_root, "silver", "players")
    reg = players.groupBy("jurisdiction", F.col("registered_date").alias("report_date")).agg(
        F.count("*").alias("new_registrations"),
        F.sum(F.when(F.col("kyc_status") == "rejected", 1).otherwise(0)).alias("kyc_rejections"),
        F.sum(F.when(F.col("kyc_reason") == "underage", 1).otherwise(0)).alias("underage_rejections"))
    # Gold Coins have no cash value, so only real-money and Sweeps Coin play counts towards stakes, payouts and GGR.
    ggr = read_table(spark, lake_root, "gold", "ggr_daily").filter(F.col("currency") != "GC").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(
        F.sum("rounds").alias("rounds"),
        F.sum("stakes").alias("stakes"), F.sum("payouts").alias("payouts"), F.sum("ggr").alias("ggr"))
    # Each player once per day, however many games they played; tax on the day's total, so a game that lost money counts (FM3-029, FM3-054).
    # How losses are carried forward differs per licence: the tax adviser must confirm the rule.
    active = read_table(spark, lake_root, "silver", "game_rounds").filter(F.col("currency") != "GC").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(F.countDistinct("player_id").alias("active_players"))
    ggr = (ggr.join(active, keys, "left").join(F.broadcast(load_jurisdictions(spark, config_path)), "jurisdiction", "left")
           .withColumn("gaming_tax", F.floor(F.greatest(F.col("ggr"), F.lit(0)) * F.col("gaming_tax_rate")).cast("long"))
           .drop("gaming_tax_rate", "jur_currency"))
    pay = read_table(spark, lake_root, "silver", "payments").groupBy(
        "jurisdiction", F.col("settled_date").alias("report_date")).agg(       # when money moved, not when it was asked for (FM4-020)
        F.sum(F.when((F.col("direction") == "deposit") & (F.col("status") == "completed"), F.col("amount"))
              .otherwise(0)).alias("deposits"),
        F.sum(F.when((F.col("direction") == "withdrawal") & (F.col("status") == "paid"), F.col("amount"))
              .otherwise(0)).alias("withdrawals_paid"),
        F.sum(F.when(F.col("direction") == "refund", F.col("amount")).otherwise(0)).alias("refunds"),
        F.sum(F.when(F.col("direction") == "chargeback", F.col("amount")).when(F.col("direction") == "chargeback_won", -F.col("amount"))
              .otherwise(0)).alias("chargebacks"),
        F.sum(F.when(F.col("direction") == "payout_return", F.col("amount")).otherwise(0)).alias("payouts_returned"))
    excl = read_table(spark, lake_root, "silver", "rg_self_exclusions").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(F.count("*").alias("self_exclusions"))
    aml = read_table(spark, lake_root, "silver", "aml_cases").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(F.count("*").alias("aml_cases_opened"))

    report = reg
    for df in (ggr, pay, excl, aml):
        report = report.join(df, keys, "full_outer")
    # A payment the provider does not list yet may only be on its way. After LAG_DAYS (counted to the newest day in the data) it is an
    # open question, and so is the report (audit EV4-018).
    newest = read_table(spark, lake_root, "silver", "payments").agg(F.max("requested_date")).first()[0]
    serious = read_table(spark, lake_root, "gold", "recon_psp_breaks").filter(
        (F.col("break_type") != "missing_at_psp") | (F.col("requested_date") < F.date_sub(F.lit(newest).cast("date"), LAG_DAYS))).count()
    report = report.fillna(0).withColumn("reconciled", F.lit(serious == 0)).orderBy(*keys)
    write_table(report, lake_root, "gold", "regulatory_daily")

    out = Path(lake_root) / "gold" / "regulator_exports"
    for row in report.select("jurisdiction").distinct().collect():
        (report.filter(F.col("jurisdiction") == row.jurisdiction).coalesce(1)
         .write.mode("overwrite").option("header", True)
         .csv(str(out / row.jurisdiction)))


def main() -> None:
    a = job_args(["lake_root", "config_path"])
    run(get_spark("gold_regulatory_report"), a["lake_root"], a["config_path"])


if __name__ == "__main__":
    main()
