# IndiaFloodLake — Indian Flood and Rainfall Data Lakehouse

[![CI](https://github.com/<OWNER>/IndiaFloodLake/actions/workflows/ci.yml/badge.svg)](https://github.com/<OWNER>/IndiaFloodLake/actions/workflows/ci.yml)

<!-- Replace <OWNER> in the badge URL above with your GitHub username or organisation. -->

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Architecture

```text
+-----------------------------------+      +------------------------------------+
| IMD 0.25-deg Rainfall (.grd/.nc)  |      | CWC / India-WRIS River Gauges (CSV)|
| via imdlib / manual portal export |      | + Official NWIC Basin Polygon (.zip)|
+-----------------+-----------------+      +------------------+-----------------+
                  |                                           |
                  v                                           v
+-------------------------------------------------------------------------------+
| BRONZE LAYER  (lakehouse/bronze/)                                             |
| - Immutable raw archival + audit metadata (ingestion_id, source_file, sha256) |
| - Partitioned Parquet (imd_rain/year=YYYY/part.parquet)                       |
| - Staged India-WRIS / NWIC polygon GeoJSON (boundaries/basins.geojson)        |
| - Rejected rows preserved with reject_reason (bronze/rejects/*.parquet)       |
+---------------------------------------+---------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
| SILVER LAYER  (dbt staging: stg_rainfall_daily, stg_river_daily, stg_events)  |
| - Exact polygon basin join via DuckDB `spatial` (`ST_Within`) — no rectangles |
| - Deduplication, India bounds (6-38N, 68-98E), ocean cell removal             |
| - Missing values (-999.0 / sensor gaps / missing datum) stay strictly NULL    |
| - Units standardized: mm/day, water level (m above datum), discharge (m3/s)   |
+---------------------------------------+---------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
| GOLD LAYER & STAR SCHEMA WAREHOUSE  (dbt marts in DuckDB + Apache Parquet)    |
| - Dimensions: dim_date, dim_basin, dim_grid, dim_station                      |
| - Facts: fact_rainfall_daily (cell x day), fact_river_daily (station x day)   |
| - Summaries: gold_basin_daily_rainfall (complete 3d/7d windows only),         |
|              gold_station_warning_days, gold_event_rainfall_lag               |
+--------------------+------------------------------------+---------------------+
                     |                                    |
                     v                                    v
    +--------------------------------+    +----------------------------------+
    | Read-Only Streamlit Dashboard  |    | HEC-RAS Boundary Export Module   |
    | dashboard/app.py               |    | hecras/export.py                 |
    | Queries dbt Gold marts only    |    | Validated Stage (m), Flow (m3/s) |
    +--------------------------------+    +----------------------------------+
```

### Application Screenshots (`dashboard/app.py`)

> `[PENDING]`: Capture real screenshots from `make dashboard` after running `make data && make pipeline && make bench` on real IMD + NWIC + India-WRIS data, save them in [`docs/screenshots/`](docs/screenshots/README.md), and uncomment the links below.

<!--
![Warehouse Overview](docs/screenshots/dashboard_overview.png)
![Cauvery Basin Rainfall](docs/screenshots/dashboard_rainfall.png)
![CWC River Gauges](docs/screenshots/dashboard_rivers.png)
-->

---

## 3. Data Sources

> **Current Data Status:** No real IMD, India-WRIS CWC, or NWIC basin polygon files are committed in this repository. Raw data is downloaded locally into `data/raw/` (git-ignored) and logged in `data/raw/MANIFEST.csv` when acquired. Unit tests and GitHub Actions CI use tiny **synthetic unit-test fixtures** strictly inside `tests/fixtures/` solely to exercise parser edge cases (`-999.0` → `NULL`, invalid coordinates, duplicates, negative discharge, missing metadata, polygon containment, and URL checks).

| Source | Dataset | Access Mechanism | Licence & Notes |
|---|---|---|---|
| **IMD** ([imdpune.gov.in](https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html)) | 0.25° × 0.25° Daily Gridded Rainfall | Python `imdlib` (`make data`) into `data/raw/imd/` | IMD Pune open gridded rainfall archive. Sentinel `-999.0` represents missing/ocean cells and is mapped strictly to SQL `NULL` (never `0`). |
| **NWIC / India-WRIS** ([nwdp.nwic.gov.in](https://nwdp.nwic.gov.in/)) | Official CWC River Basin Polygons (`basin_cwc_GeoJSON.zip`) | Download from National Water Data Portal into `data/raw/boundaries/` | Staged by `make boundaries` (`ingestion/boundaries.py`) and joined in `stg_rainfall_daily.sql` using DuckDB `spatial` (`ST_Within`). |
| **CWC / India-WRIS** ([indiawris.gov.in](https://indiawris.gov.in/)) | Daily River Water Level & Discharge | Unclassified CWC downloads via India-WRIS portal into `data/raw/cwc/` | Record every downloaded file, exact URL, download date, and observation convention (08:00 IST vs daily mean) in `data/raw/MANIFEST.csv`. Missing datum/state/basin values remain SQL `NULL` and are flagged. |
| **Historical Flood Events** (`ingestion/data/historical_flood_events.csv`) | Verified Indian / Cauvery Flood Events | Manually curated CSV (currently header-only template) | Populate each row only after independently verifying event dates and attaching a specific report or news article URL (`ingestion/events.py` rejects generic homepages). |

---

## 4. Key Results

> All entries below are intentionally `[PENDING]` until `make data && make pipeline && make bench` is executed locally on real IMD + NWIC + India-WRIS data. Fill every field directly from the generated JSON file and key path listed in brackets.

### Experiment 1 — Storage & Query Scaling (DuckDB + Apache Spark)

- **Rows benchmarked**: `[PENDING: from experiments/results/experiment1_bench_formats.json -> rows_benchmarked]`
- **Single-year filter tested**: `[PENDING: from experiments/results/experiment1_bench_formats.json -> single_year_filter_used]`
- **SparkSession init time (ms)**: `[PENDING: from experiments/results/experiment1_bench_formats.json -> engines[1].spark_session_init_ms]`

| Storage Layout / Engine | Disk Size (MB) | Q1a All-Years Monthly (ms) | Q1b Single-Year Monthly (ms) | Q2 Top-10 Wettest (ms) | Q3 7-Day Rolling Max (ms) |
|---|---|---|---|---|---|
| DuckDB — CSV | `[PENDING: from experiments/results/experiment1_bench_formats.json -> storage_mb.csv]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1a_basin_monthly_total_all_years.csv]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1b_basin_monthly_total_single_year.csv]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q2_top10_wettest_grid_days.csv]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q3_7day_calendar_rolling_max_single_cell.csv]` |
| DuckDB — Single Parquet | `[PENDING: from experiments/results/experiment1_bench_formats.json -> storage_mb.parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1a_basin_monthly_total_all_years.parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1b_basin_monthly_total_single_year.parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q2_top10_wettest_grid_days.parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q3_7day_calendar_rolling_max_single_cell.parquet]` |
| DuckDB — Year-Partitioned Parquet | `[PENDING: from experiments/results/experiment1_bench_formats.json -> storage_mb.partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1a_basin_monthly_total_all_years.partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1b_basin_monthly_total_single_year.partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q2_top10_wettest_grid_days.partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q3_7day_calendar_rolling_max_single_cell.partitioned_parquet]` |
| DuckDB — Star Schema | `[PENDING: from experiments/results/experiment1_bench_formats.json -> storage_mb.duckdb_warehouse]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1a_basin_monthly_total_all_years.duckdb_star_schema]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1b_basin_monthly_total_single_year.duckdb_star_schema]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q2_top10_wettest_grid_days.duckdb_star_schema]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q3_7day_calendar_rolling_max_single_cell.duckdb_star_schema]` |
| PySpark (`local[*]`) — Year-Partitioned Parquet | *(shared `partitioned_parquet`)* | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1a_basin_monthly_total_all_years.pyspark_partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q1b_basin_monthly_total_single_year.pyspark_partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q2_top10_wettest_grid_days.pyspark_partitioned_parquet]` | `[PENDING: from experiments/results/experiment1_bench_formats.json -> median_latency_ms.Q3_7day_calendar_rolling_max_single_cell.pyspark_partitioned_parquet]` |

### Experiment 2 — Layer-by-Layer Data Quality & Rejects Audit

- **Bronze IMD rejects breakdown**: `[PENDING: from experiments/results/experiment2_quality_report.json -> bronze_rejects.imd_rainfall]`
- **Bronze CWC rejects breakdown**: `[PENDING: from experiments/results/experiment2_quality_report.json -> bronze_rejects.cwc_river]`
- **Silver rainfall total rows**: `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_rainfall_audit.total_rows]`
- **Silver rainfall NULL %**: `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_rainfall_audit.null_rainfall_pct]`
- **Distinct land cells inside basin polygon / total land cells**: `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_rainfall_audit.cells_inside_basin_polygon]` / `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_rainfall_audit.distinct_land_cells]`
- **Silver river total rows**: `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_river_audit.total_rows]`
- **Silver river NULL water level % / NULL discharge %**: `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_river_audit.null_water_level_pct]` / `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_river_audit.null_discharge_pct]`
- **Silver river missing datum %**: `[PENDING: from experiments/results/experiment2_quality_report.json -> silver_river_audit.missing_datum_pct]`
- **Largest station gap example**: `[PENDING: from experiments/results/experiment2_quality_report.json -> station_gap_examples[0]]`

### Experiment 3 — Flood-Event Antecedent Rainfall vs Peak Stage Lag (Complete Windows Only)

- **Paired basin rainfall–river days**: `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].paired_days]`
- **Partial 3-day / 7-day windows excluded**: `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].partial_3d_windows_excluded]` / `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].partial_7d_windows_excluded]`
- **Calendar lag correlations (t0 / t-1 / t-2 / t-3)**: `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].corr_lag_0d]` / `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].corr_lag_1d]` / `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].corr_lag_2d]` / `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].corr_lag_3d]`
- **Complete-window rolling correlations (3d / 7d)**: `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].corr_3d_rolling_complete_only]` / `[PENDING: from experiments/results/experiment3_event_analysis.json -> basin_lag_correlations[0].corr_7d_rolling_complete_only]`
- **Verified flood-event lag records**: `[PENDING: from experiments/results/experiment3_event_analysis.json -> verified_flood_event_lags]`

### How Results Were Produced

- **Command**: `make data && make pipeline && make bench` (5 timed iterations per query; median reported in ms)
- **OS / Kernel**: `[PENDING]`
- **CPU**: `[PENDING]`
- **RAM**: `[PENDING]`
- **Storage**: `[PENDING]`
- **Software versions**: Python `[PENDING: from experiments/results/experiment1_bench_formats.json -> environment.python]`, DuckDB `[PENDING: from experiments/results/experiment1_bench_formats.json -> environment.duckdb]`, PySpark `[PENDING: from experiments/results/experiment1_bench_formats.json -> environment.pyspark]`, Java `[PENDING: from experiments/results/experiment1_bench_formats.json -> environment.java]`

---

## 5. How to Run

### Prerequisites
- Python 3.11
- Java 17 (required by PySpark in Experiment 1)

### Pipeline, Tests, Benchmarks, and Dashboard

```bash
make install     # Install Python dependencies (duckdb, pyarrow, pyspark, imdlib, dbt-duckdb, streamlit, pytest)
make data        # Download real 2014-2024 IMD 0.25-deg rainfall via imdlib into data/raw/imd/
# 1. Place official NWIC basin_cwc_GeoJSON.zip in data/raw/boundaries/
# 2. Place 3+ downloaded Cauvery India-WRIS CWC CSVs in data/raw/cwc/
# 3. Log all raw downloads in data/raw/MANIFEST.csv and add 8-12 verified events to ingestion/data/historical_flood_events.csv
make pipeline    # Stage polygons -> Bronze ingestion -> dbt staging & tests -> dbt marts & tests
make test        # Run pytest unit tests + dbt schema & custom hydrological tests
make bench       # Run Experiments 1 (DuckDB + PySpark), 2, and 3 into experiments/results/
make dashboard   # Launch read-only Python Streamlit dashboard over dbt Gold marts
make hecras STATION_ID=<real_cwc_station_id> HECRAS_START=2018-08-01 HECRAS_END=2018-08-31
```

See [`docs/laptop_execution_plan.md`](docs/laptop_execution_plan.md) for the step-by-step data acquisition and incremental Git commit schedule.

---

## 6. Repository Structure

```text
IndiaFloodLake/
├── ci/github_actions_ci.yml          # GitHub Actions CI workflow (move to .github/workflows/ci.yml from laptop or GitHub UI)
├── Makefile                          # Single-command workflow: data, boundaries, pipeline, test, bench, dashboard, hecras
├── pyproject.toml                    # Pytest configuration
├── requirements.txt                  # Python 3.11 data engineering, PySpark, dbt, Airflow, and Streamlit dependencies
├── Dockerfile & docker-compose.yml   # Python 3.11 + Java 17 + Streamlit container
├── data/raw/MANIFEST.csv             # Blank provenance template (raw downloads are git-ignored)
├── ingestion/
│   ├── boundaries.py                 # Official NWIC/India-WRIS GeoJSON/zip -> Bronze polygon GeoJSON
│   ├── imd_rainfall.py               # imdlib download + -999->NULL + partitioned Bronze Parquet + rejects
│   ├── cwc_river.py                  # India-WRIS CSV -> Bronze Parquet + rejects + SHA-256 idempotency
│   ├── events.py                     # Flood events CSV -> typed Bronze Parquet (rejects generic homepages)
│   └── data/historical_flood_events.csv  # Header-only template awaiting verified primary-source rows
├── dbt/
│   ├── dbt_project.yml & profiles.yml    # DuckDB adapter (dev, ci, ci_no_spatial) with `spatial` extension
│   ├── models/staging/               # Silver tables: stg_rainfall_daily (ST_Within), stg_river_daily, stg_flood_events
│   ├── models/marts/                 # Gold tables: dim_date, dim_basin, dim_grid, dim_station,
│   │                                 #   fact_rainfall_daily, fact_river_daily, gold_basin_daily_rainfall,
│   │                                 #   gold_station_warning_days, gold_event_rainfall_lag
│   ├── models/schema.yml             # not_null, unique, relationships, and datum warn tests
│   └── tests/assert_danger_level_preceded_by_rain.sql
├── dashboard/
│   └── app.py                        # Read-only Streamlit dashboard querying dbt Gold marts + experiments/results/
├── airflow/dags/
│   └── indiafloodlake_medallion_dag.py  # 10-task Airflow DAG executing real Python/spatial/dbt/HEC-RAS steps
├── hecras/export.py                  # dbt Gold -> HEC-RAS boundary exporter (strict verified datum check)
├── experiments/                      # bench_formats.py (DuckDB + PySpark), quality_report.py, event_analysis.py, README.md
├── scripts/
│   └── prepare_ci_fixtures.py        # Builds temporary Bronze Parquet strictly from tests/fixtures/ for CI dbt build
├── tests/                            # pytest unit tests & synthetic unit-test fixtures (CSV + GeoJSON)
└── docs/                             # technical_report.md, laptop_execution_plan.md & screenshots/
```

---

## 7. Data Model (Star Schema)

| Table | Role | Grain / Primary Key | Key Attributes |
|---|---|---|---|
| `dim_date` | Dimension | 1 row per calendar day (`date_key`) | `full_date`, `day`, `month`, `year`, `season` |
| `dim_basin` | Dimension | 1 row per basin (`basin_key`) | `basin_code`, `basin_name`, `state` |
| `dim_grid` | Dimension | 1 row per 0.25° IMD land cell (`grid_key`) | `latitude`, `longitude`, `grid_resolution`, `basin_key` (assigned via `ST_Within`) |
| `dim_station` | Dimension | 1 row per CWC gauge (`station_key`) | `station_id`, `station_name`, `river_name`, `warning_level_m`, `danger_level_m`, `reference_datum`, `datum_missing_flag` |
| `fact_rainfall_daily` | Fact | **Cell × Day** `(date_key, grid_key)` | `basin_key`, `rainfall_mm` (nullable, never zero-filled) |
| `fact_river_daily` | Fact | **Station × Day** `(date_key, station_key)` | `water_level`, `discharge`, `observation_count`, `datum_missing_flag` |

---

## 8. Limitations and Next Steps

- **Real Data Execution Pending**: Download IMD 2014–2024 (`make data`), NWIC CWC basin polygon (`basin_cwc_GeoJSON.zip`), and 3+ Cauvery stations from India-WRIS locally, populate `data/raw/MANIFEST.csv` and `historical_flood_events.csv`, and run `make pipeline && make bench`.
- **Manual CWC/India-WRIS Downloads**: India-WRIS hydrological observations require manual portal download and provenance logging in `data/raw/MANIFEST.csv`.
- **Missing Metadata & Vertical Datums**: Missing CWC `reference_datum`, `state`, and `basin_code` values are intentionally preserved as `NULL` and flagged (`datum_missing_flag`); `hecras/export.py` refuses to guess a vertical datum unless explicitly supplied via `--datum`.
- **Complete Rolling Windows**: `gold_basin_daily_rainfall.sql` sets `rolling_3d_rain_mm` and `rolling_7d_rain_mm` to `NULL` whenever `valid_days_in_3d_window < 3` or `valid_days_in_7d_window < 7` so partial windows never deflate storm totals.
