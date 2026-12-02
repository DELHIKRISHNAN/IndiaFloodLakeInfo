"""Experiment 1: Storage & Query Scaling Benchmark.

Compares disk footprint (MB) and 5-run median query latency (ms) across four storage layouts
built directly from the dbt Star Schema (`fact_rainfall_daily`, `dim_date`, `dim_grid`, `dim_basin`):
  1. Uncompressed CSV
  2. Single Apache Parquet file
  3. Year-partitioned Parquet (Hive partitioning)
  4. DuckDB Star Schema

All four layouts execute identical SQL semantics for every query:
  - Q1a: Basin monthly total rainfall across all years (full scan)
  - Q1b: Basin monthly total rainfall for a single year (partition-pruning test)
  - Q2: Top-10 wettest grid-days
  - Q3: 7-day calendar rolling maximum rainfall for a single grid cell across all years
"""
from __future__ import annotations

import json
from pathlib import Path
import platform
import statistics
import time
import duckdb


def dir_size_mb(path: Path) -> float:
    if path.is_file():
        return round(path.stat().st_size / (1024 * 1024), 3)
    return round(sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) / (1024 * 1024), 3)


def time_query(conn: duckdb.DuckDBPyConnection, sql: str, runs: int = 5) -> float:
    times_ms: list[float] = []
    for _ in range(runs):
        t0 = time.perf_counter()
        conn.execute(sql).fetchall()
        times_ms.append((time.perf_counter() - t0) * 1000.0)
    return round(statistics.median(times_ms), 2)


