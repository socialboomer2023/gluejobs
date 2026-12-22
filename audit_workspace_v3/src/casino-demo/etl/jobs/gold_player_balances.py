"""Gold: player balances derived from the ledger postings (cash, pending withdrawal and, for sweepstakes players, GC / SC).

Customer liability = cash + pending withdrawal + redeemable SC + SC pending redemption. Gold Coins have no cash value and
bonus-locked SC cannot be redeemed, so both are reported but not counted as a liability (audit FM-021).

Used for player-funds protection reporting (customer liabilities) and to cross-check the wallet.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, get_spark, job_args, read_table, write_table


def run(spark: SparkSession, lake_root: str) -> None:
    p = read_table(spark, lake_root, "silver", "wallet_postings").filter("account_owner = 'player'")
    balances = (p.groupBy("player_id", "jurisdiction", "currency")
                .pivot("account_kind", ["cash", "pending_withdrawal", "gc", "sc", "sc_locked", "sc_pending"]).agg(F.sum("amount"))
                .fillna(0)
                .withColumnRenamed("cash", "cash_balance")
                .withColumnRenamed("pending_withdrawal", "pending_withdrawal_balance")
                .withColumnRenamed("gc", "gc_balance")
                .withColumnRenamed("sc", "sc_redeemable_balance")
                .withColumnRenamed("sc_locked", "sc_locked_balance")
                .withColumnRenamed("sc_pending", "sc_pending_redemption_balance")
                .withColumn("customer_liability", F.col("cash_balance") + F.col("pending_withdrawal_balance")
                            + F.col("sc_redeemable_balance") + F.col("sc_pending_redemption_balance")))
    DQ.check("gold.player_balances", "no negative cash balance", balances.filter("cash_balance < 0").count() == 0)
    for col in ("pending_withdrawal_balance", "gc_balance", "sc_redeemable_balance", "sc_locked_balance", "sc_pending_redemption_balance"):
        n = balances.filter(F.col(col) < 0).count()
        DQ.check("gold.player_balances", f"no negative {col.replace('_', ' ')}", n == 0, f"rows={n}")      # FM2-029: the TS2-001 symptom
    write_table(balances, lake_root, "gold", "player_balances")


def main() -> None:
    run(get_spark("gold_player_balances"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
