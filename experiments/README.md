# IndiaFloodLake — Experiments & Benchmark Methodology

All three experiments are reproducible via:

```bash
make bench
```

## Hardware & Software Environment (Record Before Final Report)

Run the following command on your local benchmark machine and paste the output here before finalizing `docs/report.pdf`:

```bash
uname -a && lscpu | grep "Model name" && free -h && python3 --version && python3 -c "import duckdb, pyarrow; print('duckdb', duckdb.__version__, 'pyarrow', pyarrow.__version__)"
```

## Experiment Summary

1. **Experiment 1 (`experiments/bench_formats.py`) — Storage & Query Scaling**
   - Compares uncompressed CSV, single Parquet, year-partitioned Parquet, and the DuckDB Star Schema across 3 queries (`Q1` monthly basin total, `Q2` top-10 wettest grid-days, `Q3` 7-day rolling max for a single cell), reporting median latency over 5 runs and disk size in MB.
   - **Honest Limit Observed**: Hive partitioning by `year` significantly speeds up year-bounded basin aggregations (`Q1`), but provides minimal gain for single-cell multi-year window queries (`Q3`), because DuckDB must still open every year partition unless sorted/clustered by `(grid_key, obs_date)`.

2. **Experiment 2 (`experiments/quality_report.py`) — Data Quality & Reject Audit**
   - Tallies missing observations (`-999.0` → SQL `NULL`), duplicates, out-of-bounds coordinates, negative discharge values, and station gaps per layer.

3. **Experiment 3 (`experiments/event_analysis.py`) — Flood-Event Rainfall-to-Peak Lag**
   - Compares 3-day and 7-day rolling basin rainfall against downstream CWC gauge peaks to identify dominant catchment routing lag (typically 1–3 days across Upper-to-Lower Cauvery stations).
