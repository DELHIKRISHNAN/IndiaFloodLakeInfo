# IndiaFloodLake — Experiments & Benchmark Methodology

> **Status: Not yet executed.** No benchmark numbers exist in this repository yet. Do not cite any speedup, lag, or anomaly percentages until `make data && make pipeline && make bench` has been executed on real IMD, NWIC basin polygon, and CWC/India-WRIS datasets and the resulting JSON files exist in `experiments/results/`.

## Prerequisites

- Python 3.11 with `make install` completed.
- **Java 17** installed and on `PATH` / `JAVA_HOME` (required by Apache Spark / PySpark in Experiment 1).

## How to Run

```bash
make data        # Download real 2014-2024 IMD rainfall
# Place official NWIC basin_cwc_GeoJSON.zip in data/raw/boundaries/
# Place 3+ downloaded Cauvery India-WRIS CSVs in data/raw/cwc/
make pipeline    # Run boundaries + Bronze -> dbt Silver (ST_Within) -> dbt Gold
make bench       # Run Experiments 1, 2, and 3 into experiments/results/
```

## Hardware & Software Environment (Record Before Reporting)

Run the command below on the machine executing `make bench` and paste the verbatim output here:

```bash
uname -a && lscpu | grep "Model name" && free -h && java -version && python3 --version && python3 -c "import duckdb, pyarrow, pyspark; print('duckdb', duckdb.__version__, 'pyarrow', pyarrow.__version__, 'pyspark', pyspark.__version__)"
```

## Planned Experiments

1. **Experiment 1 (`experiments/bench_formats.py`) — Storage & Query Scaling (DuckDB + Apache Spark)**
   - Exports the dbt Star Schema rainfall dataset (`fact_rainfall_daily` joined with `dim_date`, `dim_grid`, `dim_basin`) to uncompressed CSV, single Parquet, and year-partitioned Parquet, and compares disk size (MB) and 5-run median latency (ms) across **five configurations** (`duckdb` on CSV, single Parquet, partitioned Parquet, DuckDB Star Schema; plus `pyspark` in `local[*]` mode on the same year-partitioned Parquet) on identical queries:
     - `Q1a_basin_monthly_total_all_years`: Basin monthly total rainfall across all years (full scan)
     - `Q1b_basin_monthly_total_single_year`: Basin monthly total rainfall for a single year (partition-pruning test)
     - `Q2_top10_wettest_grid_days`: Top-10 wettest grid-days
     - `Q3_7day_calendar_rolling_max_single_cell`: 7-day calendar `RANGE` rolling maximum for a single grid cell across all years
   - Writes per-engine records with an explicit `"engine"` field (`"duckdb"` or `"pyspark"`) to `experiments/results/experiment1_bench_formats.json` *(pending execution)*.

2. **Experiment 2 (`experiments/quality_report.py`) — Layer-by-Layer Data Quality & Rejects**
   - Audits Bronze rejects (`lakehouse/bronze/rejects/*.parquet`), dbt Silver `NULL` rates, cells excluded outside the India-WRIS basin polygon (`basin_code IS NULL`), missing CWC vertical datums (`datum_missing_flag`), and concrete longest-gap station examples from `fact_river_daily`.
   - Output file: `experiments/results/experiment2_quality_report.json` *(pending execution)*.

3. **Experiment 3 (`experiments/event_analysis.py`) — Flood-Event Antecedent Rainfall vs Peak Stage Lag**
   - Queries `gold_basin_daily_rainfall`, `fact_river_daily`, and `gold_event_rainfall_lag` using true calendar date-offset lags and **strictly complete rolling windows** (`valid_days_in_3d_window = 3` and `valid_days_in_7d_window = 7`), logging the exact count of excluded partial windows alongside correlations and per-event lags.
   - Output file: `experiments/results/experiment3_event_analysis.json` *(pending execution)*.
