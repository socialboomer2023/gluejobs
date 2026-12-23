"""Silver: one row per settled game round."""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, bronze_topic, get_spark, job_args, payload, without_lost, write_table

SCHEMA = """round_id string, player_id string, jurisdiction string, game_id string, currency string,
stake long, payout long, target int, roll double, outcome string, client_seed string, nonce long,
server_seed_hash string, status string"""


def run(spark: SparkSession, lake_root: str) -> None:
    rounds = (payload(bronze_topic(spark, lake_root, "game.round"), SCHEMA)
              .dropDuplicates(["round_id"]))
    rounds = (without_lost(rounds, spark, lake_root, "round_ids", "round_id")
              .withColumn("event_hour", F.hour("event_ts")))
    DQ.check("silver.game_rounds", "stake is positive", rounds.filter("stake <= 0").count() == 0)
    DQ.check("silver.game_rounds", "payout is not negative", rounds.filter("payout < 0").count() == 0)
    DQ.check("silver.game_rounds", "winning rounds rolled under target",
             rounds.filter("payout > 0 AND roll >= target").count() == 0)
    write_table(rounds, lake_root, "silver", "game_rounds", partition_by=["event_date"])


def main() -> None:
    run(get_spark("silver_games"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
