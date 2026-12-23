"""Silver: latest state of each payment, blocked payment attempts, and AML cases."""
from __future__ import annotations

from pyspark.sql import SparkSession, Window
from pyspark.sql import functions as F

from etl.common import DQ, bronze_topic, get_spark, job_args, payload, read_table, write_table

PAYMENT = """payment_id string, player_id string, jurisdiction string, direction string, amount long,
currency string, status string, psp_reference string"""


def run(spark: SparkSession, lake_root: str) -> None:
    events = (payload(bronze_topic(spark, lake_root, "payment.deposit"), PAYMENT)
              .unionByName(payload(bronze_topic(spark, lake_root, "payment.withdrawal"), PAYMENT))
              .unionByName(payload(bronze_topic(spark, lake_root, "payment.refund"), PAYMENT)))      # refunds, disputes, returned payouts
    # A withdrawal emits one event per status change; keep the latest, and remember when it was requested.
    w = Window.partitionBy("payment_id").orderBy(F.col("event_ts").desc(), F.col("status_rank").desc())
    ranked = events.withColumn("status_rank", F.when(F.col("status").isin("paid", "rejected", "completed"), 2)
                               .when(F.col("status") == "approved", 1).otherwise(0))
    first = events.groupBy("payment_id").agg(F.min("event_ts").alias("requested_ts"))
    payments = (ranked.withColumn("rn", F.row_number().over(w)).filter("rn = 1").drop("rn", "status_rank")
                .join(first, "payment_id")
                .withColumn("requested_date", F.to_date("requested_ts"))
                .withColumn("settled_date", F.to_date("event_ts")))          # the day of the present status, e.g. when it was paid
    DQ.check("silver.payments", "payment_id unique",
             payments.count() == payments.select("payment_id").distinct().count())
    DQ.check("silver.payments", "amount positive", payments.filter("amount <= 0").count() == 0)

    blocked = payload(bronze_topic(spark, lake_root, "payment.blocked"),
                      "player_id string, jurisdiction string, direction string, amount long, reason string")
    cases = payload(bronze_topic(spark, lake_root, "aml.case_opened"),
                    "case_id string, player_id string, jurisdiction string, rule string, detail string")

    write_table(payments, lake_root, "silver", "payments")
    write_table(blocked, lake_root, "silver", "payment_blocks")
    write_table(cases, lake_root, "silver", "aml_cases")


def main() -> None:
    run(get_spark("silver_payments"), job_args(["lake_root"])["lake_root"])


if __name__ == "__main__":
    main()
