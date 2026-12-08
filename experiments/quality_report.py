"""Experiment 2: Layer-by-Layer Data Quality & Rejects Audit.

Directly audits Bronze rejects (`lakehouse/bronze/rejects/*.parquet`), dbt Silver tables
(`stg_rainfall_daily`, `stg_river_daily`), and dbt Gold Star Schema tables
(`fact_rainfall_daily`, `fact_river_daily`, `dim_station`, `dim_grid`), reporting counts,
percentages, unassigned polygon cells, missing datums, and concrete station gap examples.
"""
from __future__ import annotations

import json
from pathlib import Path
import duckdb


def _count_rejects(conn: duckdb.DuckDBPyConnection, glob_pattern: str) -> list[dict]:
    files = list(Path(".").glob(glob_pattern))
    if not files:
        return []
    rows = conn.execute(
        f"""
        SELECT reject_reason, COUNT(*)::BIGINT AS cnt
        FROM read_parquet('{glob_pattern}', union_by_name = true)
        GROUP BY reject_reason
        ORDER BY cnt DESC
        """
    ).fetchall()
    return [{"reject_reason": r[0], "row_count": int(r[1])} for r in rows]


def run_quality_experiment(
    db_path: Path = Path("lakehouse/warehouse/indiafloodlake.duckdb"),
    out_dir: Path = Path("experiments/results"),
) -> dict:
    if not db_path.exists():
        raise FileNotFoundError(f"DuckDB warehouse not found at {db_path}. Run `make pipeline` first.")

    out_dir.mkdir(parents=True, exist_ok=True)
    with duckdb.connect(str(db_path), read_only=True) as conn:
        imd_rejects = _count_rejects(conn, "lakehouse/bronze/rejects/imd_rejects_*.parquet")
        cwc_rejects = _count_rejects(conn, "lakehouse/bronze/rejects/cwc_rejects*.parquet")

        rain_stats = conn.execute(
            """
            SELECT
                COUNT(*)::BIGINT AS total_silver_rows,
                SUM(CASE WHEN rainfall_mm IS NULL THEN 1 ELSE 0 END)::BIGINT AS null_rainfall_rows,
                SUM(CASE WHEN basin_code IS NULL THEN 1 ELSE 0 END)::BIGINT AS outside_polygon_rows,
                COUNT(DISTINCT (latitude, longitude))::BIGINT AS distinct_land_cells,
                COUNT(DISTINCT CASE WHEN basin_code IS NOT NULL THEN (latitude, longitude) END)::BIGINT AS cells_inside_polygon
            FROM stg_rainfall_daily
            """
        ).fetchone()

        river_stats = conn.execute(
            """
            SELECT
                COUNT(*)::BIGINT AS total_silver_rows,
                SUM(CASE WHEN water_level_m IS NULL THEN 1 ELSE 0 END)::BIGINT AS null_water_level_rows,
                SUM(CASE WHEN discharge_cumecs IS NULL THEN 1 ELSE 0 END)::BIGINT AS null_discharge_rows,
                SUM(CASE WHEN datum_missing_flag THEN 1 ELSE 0 END)::BIGINT AS missing_datum_rows,
                SUM(CASE WHEN metadata_incomplete_flag THEN 1 ELSE 0 END)::BIGINT AS incomplete_metadata_rows,
                SUM(CASE WHEN qc_flag = 'OUT_OF_RANGE' THEN 1 ELSE 0 END)::BIGINT AS qc_out_of_range_rows
            FROM stg_river_daily
            """
        ).fetchone()

        station_gaps = conn.execute(
            """
            SELECT
                s.station_id,
                s.station_name,
                s.basin_code,
                s.reference_datum,
                COUNT(*)::INTEGER AS total_rows,
                SUM(CASE WHEN f.water_level IS NULL THEN 1 ELSE 0 END)::INTEGER AS null_water_level_days,
                SUM(CASE WHEN f.discharge IS NULL THEN 1 ELSE 0 END)::INTEGER AS null_discharge_days,
                MIN(d.full_date)::VARCHAR AS first_obs_date,
                MAX(d.full_date)::VARCHAR AS last_obs_date,
                (DATEDIFF('day', MIN(d.full_date), MAX(d.full_date)) + 1)::INTEGER AS calendar_span_days
            FROM fact_river_daily f
            INNER JOIN dim_station s ON f.station_key = s.station_key
            INNER JOIN dim_date d ON f.date_key = d.date_key
            GROUP BY s.station_id, s.station_name, s.basin_code, s.reference_datum
            ORDER BY (DATEDIFF('day', MIN(d.full_date), MAX(d.full_date)) + 1 - COUNT(f.water_level)) DESC
            LIMIT 10
            """
        ).fetchall()

    rain_total = int(rain_stats[0] or 0)
    river_total = int(river_stats[0] or 0)

    def pct(part: int, total: int) -> float:
        return round((part * 100.0 / total), 3) if total > 0 else 0.0

    report = {
        "experiment": "Experiment 2 — Layer-by-Layer Data Quality & Rejects Audit",
        "bronze_rejects": {
            "imd_rainfall": imd_rejects,
            "cwc_river": cwc_rejects,
        },
        "silver_rainfall_audit": {
            "total_rows": rain_total,
            "null_rainfall_rows": int(rain_stats[1] or 0),
            "null_rainfall_pct": pct(int(rain_stats[1] or 0), rain_total),
            "outside_basin_polygon_rows": int(rain_stats[2] or 0),
            "outside_basin_polygon_pct": pct(int(rain_stats[2] or 0), rain_total),
            "distinct_land_cells": int(rain_stats[3] or 0),
            "cells_inside_basin_polygon": int(rain_stats[4] or 0),
        },
        "silver_river_audit": {
            "total_rows": river_total,
            "null_water_level_rows": int(river_stats[1] or 0),
            "null_water_level_pct": pct(int(river_stats[1] or 0), river_total),
            "null_discharge_rows": int(river_stats[2] or 0),
            "null_discharge_pct": pct(int(river_stats[2] or 0), river_total),
            "missing_datum_rows": int(river_stats[3] or 0),
            "missing_datum_pct": pct(int(river_stats[3] or 0), river_total),
            "incomplete_metadata_rows": int(river_stats[4] or 0),
            "incomplete_metadata_pct": pct(int(river_stats[4] or 0), river_total),
            # Subset of null_water_level_rows: readings received but set NULL by the Silver QC flag
            "qc_out_of_range_rows": int(river_stats[5] or 0),
            "qc_out_of_range_pct": pct(int(river_stats[5] or 0), river_total),
        },
        "station_gap_examples": [
            {
                "station_id": g[0],
                "station_name": g[1],
                "basin_code": g[2],
                "reference_datum": g[3],
                "total_rows_present": g[4],
                "null_water_level_days": g[5],
                "null_discharge_days": g[6],
                "first_obs_date": g[7],
                "last_obs_date": g[8],
                "calendar_span_days": g[9],
                "unreported_calendar_days": max(0, g[9] - (g[4] - g[5])),
            }
            for g in station_gaps
        ],
    }

    out_file = out_dir / "experiment2_quality_report.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    print(json.dumps(run_quality_experiment(), indent=2))
