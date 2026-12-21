"""Silver: player dimension (current state) plus RG and AML event tables.

Production would keep the player dimension as SCD Type 2; the demo keeps current state.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, bronze_topic, get_spark, job_args, payload, write_table


def run(spark: SparkSession, lake_root: str) -> None:
    reg = payload(bronze_topic(spark, lake_root, "player.registered"),
                  "player_id string, jurisdiction string, country string, currency string, birth_year int")
    kyc = payload(bronze_topic(spark, lake_root, "player.kyc_result"),
                  "player_id string, status string, reason string").select(
        "player_id", F.col("status").alias("kyc_status"), F.col("reason").alias("kyc_reason"))
    excl = payload(bronze_topic(spark, lake_root, "rg.self_excluded"),
                   "player_id string, jurisdiction string, days int, until string")
    limits = payload(bronze_topic(spark, lake_root, "rg.limit_changed"),
                     "player_id string, jurisdiction string, old_limit long, new_limit long, direction string, "
                     "effective_at string")

    players = (
        reg.select("player_id", "jurisdiction", "country", "currency", "birth_year",
                   F.col("event_ts").alias("registered_ts"), F.col("event_date").alias("registered_date"))
        .join(kyc, "player_id", "left")
        .join(excl.groupBy("player_id").agg(F.max(F.to_timestamp("until")).alias("self_excluded_until")),
              "player_id", "left")
        .join(limits.filter("direction = 'increase'").groupBy("player_id")
              .agg(F.count("*").alias("limit_increase_requests")), "player_id", "left")
        .fillna({"limit_increase_requests": 0})
    )
    DQ.check("silver.players", "player_id unique",
             players.count() == players.select("player_id").distinct().count())
    DQ.check("silver.players", "every player has a KYC result", players.filter("kyc_status IS NULL").count() == 0)

    write_table(players, lake_root, "silver", "players")
    write_table(excl, lake_root, "silver", "rg_self_exclusions")
    write_table(limits, lake_root, "silver", "rg_limit_changes")


def main() -> None:
    run(get_spark("silver_players"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
