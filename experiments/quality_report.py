"""Experiment 2: Real Data Quality & Rejects Audit across Medallion Layers.

Counts rows rejected, missing (NULL), duplicated, or flagged at Bronze, Silver,
and Warehouse layers, reporting counts, percentages, and concrete examples.
"""
from __future__ import annotations

import json
from pathlib import Path
import duckdb


def run_quality_experiment(
    db_path: Path = Path("lakehouse/warehouse/indiafloodlake.duckdb"),
    out_dir: Path = Path("experiments/results"),
) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    with duckdb.connect(str(db_path), read_only=True) as conn:
        checks = conn.execute(
            """
            SELECT check_category, check_name, layer, status, records_checked, issues_found,
                   ROUND(CASE WHEN records_checked > 0 THEN (issues_found * 100.0 / records_checked) ELSE 0 END, 3) AS pct_flagged,
                   details
            FROM data_quality_reports
            ORDER BY issues_found DESC
            """
        ).fetchall()

        longest_gaps = conn.execute(
            """
            SELECT station_id, station_name,
                   SUM(CASE WHEN water_level IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_days,
                   COUNT(*)::INTEGER AS total_days
            FROM gold_daily_river_station
            GROUP BY station_id, station_name
            ORDER BY missing_days DESC
            LIMIT 5
            """
        ).fetchall()

    report = {
        "experiment": "Experiment 2 — Layer-by-Layer Data Quality & Anomaly Audit",
        "quality_breakdown": [
            {
                "category": r[0],
                "check_name": r[1],
                "layer": r[2],
                "status": r[3],
                "records_checked": r[4],
                "issues_found": r[5],
                "pct_flagged": r[6],
                "details": r[7],
            }
            for r in checks
        ],
        "station_gap_examples": [
            {
                "station_id": g[0],
                "station_name": g[1],
                "missing_days_null": g[2],
                "total_days": g[3],
                "missing_pct": round((g[2] * 100.0 / g[3]) if g[3] else 0.0, 2),
            }
            for g in longest_gaps
        ],
    }

    out_file = out_dir / "experiment2_quality_report.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    print(json.dumps(run_quality_experiment(), indent=2))
