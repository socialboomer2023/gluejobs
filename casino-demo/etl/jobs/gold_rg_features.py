"""Gold: responsible gaming (RG) markers per player per day, and a simple rule-based risk score.

Markers follow common industry indicators: night-time play, stake escalation (chasing losses),
hitting deposit limits, asking for limit increases, and deposit frequency. A production system
replaces the weights with a trained model; the features stay the same.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import get_spark, job_args, read_table, write_table

WEIGHTS = {"night_play": 1, "stake_escalation": 2, "limit_hits": 2, "limit_increase": 1, "frequent_deposits": 1,
           "heavy_loss": 1}
ALERT_SCORE = 3


def run(spark: SparkSession, lake_root: str) -> None:
    # Gold Coins have no value: counting them made every stake look like an escalation and every loss heavy (audit FM3-050)
    rounds = read_table(spark, lake_root, "silver", "game_rounds").filter("currency <> 'GC'")
    pay = read_table(spark, lake_root, "silver", "payments").filter("direction = 'deposit'")
    blocks = read_table(spark, lake_root, "silver", "payment_blocks")
    limits = read_table(spark, lake_root, "silver", "rg_limit_changes")

    play = (rounds.groupBy("player_id", "jurisdiction", "event_date")
            .agg(F.count("*").alias("rounds"), F.sum("stake").alias("stakes"),
                 (F.sum("stake") - F.sum("payout")).alias("net_loss"),
                 F.avg(F.when(F.col("event_hour") < 6, 1).otherwise(0)).alias("night_share"),
                 F.min_by("stake", "event_ts").alias("first_stake"), F.max("stake").alias("max_stake")))
    deps = (pay.groupBy("player_id", F.col("requested_date").alias("event_date"))
            .agg(F.count("*").alias("deposits"), F.sum("amount").alias("deposited")))
    hits = (blocks.filter("reason = 'deposit_limit'").groupBy("player_id", "event_date")
            .agg(F.count("*").alias("limit_hits")))
    incr = (limits.filter("direction = 'increase'").groupBy("player_id", "event_date")
            .agg(F.count("*").alias("limit_increase_requests")))

    days = (play.select("player_id", "event_date")
            .unionByName(deps.select("player_id", "event_date"))
            .unionByName(hits.select("player_id", "event_date"))
            .unionByName(incr.select("player_id", "event_date")).distinct())
    jur = read_table(spark, lake_root, "silver", "players").select("player_id", F.col("jurisdiction").alias("jur"))
    f = (days.join(play.drop("jurisdiction"), ["player_id", "event_date"], "left")
         .join(deps, ["player_id", "event_date"], "left").join(hits, ["player_id", "event_date"], "left")
         .join(incr, ["player_id", "event_date"], "left").join(jur, "player_id", "left")
         .withColumnRenamed("jur", "jurisdiction")
         .fillna(0))
    f = (f.withColumn("m_night_play", F.col("night_share") >= 0.5)
         .withColumn("m_stake_escalation", (F.col("first_stake") > 0) & (F.col("max_stake") >= 4 * F.col("first_stake")))
         .withColumn("m_limit_hits", F.col("limit_hits") >= 1)
         .withColumn("m_limit_increase", F.col("limit_increase_requests") >= 1)
         .withColumn("m_frequent_deposits", F.col("deposits") >= 4)
         .withColumn("m_heavy_loss", (F.col("deposited") > 0) & (F.col("net_loss") >= 0.9 * F.col("deposited"))))
    f = f.withColumn("rg_risk_score", sum(F.col(f"m_{k}").cast("int") * w for k, w in WEIGHTS.items())) \
         .withColumn("rg_alert", F.col("rg_risk_score") >= ALERT_SCORE)
    write_table(f, lake_root, "gold", "rg_features", partition_by=["event_date"])


def main() -> None:
    run(get_spark("gold_rg_features"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
