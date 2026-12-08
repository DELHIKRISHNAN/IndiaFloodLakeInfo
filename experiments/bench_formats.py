"""Experiment 1: Storage & Query Scaling Benchmark (DuckDB + Apache Spark).

Compares disk footprint (MB) and 5-run median query latency (ms) across five configurations
built directly from the dbt Star Schema (`fact_rainfall_daily`, `dim_date`, `dim_grid`, `dim_basin`):
  1. DuckDB over uncompressed CSV (`csv`)
  2. DuckDB over a single Apache Parquet file (`parquet`)
  3. DuckDB over year-partitioned Parquet (`partitioned_parquet`)
  4. DuckDB over the DuckDB Star Schema (`duckdb_star_schema`)
  5. Apache Spark / PySpark (`local[*]`) over the same year-partitioned Parquet (`pyspark_partitioned_parquet`)

All five engines/layouts execute identical SQL semantics for every query:
  - Q1a: Basin monthly total rainfall across all years (full scan)
  - Q1b: Basin monthly total rainfall for a single year (partition-pruning test)
  - Q2: Top-10 wettest grid-days
  - Q3: 7-day calendar rolling maximum rainfall for a single grid cell across all years

Note: PySpark requires Java 17 installed and available on PATH / JAVA_HOME.
"""
from __future__ import annotations

import json
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import time
import duckdb


def dir_size_mb(path: Path) -> float:
    if path.is_file():
        return round(path.stat().st_size / (1024 * 1024), 3)
    return round(sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) / (1024 * 1024), 3)


def time_duckdb_query(conn: duckdb.DuckDBPyConnection, sql: str, runs: int = 5) -> float:
    times_ms: list[float] = []
    for _ in range(runs):
        t0 = time.perf_counter()
        conn.execute(sql).fetchall()
        times_ms.append((time.perf_counter() - t0) * 1000.0)
    return round(statistics.median(times_ms), 2)