def run_benchmark(
    db_path: Path = Path("lakehouse/warehouse/indiafloodlake.duckdb"),
    out_dir: Path = Path("experiments/results"),
    runs: int = 5,
) -> dict:
    if not db_path.exists():
        raise FileNotFoundError(f"DuckDB warehouse not found at {db_path}. Run `make pipeline` first.")

    out_dir.mkdir(parents=True, exist_ok=True)
    work_dir = out_dir / "_bench_tmp"
    work_dir.mkdir(parents=True, exist_ok=True)

    mem = duckdb.connect(":memory:")
    mem.execute(f"ATTACH '{db_path.resolve()}' AS wh (READ_ONLY)")

    # Build a flat rainfall dataset from the dbt Star Schema for fair cross-format export
    flat_sql = """
        SELECT
            d.full_date,
            d.year,
            d.month,
            f.grid_key,
            g.latitude,
            g.longitude,
            b.basin_code,
            f.rainfall_mm
        FROM wh.fact_rainfall_daily f
        INNER JOIN wh.dim_date d ON f.date_key = d.date_key
        INNER JOIN wh.dim_grid g ON f.grid_key = g.grid_key
        LEFT JOIN wh.dim_basin b ON f.basin_key = b.basin_key
    """

    row_count = int(mem.execute("SELECT COUNT(*) FROM wh.fact_rainfall_daily").fetchone()[0])
    if row_count == 0:
        mem.close()
        raise ValueError("wh.fact_rainfall_daily has 0 rows. Run `make data && make pipeline` before benchmarking.")

    latest_year = int(
        mem.execute(
            "SELECT MAX(d.year) FROM wh.fact_rainfall_daily f INNER JOIN wh.dim_date d ON f.date_key = d.date_key"
        ).fetchone()[0]
    )
    sample_grid_row = mem.execute(
        """
        SELECT COALESCE(
            (SELECT MIN(grid_key) FROM wh.dim_grid WHERE basin_code = 'CAUVERY'),
            (SELECT MIN(grid_key) FROM wh.dim_grid)
        )
        """
    ).fetchone()
    sample_grid_key = int(sample_grid_row[0])

    csv_path = work_dir / "rainfall.csv"
    pq_path = work_dir / "rainfall.parquet"
    part_dir = work_dir / "rainfall_partitioned"
    if part_dir.exists():
        for f in part_dir.rglob("*"):
            if f.is_file():
                f.unlink()

    mem.execute(f"COPY ({flat_sql}) TO '{csv_path}' (HEADER, DELIMITER ',')")
    mem.execute(f"COPY ({flat_sql}) TO '{pq_path}' (FORMAT PARQUET)")
    mem.execute(
        f"COPY ({flat_sql}) TO '{part_dir}' (FORMAT PARQUET, PARTITION_BY (year), OVERWRITE_OR_IGNORE)"
    )

    queries = {
        "Q1a_basin_monthly_total_all_years": {
            "csv": f"SELECT basin_code, year, month, SUM(rainfall_mm) FROM read_csv_auto('{csv_path}') WHERE basin_code IS NOT NULL GROUP BY 1,2,3",
            "parquet": f"SELECT basin_code, year, month, SUM(rainfall_mm) FROM read_parquet('{pq_path}') WHERE basin_code IS NOT NULL GROUP BY 1,2,3",
            "partitioned_parquet": f"SELECT basin_code, year, month, SUM(rainfall_mm) FROM read_parquet('{part_dir}/year=*/*.parquet', hive_partitioning=true) WHERE basin_code IS NOT NULL GROUP BY 1,2,3",
            "duckdb_star_schema": """
                SELECT b.basin_code, d.year, d.month, SUM(f.rainfall_mm)
                FROM wh.fact_rainfall_daily f
                INNER JOIN wh.dim_date d ON f.date_key = d.date_key
                INNER JOIN wh.dim_basin b ON f.basin_key = b.basin_key
                GROUP BY 1,2,3
            """,
        },
        "Q1b_basin_monthly_total_single_year": {
            "csv": f"SELECT basin_code, year, month, SUM(rainfall_mm) FROM read_csv_auto('{csv_path}') WHERE basin_code IS NOT NULL AND year = {latest_year} GROUP BY 1,2,3",
            "parquet": f"SELECT basin_code, year, month, SUM(rainfall_mm) FROM read_parquet('{pq_path}') WHERE basin_code IS NOT NULL AND year = {latest_year} GROUP BY 1,2,3",
            "partitioned_parquet": f"SELECT basin_code, year, month, SUM(rainfall_mm) FROM read_parquet('{part_dir}/year=*/*.parquet', hive_partitioning=true) WHERE basin_code IS NOT NULL AND year = {latest_year} GROUP BY 1,2,3",
            "duckdb_star_schema": f"""
                SELECT b.basin_code, d.year, d.month, SUM(f.rainfall_mm)
                FROM wh.fact_rainfall_daily f
                INNER JOIN wh.dim_date d ON f.date_key = d.date_key
                INNER JOIN wh.dim_basin b ON f.basin_key = b.basin_key
                WHERE d.year = {latest_year}
                GROUP BY 1,2,3
            """,
        },
        "Q2_top10_wettest_grid_days": {
            "csv": f"SELECT full_date, latitude, longitude, basin_code, rainfall_mm FROM read_csv_auto('{csv_path}') WHERE rainfall_mm IS NOT NULL ORDER BY rainfall_mm DESC LIMIT 10",
            "parquet": f"SELECT full_date, latitude, longitude, basin_code, rainfall_mm FROM read_parquet('{pq_path}') WHERE rainfall_mm IS NOT NULL ORDER BY rainfall_mm DESC LIMIT 10",
            "partitioned_parquet": f"SELECT full_date, latitude, longitude, basin_code, rainfall_mm FROM read_parquet('{part_dir}/year=*/*.parquet', hive_partitioning=true) WHERE rainfall_mm IS NOT NULL ORDER BY rainfall_mm DESC LIMIT 10",
            "duckdb_star_schema": """
                SELECT d.full_date, g.latitude, g.longitude, g.basin_code, f.rainfall_mm
                FROM wh.fact_rainfall_daily f
                INNER JOIN wh.dim_date d ON f.date_key = d.date_key
                INNER JOIN wh.dim_grid g ON f.grid_key = g.grid_key
                WHERE f.rainfall_mm IS NOT NULL
                ORDER BY f.rainfall_mm DESC LIMIT 10
            """,
        },
        "Q3_7day_calendar_rolling_max_single_cell": {
            "csv": f"""
                SELECT full_date,
                       MAX(rainfall_mm) OVER (ORDER BY CAST(full_date AS DATE) RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW)
                FROM read_csv_auto('{csv_path}')
                WHERE grid_key = {sample_grid_key}
            """,
            "parquet": f"""
                SELECT full_date,
                       MAX(rainfall_mm) OVER (ORDER BY CAST(full_date AS DATE) RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW)
                FROM read_parquet('{pq_path}')
                WHERE grid_key = {sample_grid_key}
            """,
            "partitioned_parquet": f"""
                SELECT full_date,
                       MAX(rainfall_mm) OVER (ORDER BY CAST(full_date AS DATE) RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW)
                FROM read_parquet('{part_dir}/year=*/*.parquet', hive_partitioning=true)
                WHERE grid_key = {sample_grid_key}
            """,
            "duckdb_star_schema": f"""
                SELECT d.full_date,
                       MAX(f.rainfall_mm) OVER (ORDER BY d.full_date RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW)
                FROM wh.fact_rainfall_daily f
                INNER JOIN wh.dim_date d ON f.date_key = d.date_key
                WHERE f.grid_key = {sample_grid_key}
            """,
        },
    }

    timings: dict[str, dict[str, float]] = {}
    for qname, layouts in queries.items():
        timings[qname] = {layout: time_query(mem, sql, runs=runs) for layout, sql in layouts.items()}

    sizes_mb = {
        "csv": dir_size_mb(csv_path),
        "parquet": dir_size_mb(pq_path),
        "partitioned_parquet": dir_size_mb(part_dir),
        "duckdb_warehouse": dir_size_mb(db_path),
    }

    report = {
        "experiment": "Experiment 1 — Storage & Query Scaling Benchmark",
        "rows_benchmarked": row_count,
        "single_year_filter_used": latest_year,
        "sample_grid_key_used": sample_grid_key,
        "iterations_per_query": runs,
        "environment": {
            "python": platform.python_version(),
            "duckdb": duckdb.__version__,
            "platform": platform.platform(),
        },
        "storage_mb": sizes_mb,
        "median_latency_ms": timings,
    }

    out_file = out_dir / "experiment1_bench_formats.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    mem.close()
    return report


if __name__ == "__main__":
    print(json.dumps(run_benchmark(), indent=2))
