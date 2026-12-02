# IndiaFloodLake — Indian Flood and Rainfall Data Lakehouse

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Architecture

```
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
    | dashboard/app.py               |    | Validated Stage (m), Flow (m3/s) |
    | Queries dbt Gold marts only    |    | Strict verified vertical datum   |
    +--------------------------------+    +----------------------------------+
```

---

## 3. Data Sources

> **Current Data Status:** No real IMD, India-WRIS CWC, or NWIC basin polygon files are committed in this repository. Raw data is downloaded locally into `data/raw/` (git-ignored) and logged in `data/raw/MANIFEST.csv` when acquired. Unit tests in `tests/fixtures/` use tiny **synthetic unit-test fixtures** solely to verify parser edge cases (`-999.0` → `NULL`, invalid coordinates, duplicates, negative discharge, missing metadata, polygon containment, and URL checks).

| Source | Dataset | Access Mechanism | Licence & Notes |
|---|---|---|---|
| **IMD** ([imdpune.gov.in](https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html)) | 0.25° × 0.25° Daily Gridded Rainfall | Python `imdlib` (`make data`) into `data/raw/imd/` | IMD Pune open gridded rainfall archive. Sentinel `-999.0` represents missing/ocean cells and is mapped strictly to SQL `NULL` (never `0`). |
| **NWIC / India-WRIS** ([nwdp.nwic.gov.in](https://nwdp.nwic.gov.in/)) | Official CWC River Basin Polygons (`basin_cwc_GeoJSON.zip`) | Download from National Water Data Portal into `data/raw/boundaries/` | Staged by `make boundaries` (`ingestion/boundaries.py`) and joined in `stg_rainfall_daily.sql` using DuckDB `spatial` (`ST_Within`), excluding neighbouring Kerala/Palar cells. |
| **CWC / India-WRIS** ([indiawris.gov.in](https://indiawris.gov.in/)) | Daily River Water Level & Discharge | Unclassified CWC downloads via India-WRIS portal into `data/raw/cwc/` | Record every downloaded file, exact URL, download date, and observation convention (08:00 IST vs daily mean) in `data/raw/MANIFEST.csv`. Missing datum/state/basin values remain SQL `NULL` and are flagged. |
| **Historical Flood Events** (`ingestion/data/historical_flood_events.csv`) | Verified Indian / Cauvery Flood Events | Manually curated CSV (currently header-only template) | Populate each row only after independently verifying event dates and attaching a specific report or news article URL (`ingestion/events.py` rejects generic homepages). |

---

## 4. Key Experimental Results (`make bench`)

> **Pending Execution:** None of the three experiments have been run on real 10-year IMD + CWC datasets yet. Populate the lines below **only** from measured outputs generated in `experiments/results/*.json` via `make bench`:

1. **Experiment 1 — Storage & Query Scaling (`experiments/bench_formats.py`)**: *Pending — run `make data && make pipeline && make bench` to compare CSV, single Parquet, year-partitioned Parquet, and DuckDB Star Schema on identical queries (`Q1a`, `Q1b`, `Q2`, `Q3`).*
2. **Experiment 2 — Data Quality & Rejects (`experiments/quality_report.py`)**: *Pending — run `make bench` to audit Bronze rejects, Silver `NULL` counts, cells excluded by polygon `ST_Within`, missing datums, and concrete station gap examples.*
3. **Experiment 3 — Flood-Event Rainfall-to-Peak Lag (`experiments/event_analysis.py`)**: *Pending — run `make bench` after populating verified events in `ingestion/data/historical_flood_events.csv` (strictly complete windows: `valid_days_in_3d_window = 3` and `valid_days_in_7d_window = 7`).*

---

## 5. How to Run

### Python Data Engineering Pipeline (`ingestion/` + `dbt/` + `experiments/` + `hecras/` + `dashboard/`)

```bash
make install     # Install Python dependencies (duckdb, pyarrow, imdlib, dbt-duckdb, streamlit, pytest)
make data        # Download real 2014-2024 IMD 0.25-deg rainfall via imdlib into data/raw/imd/
# 1. Place official NWIC basin_cwc_GeoJSON.zip in data/raw/boundaries/
# 2. Place 3+ downloaded Cauvery India-WRIS CWC CSVs in data/raw/cwc/
# 3. Log all raw downloads in data/raw/MANIFEST.csv and add 8-12 verified events to ingestion/data/historical_flood_events.csv
make pipeline    # Stage polygons -> Bronze ingestion -> dbt staging & tests -> dbt marts & tests
make test        # Run pytest unit tests + dbt schema & custom hydrological tests
make bench       # Run Experiments 1, 2, and 3 into experiments/results/
make dashboard   # Launch read-only Python Streamlit dashboard over dbt Gold marts
make hecras STATION_ID=<real_cwc_station_id> HECRAS_START=2018-08-01 HECRAS_END=2018-08-31
```

### Pure-Python Submission Clean-Up (When Exporting from AI Studio to GitHub)

The TypeScript/Vite files (`server.ts`, `backend/`, `src/`, `package.json`, `metadata.json`) exist solely to power the live AI Studio web preview. Before pushing your standalone Python DEAI submission to GitHub, preview and strip them in one step:

```bash
bash scripts/strip_ai_studio_preview.sh          # Dry-run: lists AI Studio files to remove
make clean-ai-studio                             # Removes TypeScript/preview files -> 100% Python + Streamlit repo
```

See [`docs/laptop_execution_plan.md`](docs/laptop_execution_plan.md) for the exact step-by-step data acquisition and incremental Git commit schedule.

---

## 6. Repository Structure

```text
IndiaFloodLake/
├── Makefile                          # Single-command workflow: data, boundaries, pipeline, test, bench, dashboard, hecras
├── requirements.txt                  # Python 3.11 data engineering + Streamlit dependencies
├── data/raw/MANIFEST.csv             # Blank provenance template (raw downloads are git-ignored)
├── ingestion/
│   ├── boundaries.py                 # Official NWIC/India-WRIS GeoJSON/zip -> Bronze polygon GeoJSON
│   ├── imd_rainfall.py               # imdlib download + -999->NULL + partitioned Bronze Parquet + rejects
│   ├── cwc_river.py                  # India-WRIS CSV -> Bronze Parquet + rejects + SHA-256 idempotency
│   ├── events.py                     # Flood events CSV -> typed Bronze Parquet (rejects generic homepages)
│   └── data/historical_flood_events.csv  # Header-only template awaiting verified primary-source rows
├── dbt/
│   ├── dbt_project.yml & profiles.yml    # DuckDB adapter with `spatial` extension enabled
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
├── experiments/                      # bench_formats.py, quality_report.py, event_analysis.py, README.md
├── scripts/strip_ai_studio_preview.sh  # One-command cleanup to pure Python + Streamlit repo
├── tests/                            # pytest unit tests & synthetic unit-test fixtures
└── docs/                             # technical_report.md & laptop_execution_plan.md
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
