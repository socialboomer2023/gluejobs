"""Gold: AML features and batch scenarios per player.

Real-time rules in the payment service catch single events (large deposit, low wagering before
withdrawal). These batch scenarios catch patterns across time that one event cannot show.
"""
from __future__ import annotations

from pyspark.sql import SparkSession, Window
from pyspark.sql import functions as F

from etl.common import get_spark, job_args, read_table, write_table

LOW_WAGERING_MIN = 20_00        # below 20.00 paid in, little play means nothing
RAPID_DEPOSITS_24H = 5          # count of deposits inside any 24 hour window
STRUCTURING_BAND = (0.8, 1.0)   # deposits sitting just under the large-deposit threshold


def run(spark: SparkSession, lake_root: str, config_path: str) -> None:
    import json
    from pathlib import Path

    cfg = {k: v for k, v in json.loads(Path(config_path).read_text()).items() if not k.startswith("_")}
    thresholds = spark.createDataFrame([(k, int(v["aml_large_deposit_threshold"])) for k, v in cfg.items()],
                                       "jurisdiction string, large_threshold long")

    pay = read_table(spark, lake_root, "silver", "payments")
    deps = pay.filter("direction = 'deposit' AND status = 'completed'")
    wdrs = pay.filter("direction = 'withdrawal'")
    rounds = read_table(spark, lake_root, "silver", "game_rounds")
    players = read_table(spark, lake_root, "silver", "players").select("player_id", "jurisdiction")

    w24 = (Window.partitionBy("player_id").orderBy(F.col("requested_ts").cast("long"))
           .rangeBetween(-86400, 0))
    dep_feats = (
        deps.join(F.broadcast(thresholds), "jurisdiction")
        .withColumn("deposits_in_24h", F.count("*").over(w24))
        .withColumn("near_threshold", (F.col("amount") >= F.col("large_threshold") * STRUCTURING_BAND[0]) &
                    (F.col("amount") < F.col("large_threshold")))
        .groupBy("player_id")
        .agg(F.sum("amount").alias("deposits_total"), F.count("*").alias("deposit_count"),
             F.max("amount").alias("max_single_deposit"), F.max("deposits_in_24h").alias("max_deposits_in_24h"),
             F.sum(F.col("near_threshold").cast("int")).alias("near_threshold_deposits"),
             F.max(F.col("amount") >= F.col("large_threshold")).alias("had_large_deposit"),
             # when the finding was last fed: staff see it again only after something new (audit EV4-010)
             F.max(F.when(F.col("deposits_in_24h") >= RAPID_DEPOSITS_24H, F.col("requested_ts"))).alias("rapid_last"),
             F.max(F.when(F.col("near_threshold"), F.col("requested_ts"))).alias("structuring_last"),
             F.max(F.when(F.col("amount") >= F.col("large_threshold"), F.col("requested_ts"))).alias("large_last"),
             F.max("requested_ts").alias("deposit_last"))
    )
    wdr_feats = wdrs.groupBy("player_id").agg(
        F.max("requested_ts").alias("withdrawal_last"),
        F.sum(F.when(F.col("status") == "paid", F.col("amount")).otherwise(0)).alias("withdrawals_paid"),
        F.sum(F.when(F.col("status").isin("held", "rejected"), 1).otherwise(0)).alias("withdrawals_held_or_rejected"))
    # Wagering is compared with money paid in. A Sweeps Coin is worth a dollar and counts; Gold Coins have no value and would hide
    # a player from the low-wagering flag (audit FM-030, FM3-050).
    wager = (rounds.filter("currency <> 'GC'")
             .groupBy("player_id").agg(F.sum("stake").alias("wagered"), F.sum("payout").alias("won")))

    feats = (
        players.join(dep_feats, "player_id", "left").join(wdr_feats, "player_id", "left")
        .join(wager, "player_id", "left")
        .fillna(0, ["deposits_total", "deposit_count", "max_single_deposit", "max_deposits_in_24h",
                    "near_threshold_deposits", "withdrawals_paid", "withdrawals_held_or_rejected", "wagered", "won"])
        .fillna(False, ["had_large_deposit"])
        .withColumn("wager_to_deposit_ratio",
                    F.when(F.col("deposits_total") > 0, F.round(F.col("wagered") / F.col("deposits_total"), 3)))
        .withColumn("flag_rapid_deposits", F.col("max_deposits_in_24h") >= RAPID_DEPOSITS_24H)
        .withColumn("flag_structuring", F.col("near_threshold_deposits") >= 3)
        .withColumn("flag_low_wagering", (F.col("deposits_total") > 0) & (F.col("wager_to_deposit_ratio") < 1) &
                    (F.col("deposits_total") >= LOW_WAGERING_MIN) &
                    (F.col("withdrawals_held_or_rejected") + F.col("withdrawals_paid") > 0))
        .withColumn("flag_large_deposit", F.col("had_large_deposit"))
    )
    stamp = lambda c: F.date_format(c, "yyyy-MM-dd'T'HH:mm:ss.SSSSSS")
    feats = (feats.withColumn("rapid_deposits_at", stamp("rapid_last")).withColumn("structuring_at", stamp("structuring_last"))
             .withColumn("large_deposit_at", stamp("large_last")).withColumn("low_wagering_at", stamp(F.greatest("deposit_last", "withdrawal_last")))
             .drop("rapid_last", "structuring_last", "large_last", "deposit_last", "withdrawal_last"))
    flags = ["flag_rapid_deposits", "flag_structuring", "flag_low_wagering", "flag_large_deposit"]
    feats = feats.withColumn("aml_risk_score", sum(F.col(f).cast("int") for f in flags)) \
                 .withColumn("aml_alert", F.col("aml_risk_score") >= 1)
    write_table(feats, lake_root, "gold", "aml_features")


def main() -> None:
    a = job_args(["lake_root", "config_path"])
    run(get_spark("gold_aml_features"), a["lake_root"], a["config_path"])


if __name__ == "__main__":
    main()
