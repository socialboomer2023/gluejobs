"""Runs every job in dependency order (the local stand-in for Step Functions / Airflow).

python -m etl.run_pipeline --lake_root demo-data/lake --config_path config/jurisdictions.json
"""
from __future__ import annotations

import argparse
import json
import time

from etl.common import DQ, get_spark, write_table
from etl.jobs import (bronze_ingest, gold_aml_features, gold_ggr, gold_player_balances, gold_regulatory_report,
                      gold_rg_features, recon_psp_settlement, silver_games, silver_payments, silver_players,
                      silver_wallet)


def run_all(spark, lake_root: str, config_path: str, verbose: bool = True) -> list[dict]:
    DQ.reset()
    steps = [
        ("bronze_ingest", lambda: bronze_ingest.run(spark, lake_root)),
        ("silver_wallet", lambda: silver_wallet.run(spark, lake_root)),
        ("silver_games", lambda: silver_games.run(spark, lake_root)),
        ("silver_players", lambda: silver_players.run(spark, lake_root)),
        ("silver_payments", lambda: silver_payments.run(spark, lake_root)),
        ("gold_ggr", lambda: gold_ggr.run(spark, lake_root, config_path)),
        ("gold_player_balances", lambda: gold_player_balances.run(spark, lake_root)),
        ("gold_aml_features", lambda: gold_aml_features.run(spark, lake_root, config_path)),
        ("gold_rg_features", lambda: gold_rg_features.run(spark, lake_root)),
        ("recon_psp_settlement", lambda: recon_psp_settlement.run(spark, lake_root)),
        ("gold_regulatory_report", lambda: gold_regulatory_report.run(spark, lake_root)),
    ]
    for name, step in steps:
        t = time.time()
        step()
        if verbose:
            print(f"  {name:<24} {time.time() - t:5.1f}s")
        critical = DQ.failures("critical")
        if critical:  # a failed critical rule stops downstream jobs, as Glue DQ would
            raise RuntimeError(f"data quality failure after {name}: {critical}")
    write_table(spark.createDataFrame(DQ.results), lake_root, "gold", "dq_results")
    return DQ.results


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--lake_root", required=True)
    ap.add_argument("--config_path", default="config/jurisdictions.json")
    a = ap.parse_args()
    spark = get_spark("casino-pipeline")
    spark.sparkContext.setLogLevel("ERROR")
    results = run_all(spark, a.lake_root, a.config_path)
    print(json.dumps(results, indent=2))


if __name__ == "__main__":
    main()
