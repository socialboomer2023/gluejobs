"""Gold: player balances derived from the ledger postings (cash and pending withdrawal).

Used for player-funds protection reporting (customer liabilities) and to cross-check the wallet.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, get_spark, job_args, read_table, write_table


def run(spark: SparkSession, lake_root: str) -> None:
    p = read_table(spark, lake_root, "silver", "wallet_postings").filter("account_owner = 'player'")
    balances = (p.groupBy("player_id", "jurisdiction", "currency")
                .pivot("account_kind", ["cash", "pending_withdrawal"]).agg(F.sum("amount"))
                .fillna(0)
                .withColumnRenamed("cash", "cash_balance")
                .withColumnRenamed("pending_withdrawal", "pending_withdrawal_balance")
                .withColumn("customer_liability", F.col("cash_balance") + F.col("pending_withdrawal_balance")))
    DQ.check("gold.player_balances", "no negative cash balance", balances.filter("cash_balance < 0").count() == 0)
    write_table(balances, lake_root, "gold", "player_balances")


def main() -> None:
    run(get_spark("gold_player_balances"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
