"""Bronze: land raw events and PSP settlement files as-is, with lineage columns.

Nothing is dropped or deduplicated here; bronze is the replayable record of what arrived.
Glue: streaming job from MSK, or a batch job over the S3 landing prefix.
"""
from __future__ import annotations

from pathlib import Path

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from etl.common import DQ, get_spark, job_args, write_table

ENVELOPE = "event_id string, topic string, event_ts string, payload string"


def run(spark: SparkSession, lake_root: str) -> None:
    landing = Path(lake_root) / "landing"
    if not landing.is_dir():                      # a mistyped folder must not end in empty reports that look fine
        raise FileNotFoundError(f"No event files at {landing}: is this the right data folder?")
    if any(landing.rglob("*.jsonl")):
        raw = (spark.read.option("recursiveFileLookup", True).option("pathGlobFilter", "*.jsonl")
               .text(str(landing)))  # one JSON event per line
        events = (
            raw.select(F.from_json("value", ENVELOPE).alias("e"), F.input_file_name().alias("source_file"))
            .select(
                "e.event_id", "e.topic", F.to_timestamp("e.event_ts").alias("event_ts"),
                F.col("e.payload").alias("payload_json"), "source_file",
            )
            .withColumn("event_date", F.to_date("event_ts"))
            .withColumn("ingest_ts", F.current_timestamp())
        )
        DQ.check("bronze.events", "event_id is not null", events.filter("event_id IS NULL").count() == 0)
        write_table(events, lake_root, "bronze", "events", partition_by=["topic", "event_date"])
    elif not (Path(lake_root) / "bronze" / "events").exists():         # a casino in which nothing has happened yet
        write_table(spark.createDataFrame([], "event_id string, topic string, event_ts timestamp, payload_json string, source_file string, "
                                              "event_date date, ingest_ts timestamp"),
                    lake_root, "bronze", "events", partition_by=["topic", "event_date"])

    psp_dir = landing / "psp_settlement"
    if not psp_dir.exists():
        psp_dir.mkdir(parents=True)               # no settlement file has arrived yet: an empty table, not a missing one
    if any(psp_dir.rglob("*.csv")):
        psp = (
            spark.read.option("header", True)
            .schema("psp_reference string, merchant_ref string, direction string, amount_minor long, "
                    "currency string, settled_at string, settlement_date date")
            .csv(str(psp_dir))
            .withColumn("source_file", F.input_file_name())
            .withColumn("ingest_ts", F.current_timestamp())
        )
        write_table(psp, lake_root, "bronze", "psp_settlement", partition_by=["settlement_date"])
    else:
        write_table(spark.createDataFrame([], "psp_reference string, merchant_ref string, direction string, amount_minor long, currency string, "
                                              "settled_at string, settlement_date date, source_file string, ingest_ts timestamp"),
                    lake_root, "bronze", "psp_settlement", partition_by=["settlement_date"])


def main() -> None:
    args = job_args(["lake_root"])
    run(get_spark("bronze_ingest"), args["lake_root"])


if __name__ == "__main__":
    main()
