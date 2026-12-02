"""Experiment 3: Flood-Event Antecedent Rainfall vs Downstream River Peak Lag.

Queries dbt Gold marts (`gold_basin_daily_rainfall`, `fact_river_daily`, `dim_station`,
`dim_date`, `gold_event_rainfall_lag`) and enforces strict complete-window semantics:
  - 3-day rolling rainfall correlations use ONLY rows where `valid_days_in_3d_window = 3`.
  - 7-day rolling rainfall correlations use ONLY rows where `valid_days_in_7d_window = 7`.
  - Exact counts of excluded partial windows are reported alongside correlations and per-event lags.
"""
from __future__ import annotations

import json
from pathlib import Path
import duckdb


def run_event_analysis(
    db_path: Path = Path("lakehouse/warehouse/indiafloodlake.duckdb"),
    out_dir: Path = Path("experiments/results"),
) -> dict:
    if not db_path.exists():
        raise FileNotFoundError(f"DuckDB warehouse not found at {db_path}. Run `make pipeline` first.")

    out_dir.mkdir(parents=True, exist_ok=True)
    with duckdb.connect(str(db_path), read_only=True) as conn:
        lag_rows = conn.execute(
            """
            WITH basin_river_daily AS (
                SELECT
                    s.basin_code,
                    d.full_date,
                    MAX(f.water_level) AS peak_station_water_level,
                    AVG(f.water_level) AS mean_station_water_level
                FROM fact_river_daily f
                INNER JOIN dim_station s ON f.station_key = s.station_key
                INNER JOIN dim_date d ON f.date_key = d.date_key
                WHERE s.basin_code IS NOT NULL
                  AND f.water_level IS NOT NULL
                GROUP BY s.basin_code, d.full_date
            ),
            joined AS (
                SELECT
                    r.basin_code,
                    r.full_date,
                    r.basin_mean_rain_mm AS r0,
                    CASE WHEN r.valid_days_in_3d_window = 3 THEN r.rolling_3d_rain_mm ELSE NULL END AS r3d_complete,
                    CASE WHEN r.valid_days_in_7d_window = 7 THEN r.rolling_7d_rain_mm ELSE NULL END AS r7d_complete,
                    r.valid_days_in_3d_window,
                    r.valid_days_in_7d_window,
                    rv.peak_station_water_level AS peak_lvl,
                    -- True calendar 1/2/3-day lagged rainfall via self-join (never row-offset LAG across missing dates)
                    r1.basin_mean_rain_mm AS r_lag1,
                    r2.basin_mean_rain_mm AS r_lag2,
                    r3.basin_mean_rain_mm AS r_lag3
                FROM gold_basin_daily_rainfall r
                INNER JOIN basin_river_daily rv
                    ON r.basin_code = rv.basin_code
                   AND r.full_date = rv.full_date
                LEFT JOIN gold_basin_daily_rainfall r1
                    ON r.basin_code = r1.basin_code
                   AND r1.full_date = r.full_date - INTERVAL 1 DAY
                LEFT JOIN gold_basin_daily_rainfall r2
                    ON r.basin_code = r2.basin_code
                   AND r2.full_date = r.full_date - INTERVAL 2 DAY
                LEFT JOIN gold_basin_daily_rainfall r3
                    ON r.basin_code = r3.basin_code
                   AND r3.full_date = r.full_date - INTERVAL 3 DAY
            )
            SELECT
                basin_code,
                COUNT(*)::INTEGER AS paired_days,
                SUM(CASE WHEN valid_days_in_3d_window < 3 THEN 1 ELSE 0 END)::INTEGER AS partial_3d_windows_excluded,
                SUM(CASE WHEN valid_days_in_7d_window < 7 THEN 1 ELSE 0 END)::INTEGER AS partial_7d_windows_excluded,
                ROUND(CORR(peak_lvl, r0), 3) AS corr_lag_0d,
                ROUND(CORR(peak_lvl, r_lag1), 3) AS corr_lag_1d,
                ROUND(CORR(peak_lvl, r_lag2), 3) AS corr_lag_2d,
                ROUND(CORR(peak_lvl, r_lag3), 3) AS corr_lag_3d,
                ROUND(CORR(peak_lvl, r3d_complete), 3) AS corr_3d_rolling_complete_only,
                ROUND(CORR(peak_lvl, r7d_complete), 3) AS corr_7d_rolling_complete_only
            FROM joined
            GROUP BY basin_code
            ORDER BY basin_code
            """
        ).fetchall()

        event_rows = conn.execute(
            """
            SELECT
                event_id,
                event_name,
                basin_code,
                CAST(start_date AS VARCHAR) AS start_date,
                CAST(end_date AS VARCHAR) AS end_date,
                station_id,
                station_name,
                CAST(peak_3d_rain_date AS VARCHAR) AS peak_3d_rain_date,
                CAST(peak_stage_date AS VARCHAR) AS peak_stage_date,
                rainfall_to_peak_lag_days,
                max_3d_rain_mm,
                max_7d_rain_mm,
                peak_water_level_m,
                peak_discharge_cumecs
            FROM gold_event_rainfall_lag
            ORDER BY start_date DESC, station_id
            """
        ).fetchall()

    report = {
        "experiment": "Experiment 3 — Antecedent Rainfall Window & Peak River Stage Lag Analysis",
        "window_completeness_policy": "Strict complete windows only (valid_days_in_3d_window = 3 and valid_days_in_7d_window = 7); true calendar date-offset lags.",
        "basin_lag_correlations": [
            {
                "basin_code": r[0],
                "paired_days": r[1],
                "partial_3d_windows_excluded": r[2],
                "partial_7d_windows_excluded": r[3],
                "corr_lag_0d": r[4],
                "corr_lag_1d": r[5],
                "corr_lag_2d": r[6],
                "corr_lag_3d": r[7],
                "corr_3d_rolling_complete_only": r[8],
                "corr_7d_rolling_complete_only": r[9],
            }
            for r in lag_rows
        ],
        "verified_flood_event_lags": [
            {
                "event_id": e[0],
                "event_name": e[1],
                "basin_code": e[2],
                "start_date": e[3],
                "end_date": e[4],
                "station_id": e[5],
                "station_name": e[6],
                "peak_3d_rain_date": e[7],
                "peak_stage_date": e[8],
                "rainfall_to_peak_lag_days": e[9],
                "max_3d_rain_mm": e[10],
                "max_7d_rain_mm": e[11],
                "peak_water_level_m": e[12],
                "peak_discharge_cumecs": e[13],
            }
            for e in event_rows
        ],
    }

    out_file = out_dir / "experiment3_event_analysis.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    print(json.dumps(run_event_analysis(), indent=2))
