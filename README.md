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

> **Screenshots:** the dashboard runs on the real 2014–2025 data (see Key Results). Save captures from `streamlit run dashboard/app.py` as `docs/screenshots/dashboard_overview.png`, `dashboard_rainfall.png` and `dashboard_rivers.png` (Kodumudi selected), then uncomment the links below.

<!--
![Warehouse Overview](docs/screenshots/dashboard_overview.png)
![Cauvery Basin Rainfall](docs/screenshots/dashboard_rainfall.png)
![CWC River Gauges](docs/screenshots/dashboard_rivers.png)
-->

---

## 3. Data Sources

> **Current Data Status:** Real data was downloaded locally on 2026-12-08 into `data/raw/` (git-ignored) and logged in [`data/raw/MANIFEST.csv`](data/raw/MANIFEST.csv). Only provenance is committed, never raw files. Unit tests and CI use tiny **synthetic fixtures** inside `tests/fixtures/` solely to exercise parser edge cases.

| Source | Dataset actually used | Access Mechanism | Licence & Notes |
|---|---|---|---|
| **IMD** ([imdpune.gov.in](https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_Bin.html)) | 0.25° daily gridded rainfall, **2014-01-01 → 2024-12-31** (11 yearly `.grd` files) | `imdlib` via `ingestion/imd_rainfall.py --download-only` | `-999.0` (missing/ocean) is mapped to SQL `NULL`, never `0`. |
| **NWIC National Water Data Portal** ([nwdp.nwic.gov.in](https://nwdp.nwic.gov.in/)) | CWC river basin polygons `basin_cwc_geojson.zip` (22 basins, declared CRS **EPSG:7755**) | Manual download into `data/raw/boundaries/` | `ingestion/boundaries.py` reprojects to EPSG:4326 using the file's own `crs` member, then dbt joins cells with `ST_Within`. |
| **CWC via India-WRIS** ([indiawris.gov.in](https://indiawris.gov.in/)) | Hourly river water level, 3 Cauvery stations, exported as `.xlsx` | Manual download into `data/raw/nwic_xlsx/`, converted by `scripts/convert_nwic_xlsx.py` | Each sheet mixes several series; only **HHS** ("MANUAL-WL by Staff Gauge (MSL)", m above MSL) is kept, then reduced to a **daily mean** of the hourly readings. Discharge was not downloaded (100 % `NULL`). |
| **Historical flood events** ([`ingestion/data/historical_flood_events.csv`](ingestion/data/historical_flood_events.csv)) | 9 Cauvery events, 2018-07 → 2024-08 | Manually curated, one specific news/CWC report URL per row | `ingestion/events.py` rejects generic homepages. A second manual check of each URL's dates is still being done by the author. |

| River station | CWC code | Daily rows (HHS) | Coverage |
|---|---|---|---|
| Urachikottai | `009-srdcbe` | 3,385 | 2015-06-01 → 2025-01-01 |
| Kodumudi | `011-SRDCBE` | 3,373 | 2015-06-01 → 2025-01-01 |
| Grand Anicut | `0026-srdcbe` | 2,252 | 2016-09-26 → 2024-12-31 |

---

## 4. Key Results

All numbers below are copied from `experiments/results/*.json` (committed), produced from the real data above. River data covers **2015-06 → 2025-01** (daily means of hourly CWC readings); rainfall covers **2014 → 2024**.

### Experiment 1 — Storage & Query Scaling (DuckDB layouts)

- **Rows benchmarked**: 1,048,698 rainfall cell-days (`fact_rainfall_daily`)
- **Single-year filter tested**: 2024 · **sample grid key** (Q3): 19 · **5 runs per query, median reported**
- **PySpark: not measured.** On native Windows PySpark 4.2.1 needs unofficial `winutils.exe`/`hadoop.dll` builds (bundled Hadoop 3.5.0); these were not installed. `bench_formats.py --skip-spark` records Spark as `measured: false` with no numbers. The Spark code path remains in the script.

| Storage Layout / Engine | Disk Size (MB) | Q1a All-Years Monthly (ms) | Q1b Single-Year Monthly (ms) | Q2 Top-10 Wettest (ms) | Q3 7-Day Rolling Max (ms) |
|---|---|---|---|---|---|
| DuckDB — CSV | 69.439 | 316.48 | 269.12 | 277.66 | 272.83 |
| DuckDB — Single Parquet | 5.535 | 42.22 | 20.75 | 20.03 | 26.93 |
| DuckDB — Year-Partitioned Parquet | 5.422 | 46.35 | 18.51 | 22.65 | 24.40 |
| DuckDB — Star Schema | 43.762* | 40.92 | 10.08 | 12.83 | 17.27 |
| PySpark (`local[*]`) — Year-Partitioned Parquet | — | not measured | not measured | not measured | not measured |

\* Size of the whole DuckDB warehouse file (all Silver and Gold tables), not the rainfall table alone, so it is not directly comparable with the other rows.

**Reading:** Parquet is ~12.5× smaller than CSV and 7.5–14× faster on these queries. Year partitioning barely helps at this size (18.51 vs 20.75 ms for one year; slightly slower for full scans) because the whole dataset is only ~5.5 MB.

### Experiment 2 — Layer-by-Layer Data Quality & Rejects Audit

- **Bronze rejects**: IMD 0, CWC 0 (no rows failed Bronze validation)
- **Bronze IMD**: 1,145,130 cell-days, of which 96,432 had `-999` (ocean/missing) and were stored as `NULL`
- **Silver rainfall rows**: 1,048,698 · **NULL %**: 0.0 (ocean-only cells are removed in Silver)
- **Land cells inside any basin polygon / total land cells**: 254 / 261 · **inside Cauvery**: 113 · rows outside every polygon: 28,126 (2.682 %)
- **Silver river rows**: 9,010 · **NULL water level**: 241 (2.675 %), all of them QC `OUT_OF_RANGE` · **NULL discharge**: 100 % (not downloaded)
- **Missing datum**: 0 % (all three stations state "MSL" in the India-WRIS export; not yet cross-checked against an official CWC datum document)
- **QC rule** (`stg_river_daily`): a daily level more than 25 m (`var qc_max_dev_from_median_m`) from the station median is flagged `OUT_OF_RANGE`; the raw value is kept in `water_level_raw_m` and Gold uses `NULL`. 240 flags at Urachikottai (226 days at 3.7–6.4 m that look like gauge-zero values filed as MSL, a 330.44 m spike, 12 days near 193 m in Jan 2018, one 106.7 m day) and 1 at Grand Anicut (29.6 m).
- **Largest station gap**: Grand Anicut `0026-srdcbe` — 2,252 days present in a 3,019-day span (768 unreported calendar days); Urachikottai 358, Kodumudi 130.

### Experiment 3 — Flood-Event Antecedent Rainfall vs Peak Stage Lag (Complete Windows Only)

- **Paired basin rainfall–river days**: 3,432 · **Partial 3-day / 7-day windows excluded**: 0 / 0
- **Calendar lag correlations, basin-mean rain vs daily peak level (t0 / t-1 / t-2 / t-3)**: 0.070 / 0.077 / 0.080 / 0.076
- **Complete-window rolling correlations (3d / 7d)**: 0.094 / 0.114
- **Verified flood-event lag records**: 25 event × station rows (9 events; Grand Anicut has no data for the two 2018 events). Lags range −4 to +11 days, median 2; 7 of 25 are negative (river peaked before the basin 3-day rain peak).

**Reading:** the correlations are weak. Basin-mean IMD rainfall is a poor same-week predictor of stage at these Tamil Nadu gauges, which are controlled mainly by Mettur dam releases and upstream (Karnataka) rain. Negative lags show the simple "peak rain → peak stage inside the event window" method does not capture reservoir routing.

### How Results Were Produced

- **Commands** (Windows, no `make`): ingestion scripts → `dbt build --profiles-dir .` (in `dbt/`) → `python experiments/bench_formats.py --skip-spark`, `python experiments/quality_report.py`, `python experiments/event_analysis.py`
- **OS**: Windows 11 Home Single Language (build 26300)
- **CPU**: AMD Ryzen 5 5600H, 6 cores / 12 threads
- **RAM**: 15.3 GB
- **Storage**: KIOXIA KBG50ZNV512G NVMe SSD (512 GB)
- **Software versions**: Python 3.10.0, DuckDB 1.5.6, dbt-core 1.12.8 / dbt-duckdb 1.11.1, PySpark 4.2.1 (installed, not benchmarked), Java Temurin 17.0.21 (installed, not used by the run)
- **Orchestration**: the Airflow DAG (`airflow/dags/indiafloodlake_medallion_dag.py`) exists but **was not executed** — Airflow does not run natively on Windows; all steps were run by hand in the order above.

---

## 5. How to Run

### Prerequisites
- Python 3.10+ (developed on 3.10.0; pytest pinned to 8.3.5 on 3.10.0)
- Java 17 only if you want the optional PySpark run in Experiment 1
- Windows: use `requirements-windows.txt` (no Airflow) and run the commands below instead of `make`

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

Windows (PowerShell, from the project root; dbt commands from `dbt\`):

```powershell
python scripts/convert_nwic_xlsx.py          # India-WRIS .xlsx -> daily-mean CSVs (HHS series only)
python ingestion/boundaries.py
python ingestion/imd_rainfall.py --start-year 2014 --end-year 2024
python ingestion/cwc_river.py
python ingestion/events.py
cd dbt; dbt build --profiles-dir .; cd ..
pytest tests/ -v
python experiments/bench_formats.py --skip-spark
python experiments/quality_report.py
python experiments/event_analysis.py
streamlit run dashboard/app.py
python hecras/export.py --basin CAUVERY --station 011-SRDCBE --start-date 2018-08-01 --end-date 2018-08-31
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
├── data/raw/MANIFEST.csv             # Provenance of every raw download (raw files are git-ignored)
├── ingestion/
│   ├── boundaries.py                 # Official NWIC/India-WRIS GeoJSON/zip -> Bronze polygon GeoJSON
│   ├── imd_rainfall.py               # imdlib download + -999->NULL + partitioned Bronze Parquet + rejects
│   ├── cwc_river.py                  # India-WRIS CSV -> Bronze Parquet + rejects + SHA-256 idempotency
│   ├── events.py                     # Flood events CSV -> typed Bronze Parquet (rejects generic homepages)
│   └── data/historical_flood_events.csv  # 9 Cauvery flood events with primary-source URLs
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
│   └── indiafloodlake_medallion_dag.py  # 10-task Airflow DAG (code only; not executed on Windows)
├── hecras/export.py                  # dbt Gold -> HEC-RAS boundary exporter (strict verified datum check)
├── experiments/                      # bench_formats.py (DuckDB + PySpark), quality_report.py, event_analysis.py, README.md
├── scripts/
│   ├── convert_nwic_xlsx.py          # India-WRIS hourly .xlsx -> daily-mean CSV (one data type code, default HHS)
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
| `fact_river_daily` | Fact | **Station × Day** `(date_key, station_key)` | `water_level` (QC-passed), `water_level_raw`, `qc_flag`, `discharge`, `observation_count`, `datum_missing_flag` |

---

## 8. Limitations and Next Steps

- **Sentinel-1 flood extent** (`gold_event_flood_extent`, dashboard tab "SAR Flood Extent"): built by the `sar_flood/` module. Its method, result files and limitations (12-day revisit gaps, post images often after the peak, flooded vegetation, urban areas, the Sen1Floods11 domain gap, the small labelled set) are in [`sar_flood/README.md`](sar_flood/README.md).
- **Three stations, water level only**: no discharge was downloaded, so HEC-RAS exports are stage-only (the `.u01` flow block is all `NULL` and will be refused by HEC-RAS as a flow boundary).
- **Source data errors**: India-WRIS sheets mix gauge-zero, feet, telemetry and MSL series; only HHS (MSL) is used. Remaining outliers are flagged, not deleted (241 days). Grand Anicut has long runs of identical values (64.3102 m for 243 consecutive readings between 2018-06-02 and 2019-08-06, with gaps; exactly 59.208 m on 1,400 of its 2,252 days), so its levels and event peaks (often 59.21 m) should not be trusted. These flat runs are not flagged by the current QC rule.
- **Datum not independently verified**: "MSL (m)" is what the India-WRIS export states; no official CWC gauge-zero/datum sheet has been checked.
- **No official warning/danger levels**: `days_above_warning/danger` are `NULL` (unknown), not 0.
- **Weak rainfall–stage signal**: see Experiment 3; reservoir operations dominate, so a dam-release or upstream-rain feature is the obvious next step.
- **Spark not benchmarked on Windows**, and **Airflow DAG not executed** (code only); both would run under WSL2/Docker.
- **Manual downloads**: India-WRIS and NWDP need manual portal downloads, logged in `data/raw/MANIFEST.csv`.
- **Complete rolling windows**: `gold_basin_daily_rainfall.sql` emits `NULL` rolling totals for partial 3-/7-day windows so storm totals are never deflated.