def ensure_java_installed() -> str:
    """Verify Java is installed (required by PySpark) and return the version banner."""
    java_bin = shutil.which("java")
    if not java_bin:
        raise RuntimeError(
            "Java runtime not found on PATH. Apache Spark (PySpark) requires Java 17. "
            "Please install Java 17 (e.g., `sudo apt install openjdk-17-jdk` on Ubuntu/Debian "
            "or `brew install openjdk@17` on macOS), set JAVA_HOME, and re-run `experiments/bench_formats.py`."
        )
    try:
        proc = subprocess.run(
            [java_bin, "-version"],
            capture_output=True,
            text=True,
            check=True,
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        raise RuntimeError(
            "Found `java` on PATH but failed to execute `java -version`. "
            "Please install Java 17 and verify JAVA_HOME before running PySpark benchmarks."
        ) from exc

    banner = (proc.stderr or proc.stdout).strip().splitlines()
    return banner[0] if banner else "unknown"


def time_spark_query(spark, sql: str, runs: int = 5) -> float:
    times_ms: list[float] = []
    for _ in range(runs):
        t0 = time.perf_counter()
        spark.sql(sql).collect()
        times_ms.append((time.perf_counter() - t0) * 1000.0)
    return round(statistics.median(times_ms), 2)


def run_pyspark_queries(
    part_dir: Path,
    latest_year: int,
    sample_grid_key: int,
    runs: int = 5,
) -> tuple[dict[str, float], str, float]:
    """Run Q1a, Q1b, Q2, and Q3 on year-partitioned Parquet using PySpark in local[*] mode."""
    ensure_java_installed()
    try:
        import pyspark
        from pyspark.sql import SparkSession
    except ImportError as exc:
        raise RuntimeError(
            "PySpark is not installed. Run `make install` (or `pip install pyspark>=3.5.0`) "
            "with Java 17 installed before running Experiment 1."
        ) from exc

    t_init = time.perf_counter()
    spark = (
        SparkSession.builder
        .appName("IndiaFloodLake-Experiment1")
        .master("local[*]")
        .config("spark.ui.enabled", "false")
        .getOrCreate()
    )
    spark_init_ms = round((time.perf_counter() - t_init) * 1000.0, 2)

    try:
        df = spark.read.parquet(str(part_dir.resolve()))
        df.createOrReplaceTempView("rainfall_partitioned")

        spark_queries = {
            "Q1a_basin_monthly_total_all_years": """
                SELECT basin_code, year, month, SUM(rainfall_mm)
                FROM rainfall_partitioned
                WHERE basin_code IS NOT NULL
                GROUP BY basin_code, year, month
            """,
            "Q1b_basin_monthly_total_single_year": f"""
                SELECT basin_code, year, month, SUM(rainfall_mm)
                FROM rainfall_partitioned
                WHERE basin_code IS NOT NULL AND year = {latest_year}
                GROUP BY basin_code, year, month
            """,
            "Q2_top10_wettest_grid_days": """
                SELECT full_date, latitude, longitude, basin_code, rainfall_mm
                FROM rainfall_partitioned
                WHERE rainfall_mm IS NOT NULL
                ORDER BY rainfall_mm DESC
                LIMIT 10
            """,
            "Q3_7day_calendar_rolling_max_single_cell": f"""
                SELECT full_date,
                       MAX(rainfall_mm) OVER (
                           ORDER BY unix_date(CAST(full_date AS DATE))
                           RANGE BETWEEN 6 PRECEDING AND CURRENT ROW
                       ) AS rolling_7d_max_mm
                FROM rainfall_partitioned
                WHERE grid_key = {sample_grid_key}
            """,
        }

        spark_timings = {
            qname: time_spark_query(spark, sql, runs=runs)
            for qname, sql in spark_queries.items()
        }
        return spark_timings, pyspark.__version__, spark_init_ms
    finally:
        spark.stop()


def run_benchmark(
    db_path: Path = Path("lakehouse/warehouse/indiafloodlake.duckdb"),
    out_dir: Path = Path("experiments/results"),
    runs: int = 5,
    skip_spark: bool = False,
    skip_spark_reason: str = "skipped by --skip-spark",
) -> dict:
    if not db_path.exists():
        raise FileNotFoundError(f"DuckDB warehouse not found at {db_path}. Run `make pipeline` first.")

    # Fail fast if Java 17 is missing before exporting large benchmark files
    java_version = None if skip_spark else ensure_java_installed()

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

    duckdb_queries = {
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
    results_by_engine: list[dict[str, object]] = []

    for qname, layouts in duckdb_queries.items():
        timings[qname] = {}
        for layout, sql in layouts.items():
            median_ms = time_duckdb_query(mem, sql, runs=runs)
            timings[qname][layout] = median_ms
            results_by_engine.append(
                {
                    "engine": "duckdb",
                    "layout": layout,
                    "query": qname,
                    "median_latency_ms": median_ms,
                }
            )

    mem.close()

    # Fifth engine: Apache Spark (PySpark local[*]) over the same year-partitioned Parquet files
    if skip_spark:
        # Not measured: never fill in or estimate Spark numbers.
        spark_timings, pyspark_version, spark_init_ms = {}, None, None
    else:
        spark_timings, pyspark_version, spark_init_ms = run_pyspark_queries(
            part_dir=part_dir,
            latest_year=latest_year,
            sample_grid_key=sample_grid_key,
            runs=runs,
        )
    for qname, median_ms in spark_timings.items():
        timings[qname]["pyspark_partitioned_parquet"] = median_ms
        results_by_engine.append(
            {
                "engine": "pyspark",
                "layout": "pyspark_partitioned_parquet",
                "query": qname,
                "median_latency_ms": median_ms,
            }
        )

    sizes_mb = {
        "csv": dir_size_mb(csv_path),
        "parquet": dir_size_mb(pq_path),
        "partitioned_parquet": dir_size_mb(part_dir),
        "duckdb_warehouse": dir_size_mb(db_path),
    }

    report = {
        "experiment": "Experiment 1 — Storage & Query Scaling Benchmark (DuckDB + PySpark)",
        "rows_benchmarked": row_count,
        "single_year_filter_used": latest_year,
        "sample_grid_key_used": sample_grid_key,
        "iterations_per_query": runs,
        "engines": [
            {"engine": "duckdb", "version": duckdb.__version__},
            {
                "engine": "pyspark",
                "version": pyspark_version,
                "master": "local[*]",
                "spark_session_init_ms": spark_init_ms,
                "measured": not skip_spark,
                "not_measured_reason": skip_spark_reason if skip_spark else None,
            },
        ],
        "environment": {
            "python": platform.python_version(),
            "duckdb": duckdb.__version__,
            "pyspark": pyspark_version,
            "java": java_version,
            "platform": platform.platform(),
        },
        "storage_mb": sizes_mb,
        "median_latency_ms": timings,
        "results_by_engine": results_by_engine,
    }

    out_file = out_dir / "experiment1_bench_formats.json"
    out_file.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Experiment 1: storage & query benchmark")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--skip-spark", action="store_true",
                        help="Benchmark DuckDB layouts only; PySpark is recorded as not measured")
    parser.add_argument("--skip-spark-reason", default="skipped by --skip-spark")
    args = parser.parse_args()
    print(json.dumps(run_benchmark(runs=args.runs, skip_spark=args.skip_spark,
                                   skip_spark_reason=args.skip_spark_reason), indent=2))
