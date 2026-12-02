"""Experiment 3: Flood Event Antecedent Rainfall vs Downstream River Peak Lag.

Compares calendar 3-day and 7-day rolling basin rainfall (without zero-imputation
or row-count window stretching) against downstream CWC gauge water-level peaks.
"""
from __future__ import annotations

import json
from pathlib import Path
import duckdb


def run_event_analysis(
    db_path: Path = Path("lakehouse/warehouse/indiafloodlake.duckdb"),
    out_dir: Path = Path("experiments/results"),
) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    with duckdb.connect(str(db_path), read_only=True) as conn:
        lag_rows = conn.execute(
            """
            WITH basin_lag AS (
                SELECT
                    basin_code,
                    full_date,
                    basin_avg_rainfall_mm AS r0,
                    SUM(basin_avg_rainfall_mm) OVER (
                        PARTITION BY basin_code
                        ORDER BY full_date
                        RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
                    ) AS r3d,
                    SUM(basin_avg_rainfall_mm) OVER (
                        PARTITION BY basin_code
                        ORDER BY full_date
                        RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW
                    ) AS r7d,
                    peak_station_water_level AS peak_lvl,
                    LAG(basin_avg_rainfall_mm, 1) OVER (PARTITION BY basin_code ORDER BY full_date) AS r_lag1,
                    LAG(basin_avg_rainfall_mm, 2) OVER (PARTITION BY basin_code ORDER BY full_date) AS r_lag2,
                    LAG(basin_avg_rainfall_mm, 3) OVER (PARTITION BY basin_code ORDER BY full_date) AS r_lag3
                FROM gold_rainfall_river_comparison
            )
            SELECT
                basin_code,
                ROUND(CORR(peak_lvl, r0), 3) AS corr_lag_0d,
                ROUND(CORR(peak_lvl, r_lag1), 3) AS corr_lag_1d,
                ROUND(CORR(peak_lvl, r_lag2), 3) AS corr_lag_2d,
                ROUND(CORR(peak_lvl, r_lag3), 3) AS corr_lag_3d,
                ROUND(CORR(peak_lvl, r3d), 3) AS corr_3d_rolling,
                ROUND(CORR(peak_lvl, r7d), 3) AS corr_7d_rolling
            FROM basin_lag
            GROUP BY basin_code
            ORDER BY basin_code
            """
        ).fetchall()

    report = {
        "experiment": "Experiment 3 — Antecedent Rainfall Window & Peak River Stage Lag Analysis",
        "basin_lag_correlations": [
            {
                "basin_code": r[0],
                "corr_lag_0d": r[1],
                "corr_lag_1d": r[2],
                "corr_lag_2d": r[3],
                "corr_lag_3d": r[4],
                "corr_3d_rolling": r[5],
                "corr_7d_rolling": r[6],
            }
            for r in lag_rows
        ],
    }

    out_file = out_dir / "experiment3_event_analysis.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    print(json.dumps(run_event_analysis(), indent=2))
