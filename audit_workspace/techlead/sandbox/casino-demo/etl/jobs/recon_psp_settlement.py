"""Finance reconciliation: PSP settlement files vs. payments in the ledger.

Break types: missing_at_psp (we moved money, PSP has no record), missing_in_ledger (PSP moved money we
have no record of), amount_mismatch. Breaks go to a finance queue; the report must be empty to close the day.
"""
from __future__ import annotations

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, get_spark, job_args, read_table, write_table


def run(spark: SparkSession, lake_root: str) -> None:
    ours = (read_table(spark, lake_root, "silver", "payments")
            .filter(F.col("status").isin("completed", "paid"))
            .select("payment_id", "player_id", "jurisdiction", "direction", F.col("amount").alias("ledger_amount"),
                    "currency", "psp_reference"))
    psp = (read_table(spark, lake_root, "bronze", "psp_settlement")
           .dropDuplicates(["psp_reference"])
           .select(F.col("merchant_ref").alias("payment_id"), F.col("amount_minor").alias("psp_amount"),
                   F.col("psp_reference").alias("psp_ref_settled"), "settlement_date"))
    joined = ours.join(psp, "payment_id", "full_outer")
    breaks = (joined.withColumn("break_type",
                                F.when(F.col("psp_amount").isNull(), "missing_at_psp")
                                .when(F.col("ledger_amount").isNull(), "missing_in_ledger")
                                .when(F.col("psp_amount") != F.col("ledger_amount"), "amount_mismatch"))
              .filter("break_type IS NOT NULL"))
    n = breaks.count()
    DQ.check("recon.psp_breaks", "no reconciliation breaks", n == 0, f"breaks={n}", severity="warning")
    write_table(breaks, lake_root, "gold", "recon_psp_breaks")
    write_table(joined.withColumn("matched", F.col("psp_amount") == F.col("ledger_amount")),
                lake_root, "gold", "recon_psp_matches")


def main() -> None:
    run(get_spark("recon_psp_settlement"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
