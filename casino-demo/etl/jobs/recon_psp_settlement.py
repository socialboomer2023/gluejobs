"""Finance reconciliation: PSP settlement files vs. payments in the ledger.

Break types: missing_at_psp (we moved money, PSP has no record; may be settlement lag), missing_in_ledger (PSP moved
money we have no record of), duplicate_at_psp (two PSP records for one payment), direction_mismatch, currency_mismatch,
amount_mismatch. Everything except missing_at_psp is a critical failure. Breaks go to a finance queue; the report must be empty to close the day.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, get_spark, job_args, read_table, write_table


MONEY_CHECK = "recon.psp_money_breaks"


def run(spark: SparkSession, lake_root: str) -> None:
    ours = (read_table(spark, lake_root, "silver", "payments")
            .filter(F.col("status").isin("completed", "paid"))
            .select("payment_id", "player_id", "jurisdiction", "direction", "requested_date", F.col("amount").alias("ledger_amount"),
                    F.col("currency").alias("ledger_currency"), "psp_reference"))
    # one row per merchant reference and direction; a re-delivered identical row (same psp_reference) is not a duplicate payment,
    # two DIFFERENT psp_references for one merchant reference are (audit FM-016)
    psp = (read_table(spark, lake_root, "bronze", "psp_settlement")
           .dropDuplicates(["psp_reference"])
           .groupBy(F.col("merchant_ref").alias("payment_id"), F.col("direction").alias("psp_direction"))
           .agg(F.count("*").alias("psp_records"), F.sum("amount_minor").alias("psp_amount"),
                F.first("currency").alias("psp_currency"), F.first("psp_reference").alias("psp_ref_settled"),
                F.min("settlement_date").alias("settlement_date")))
    joined = ours.join(psp, "payment_id", "full_outer")
    breaks = (joined.withColumn(
        "break_type",
        F.when(F.col("psp_amount").isNull(), "missing_at_psp")
        .when(F.col("ledger_amount").isNull(), "missing_in_ledger")
        .when(F.col("psp_records") > 1, "duplicate_at_psp")
        .when(F.col("psp_direction") != F.col("direction"), "direction_mismatch")
        .when(F.col("psp_currency") != F.col("ledger_currency"), "currency_mismatch")
        .when(F.col("psp_amount") != F.col("ledger_amount"), "amount_mismatch"))
        .filter("break_type IS NOT NULL"))
    n = breaks.count()
    by_type = {r["break_type"]: r["n"] for r in breaks.groupBy("break_type").agg(F.count("*").alias("n")).collect()}
    # A PSP record we cannot explain, a duplicate payout/charge, or a wrong amount/currency/direction means money is wrong:
    # critical (fails the run). A record not yet in the PSP file may only be settlement lag: warning.
    serious = sum(v for k, v in by_type.items() if k != "missing_at_psp")
    DQ.check("recon.psp_breaks", "no reconciliation breaks", n == 0, f"breaks={by_type}", severity="warning")
    DQ.check(MONEY_CHECK, "no duplicate, unknown, or mismatched PSP movements", serious == 0,
             f"serious_breaks={ {k: v for k, v in by_type.items() if k != 'missing_at_psp'} }", severity="critical")
    write_table(breaks, lake_root, "gold", "recon_psp_breaks")
    write_table(joined.withColumn("matched", F.col("psp_amount") == F.col("ledger_amount")),
                lake_root, "gold", "recon_psp_matches")


def main() -> None:
    run(get_spark("recon_psp_settlement"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
