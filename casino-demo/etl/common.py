"""Shared helpers for every ETL job.

Each job exposes `run(spark, lake_root)` for local runs and tests, and `main()` which reads Glue
job arguments, so the same file deploys unchanged as an AWS Glue PySpark job.

Local                         -> AWS target
<lake_root>/landing           -> s3://<lake-bucket>/landing (MSK S3 sink, PSP SFTP drop)
<lake_root>/<layer>/<table>   -> Iceberg table glue_catalog.<layer>.<table>
Parquet files                 -> Iceberg (ACID MERGE, time travel, row-level deletes)
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F
from pyspark.sql.types import StructType

TABLE_FORMAT = os.environ.get("CASINO_TABLE_FORMAT", "parquet")  # "iceberg" on Glue


def get_spark(app_name: str = "casino-etl") -> SparkSession:
    try:  # Running inside AWS Glue
        from awsglue.context import GlueContext  # type: ignore
        from pyspark.context import SparkContext

        return GlueContext(SparkContext.getOrCreate()).spark_session
    except ImportError:
        # Make Spark's Python workers use this same interpreter (on Windows "python3" usually does not exist).
        os.environ.setdefault("PYSPARK_PYTHON", sys.executable)
        os.environ.setdefault("PYSPARK_DRIVER_PYTHON", sys.executable)
        return (
            SparkSession.builder.appName(app_name)
            .master(os.environ.get("SPARK_MASTER", "local[2]"))
            .config("spark.sql.shuffle.partitions", "4")
            .config("spark.sql.session.timeZone", "UTC")
            .config("spark.sql.sources.partitionOverwriteMode", "dynamic")
            .config("spark.ui.enabled", "false")
            .getOrCreate()
        )


def job_args(names: list[str]) -> dict:
    """Glue passes --name value pairs; getResolvedOptions parses them on Glue, argparse locally."""
    try:
        from awsglue.utils import getResolvedOptions  # type: ignore

        return getResolvedOptions(sys.argv, names)
    except ImportError:
        import argparse

        ap = argparse.ArgumentParser()
        for n in names:
            ap.add_argument(f"--{n}", required=True)
        return vars(ap.parse_args())


def table_path(lake_root: str | Path, layer: str, table: str) -> str:
    return str(Path(lake_root) / layer / table)


def read_table(spark: SparkSession, lake_root, layer: str, table: str) -> DataFrame:
    if TABLE_FORMAT == "iceberg":
        return spark.table(f"glue_catalog.{layer}.{table}")
    path = Path(table_path(lake_root, layer, table))
    if path.is_dir() and any(path.rglob("*.parquet")):
        return spark.read.parquet(str(path))
    # Spark writes no file at all for an empty partitioned table and then cannot read it back: use the columns noted at the write (FM3-045)
    schema = _schema_file(lake_root, layer, table)
    if schema.exists():
        return spark.createDataFrame([], StructType.fromJson(json.loads(schema.read_text())))
    return spark.read.parquet(str(path))


def _schema_file(lake_root, layer: str, table: str) -> Path:
    return Path(lake_root) / layer / "_schemas" / f"{table}.json"


def write_table(df: DataFrame, lake_root, layer: str, table: str, partition_by: list[str] | None = None,
                mode: str = "overwrite") -> None:
    if TABLE_FORMAT == "iceberg":
        writer = df.writeTo(f"glue_catalog.{layer}.{table}")
        writer.overwritePartitions() if partition_by else writer.createOrReplace()
        return
    schema = _schema_file(lake_root, layer, table)
    schema.parent.mkdir(parents=True, exist_ok=True)
    schema.write_text(df.schema.json())
    w = df.write.mode(mode)
    if partition_by:
        w = w.partitionBy(*partition_by)
    w.parquet(table_path(lake_root, layer, table))


def payload(df: DataFrame, schema: str) -> DataFrame:
    """Parse bronze payload_json with an explicit DDL schema (schema-on-read, enforced at silver)."""
    return df.withColumn("p", F.from_json("payload_json", schema)).select(
        "event_id", "event_ts", "event_date", "p.*"
    )


def load_jurisdictions(spark: SparkSession, config_path: str | Path) -> DataFrame:
    data = json.loads(Path(config_path).read_text())
    rows = [(k, v["currency"], float(v["gaming_tax_rate"])) for k, v in data.items() if not k.startswith("_")]
    return spark.createDataFrame(rows, "jurisdiction string, jur_currency string, gaming_tax_rate double")


# ---- data quality -------------------------------------------------------------
# Locally: simple assertions recorded to gold/dq_results. On Glue: the same rules as DQDL
# (e.g. `ColumnValues "amount" != 0`, `CustomSql "select sum(amount) ..." = 0`) via EvaluateDataQuality.

class DQ:
    results: list[dict] = []

    @classmethod
    def check(cls, table: str, rule: str, passed: bool, detail: str = "", severity: str = "critical") -> bool:
        cls.results.append({"table": table, "rule": rule, "passed": bool(passed), "detail": str(detail),
                            "severity": severity})
        return passed

    @classmethod
    def reset(cls) -> None:
        cls.results = []

    @classmethod
    def failures(cls, severity: str = "critical") -> list[dict]:
        return [r for r in cls.results if not r["passed"] and r["severity"] == severity]


def without_lost(df: DataFrame, spark: SparkSession, lake_root, field: str, col: str) -> DataFrame:
    """Leave out what a restore from a backup removed from the books: the event files still have it, the ledger does not. The server lists it
    in `ledger.restored` events. Payments are kept: they really happened, and are booked again after asking the provider."""
    lost = payload(bronze_topic(spark, lake_root, "ledger.restored"), "txn_ids array<string>, round_ids array<string>")
    return df.join(lost.select(F.explode(field).alias(col)).distinct(), col, "left_anti")


def bronze_topic(spark: SparkSession, lake_root, topic: str) -> DataFrame:
    """Bronze events for one topic, deduplicated on event_id (MSK delivery is at-least-once)."""
    return (read_table(spark, lake_root, "bronze", "events")
            .filter(F.col("topic") == topic)
            .dropDuplicates(["event_id"]))
