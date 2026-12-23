"""Gold: gross gaming revenue (GGR) per day, jurisdiction, game and currency, with gaming tax.

GGR = stakes - payouts. This table is the basis for gaming duty returns, so it is cross-checked
against the ledger: GGR must equal the net movement on the house game_revenue account together with the jackpot pool. Money for a
progressive jackpot is moved from the revenue to the pool, which is owed to the players; stakes less payouts do not see that transfer.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, get_spark, job_args, load_jurisdictions, read_table, write_table


def run(spark: SparkSession, lake_root: str, config_path: str) -> None:
    rounds = read_table(spark, lake_root, "silver", "game_rounds")
    jur = load_jurisdictions(spark, config_path)
    ggr = (
        rounds.groupBy("event_date", "jurisdiction", "game_id", "currency")
        .agg(F.count("*").alias("rounds"), F.countDistinct("player_id").alias("active_players"),
             F.sum("stake").alias("stakes"), F.sum("payout").alias("payouts"))
        .withColumn("ggr", F.col("stakes") - F.col("payouts"))
        .withColumn("actual_rtp", F.round(F.col("payouts") / F.col("stakes"), 4))
        .join(F.broadcast(jur), "jurisdiction", "left")
        .withColumn("gaming_tax", F.floor(F.greatest(F.col("ggr"), F.lit(0)) * F.col("gaming_tax_rate")).cast("long"))
        .drop("jur_currency")
    )

    postings = read_table(spark, lake_root, "silver", "wallet_postings")
    ledger_ggr = (postings.filter("account_kind IN ('game_revenue','jackpot_pool')").agg(F.sum("amount")).first()[0]) or 0
    report_ggr = ggr.agg(F.sum("ggr")).first()[0] or 0
    DQ.check("gold.ggr_daily", "GGR equals ledger movement of game revenue and jackpot pool", ledger_ggr == report_ggr,
             f"ledger={ledger_ggr} report={report_ggr}")
    DQ.check("gold.ggr_daily", "every jurisdiction has a tax rate", ggr.filter("gaming_tax_rate IS NULL").count() == 0)
    write_table(ggr, lake_root, "gold", "ggr_daily", partition_by=["event_date"])


def main() -> None:
    a = job_args(["lake_root", "config_path"])
    run(get_spark("gold_ggr"), a["lake_root"], a["config_path"])


if __name__ == "__main__":
    main()
