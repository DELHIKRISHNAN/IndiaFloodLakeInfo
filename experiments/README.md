# IndiaFloodLake — Experiments & Benchmark Methodology

> **Status: Not yet executed.** No benchmark numbers exist in this repository yet. Do not cite any speedup, lag, or anomaly percentages until `make data && make pipeline && make bench` has been executed on real IMD and CWC/India-WRIS datasets and the resulting JSON files exist in `experiments/results/`.

## How to Run

```bash
make data
make pipeline
make bench
```

## Hardware & Software Environment (Record Before Reporting)

Run the command below on the machine executing `make bench` and paste the verbatim output here:

```bash
uname -a && lscpu | grep "Model name" && free -h && python3 --version && python3 -c "import duckdb, pyarrow; print('duckdb', duckdb.__version__, 'pyarrow', pyarrow.__version__)"
```

## Planned Experiments

1. **Experiment 1 (`experiments/bench_formats.py`) — Storage & Query Scaling**
   - Compares disk footprint (MB) and 5-run median latency across uncompressed CSV, single Parquet, year-partitioned Parquet, and the DuckDB Star Schema for:
     - `Q1`: Basin monthly total rainfall
     - `Q2`: Top-10 wettest grid-days
     - `Q3`: 7-day rolling maximum for a single grid cell across all years
   - Output file: `experiments/results/experiment1_bench_formats.json` *(pending execution)*.

2. **Experiment 2 (`experiments/quality_report.py`) — Layer-by-Layer Data Quality & Rejects**
   - Counts rejected and flagged records by category (missing `NULL` counts, duplicates, out-of-bounds coordinates, negative discharge, missing metadata/datum, sensor gaps).
   - Output file: `experiments/results/experiment2_quality_report.json` *(pending execution)*.

3. **Experiment 3 (`experiments/event_analysis.py`) — Flood-Event Antecedent Rainfall vs Peak Stage Lag**
   - Compares true calendar 3-day and 7-day rolling basin rainfall (without zero-imputation) against downstream CWC gauge peaks to measure lag in days.
   - Output file: `experiments/results/experiment3_event_analysis.json` *(pending execution)*.
