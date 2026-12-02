# IndiaFloodLake — Experiments & Benchmark Methodology

> **Status: Not yet executed.** No benchmark numbers exist in this repository yet. Do not cite any speedup, lag, or anomaly percentages until `make data && make pipeline && make bench` has been executed on real IMD, NWIC basin polygon, and CWC/India-WRIS datasets and the resulting JSON files exist in `experiments/results/`.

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
uname -a && lscpu | grep "Model name" && free -h && python3 --version && python3 -c "import duckdb, pyarrow; print('duckdb', duckdb.__version__, 'pyarrow', pyarrow.__version__)"
```

## Planned Experiments

1. **Experiment 1 (`experiments/bench_formats.py`) — Storage & Query Scaling**
   - Exports the dbt Star Schema rainfall dataset (`fact_rainfall_daily` joined with `dim_date`, `dim_grid`, `dim_basin`) to uncompressed CSV, single Parquet, and year-partitioned Parquet, and compares disk size (MB) and 5-run median latency (ms) against the DuckDB Star Schema on identical queries:
     - `Q1a`: Basin monthly total rainfall across all years (full scan)
     - `Q1b`: Basin monthly total rainfall for a single year (fair partition-pruning test across all 4 layouts)
     - `Q2`: Top-10 wettest grid-days
     - `Q3`: 7-day calendar `RANGE` rolling maximum for a single grid cell across all years
   - Output file: `experiments/results/experiment1_bench_formats.json` *(pending execution)*.

2. **Experiment 2 (`experiments/quality_report.py`) — Layer-by-Layer Data Quality & Rejects**
   - Audits Bronze rejects (`lakehouse/bronze/rejects/*.parquet`), dbt Silver `NULL` rates, cells excluded outside the India-WRIS basin polygon (`basin_code IS NULL`), missing CWC vertical datums (`datum_missing_flag`), and concrete longest-gap station examples from `fact_river_daily`.
   - Output file: `experiments/results/experiment2_quality_report.json` *(pending execution)*.

3. **Experiment 3 (`experiments/event_analysis.py`) — Flood-Event Antecedent Rainfall vs Peak Stage Lag**
   - Queries `gold_basin_daily_rainfall`, `fact_river_daily`, and `gold_event_rainfall_lag` using true calendar date-offset lags and **strictly complete rolling windows** (`valid_days_in_3d_window = 3` and `valid_days_in_7d_window = 7`), logging the exact count of excluded partial windows alongside correlations and per-event lags.
   - Output file: `experiments/results/experiment3_event_analysis.json` *(pending execution)*.
