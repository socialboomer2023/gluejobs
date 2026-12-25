"""Silver: one row per ledger posting, deduplicated and checked for double-entry balance.

Glue/Iceberg: MERGE INTO silver.wallet_postings ON posting key, so replays are idempotent.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, bronze_topic, get_spark, job_args, payload, without_lost, write_table

SCHEMA = """txn_id string, idempotency_key string, txn_type string, ref_id string, player_id string,
jurisdiction string, currency string, created_at string,
postings array<struct<account_id:string, amount:long>>"""


def run(spark: SparkSession, lake_root: str) -> None:
    txns = (payload(bronze_topic(spark, lake_root, "wallet.transaction"), SCHEMA)
            .dropDuplicates(["txn_id"]))  # same txn delivered under two event_ids would still be caught
    txns = without_lost(txns, spark, lake_root, "txn_ids", "txn_id")
    postings = (
        txns.select("txn_id", "idempotency_key", "txn_type", "ref_id", "player_id", "jurisdiction", "currency",
                    F.to_timestamp("created_at").alias("created_ts"), "event_date",
                    F.explode("postings").alias("leg"))
        .select("*", F.col("leg.account_id").alias("account_id"), F.col("leg.amount").alias("amount"))
        .drop("leg")
        .withColumn("account_owner", F.when(F.col("account_id").startswith("player:"), "player").otherwise("house"))
        # player:<id>:<kind>  |  house:<kind>:<currency>
        .withColumn("account_kind", F.when(F.col("account_owner") == "player",
                                           F.element_at(F.split("account_id", ":"), 3))
                    .otherwise(F.element_at(F.split("account_id", ":"), 2)))
    ).cache()

    unbalanced = postings.groupBy("txn_id").agg(F.sum("amount").alias("s")).filter("s != 0").count()
    DQ.check("silver.wallet_postings", "every transaction sums to zero", unbalanced == 0, f"unbalanced={unbalanced}")
    DQ.check("silver.wallet_postings", "no zero-amount legs", postings.filter("amount = 0").count() == 0)
    total = postings.agg(F.sum("amount")).first()[0]
    # The sum of no rows is NULL: fine for a ledger without entries, never for one that has some.
    DQ.check("silver.wallet_postings", "ledger trial balance is zero", total == 0 or (total is None and postings.isEmpty()))

    write_table(postings, lake_root, "silver", "wallet_postings", partition_by=["event_date"])
    postings.unpersist()


def main() -> None:
    run(get_spark("silver_wallet"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
