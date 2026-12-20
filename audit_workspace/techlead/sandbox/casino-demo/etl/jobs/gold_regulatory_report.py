"""Gold: daily regulatory summary per jurisdiction, exported as CSV per licence.

Each regulator prescribes its own file format; the demo produces one generic summary that a
per-regulator formatter would map to the official layout.
"""
from __future__ import annotations

from pathlib import Path

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import get_spark, job_args, read_table, write_table


def run(spark: SparkSession, lake_root: str) -> None:
    keys = ["jurisdiction", "report_date"]
    players = read_table(spark, lake_root, "silver", "players")
    reg = players.groupBy("jurisdiction", F.col("registered_date").alias("report_date")).agg(
        F.count("*").alias("new_registrations"),
        F.sum(F.when(F.col("kyc_status") == "rejected", 1).otherwise(0)).alias("kyc_rejections"),
        F.sum(F.when(F.col("kyc_reason") == "underage", 1).otherwise(0)).alias("underage_rejections"))
    # Gold Coins have no cash value, so only real-money and Sweeps Coin play counts towards stakes, payouts and GGR.
    ggr = read_table(spark, lake_root, "gold", "ggr_daily").filter(F.col("currency") != "GC").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(
        F.sum("active_players").alias("active_players"), F.sum("rounds").alias("rounds"),
        F.sum("stakes").alias("stakes"), F.sum("payouts").alias("payouts"), F.sum("ggr").alias("ggr"),
        F.sum("gaming_tax").alias("gaming_tax"))
    pay = read_table(spark, lake_root, "silver", "payments").groupBy(
        "jurisdiction", F.col("requested_date").alias("report_date")).agg(
        F.sum(F.when((F.col("direction") == "deposit") & (F.col("status") == "completed"), F.col("amount"))
              .otherwise(0)).alias("deposits"),
        F.sum(F.when((F.col("direction") == "withdrawal") & (F.col("status") == "paid"), F.col("amount"))
              .otherwise(0)).alias("withdrawals_paid"))
    excl = read_table(spark, lake_root, "silver", "rg_self_exclusions").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(F.count("*").alias("self_exclusions"))
    aml = read_table(spark, lake_root, "silver", "aml_cases").groupBy(
        "jurisdiction", F.col("event_date").alias("report_date")).agg(F.count("*").alias("aml_cases_opened"))

    report = reg
    for df in (ggr, pay, excl, aml):
        report = report.join(df, keys, "full_outer")
    report = report.fillna(0).orderBy(*keys)
    write_table(report, lake_root, "gold", "regulatory_daily")

    out = Path(lake_root) / "gold" / "regulator_exports"
    for row in report.select("jurisdiction").distinct().collect():
        (report.filter(F.col("jurisdiction") == row.jurisdiction).coalesce(1)
         .write.mode("overwrite").option("header", True)
         .csv(str(out / row.jurisdiction)))


def main() -> None:
    run(get_spark("gold_regulatory_report"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
