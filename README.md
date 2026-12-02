# IndiaFloodLake — Indian Flood and Rainfall Data Lakehouse

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Architecture

```
+-----------------------------------+      +------------------------------------+
| IMD 0.25-deg Rainfall (.grd/.nc)  |      | CWC / India-WRIS River Gauges (CSV)|
| via imdlib / manual portal export |      | + Verified Flood Events CSV        |
+-----------------+-----------------+      +------------------+-----------------+
                  |                                           |
                  v                                           v
+-------------------------------------------------------------------------------+
| BRONZE LAYER  (lakehouse/bronze/)                                             |
| - Immutable raw archival + audit metadata (ingestion_id, source_file, sha256) |
| - Partitioned Parquet (imd_rain/year=YYYY/part.parquet)                       |
| - Rejected rows preserved with reject_reason (bronze/rejects/*.parquet)       |
+---------------------------------------+---------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
| SILVER LAYER  (dbt staging: stg_rainfall_daily, stg_river_daily, stg_events)  |
| - Deduplication, India coordinate bounds (6-38N, 68-98E), ocean cell removal  |
| - Missing values (-999.0 / sensor gaps / missing datum) stay strictly NULL    |
| - Units standardized: mm/day, water level (m above datum), discharge (m3/s)   |
+---------------------------------------+---------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
| GOLD LAYER & STAR SCHEMA WAREHOUSE  (dbt marts in DuckDB + Apache Parquet)    |
| - Dimensions: dim_date, dim_basin, dim_grid, dim_station                      |
| - Facts: fact_rainfall_daily (cell x day), fact_river_daily (station x day)   |
| - Summaries: gold_basin_daily_rainfall, gold_station_warning_days, event lag  |
+--------------------+------------------------------------+---------------------+
                     |                                    |
                     v                                    v
    +--------------------------------+    +----------------------------------+
    | Interactive Monitoring App     |    | HEC-RAS Boundary Export Module   |
    | Overview · Rainfall · Rivers   |    | Validated Stage (m), Flow (m3/s) |
    | Leaflet Map · DQ · SQL Console |    | & 2D Rain-on-Grid Hyetographs    |
    +--------------------------------+    +----------------------------------+
```

---

## 3. Data Sources

> **Current Data Status:** No real IMD or CWC/India-WRIS files are committed in this repository. Raw data is downloaded locally into `data/raw/` (git-ignored) and logged in `data/raw/MANIFEST.csv` when acquired. Unit tests in `tests/fixtures/` use tiny **synthetic unit-test fixtures** solely to verify parser edge cases (`-999.0` → `NULL`, invalid coordinates, duplicates, negative discharge, missing metadata).

| Source | Dataset | Access Mechanism | Licence & Notes |
|---|---|---|---|
| **IMD** ([imdpune.gov.in](https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html)) | 0.25° × 0.25° Daily Gridded Rainfall | Python `imdlib` (`make data`) or manual NetCDF/CSV upload | IMD Pune open gridded rainfall archive. Sentinel `-999.0` represents missing/ocean cells and is mapped strictly to SQL `NULL` (never `0`). |
| **CWC / India-WRIS** ([indiawris.gov.in](https://indiawris.gov.in/)) | Daily River Water Level & Discharge | Unclassified CWC downloads via India-WRIS portal into `data/raw/cwc/` | Record every downloaded file, exact URL, download date, and observation convention (08:00 IST vs daily mean) in `data/raw/MANIFEST.csv`. Missing datum/state/basin values remain SQL `NULL` and are flagged. |
| **Historical Flood Events** (`ingestion/data/historical_flood_events.csv`) | Verified Indian / Cauvery Flood Events | Manually curated CSV (currently header-only template) | Populate each row only after independently verifying event dates and attaching the specific agency report or news article URL (not a generic homepage). |

---

## 4. Key Experimental Results (`make bench`)

> **Pending Execution:** None of the three experiments have been run on real 10-year IMD + CWC datasets yet. Populate the lines below **only** from measured outputs generated in `experiments/results/*.json` via `make bench`:

1. **Experiment 1 — Storage & Query Scaling (`experiments/bench_formats.py`)**: *Pending — run `make data && make pipeline && make bench` to populate CSV vs Parquet vs Partitioned Parquet vs DuckDB Star Schema sizes (MB) and 5-run median latencies (ms).*
2. **Experiment 2 — Data Quality & Rejects (`experiments/quality_report.py`)**: *Pending — run `make bench` to report exact counts and percentages of rejected/flagged rows per layer and concrete station gap examples.*
3. **Experiment 3 — Flood-Event Rainfall-to-Peak Lag (`experiments/event_analysis.py`)**: *Pending — run `make bench` after populating verified events in `ingestion/data/historical_flood_events.csv`.*

---

## 5. How to Run

### Python Data Engineering Pipeline (`ingestion/` + `dbt/` + `experiments/` + `hecras/`)

```bash
make install     # Install Python dependencies (duckdb, pyarrow, imdlib, dbt-duckdb, pytest)
make data        # Download real 2014-2024 IMD 0.25-deg rainfall via imdlib into data/raw/imd/
# Place downloaded India-WRIS CWC CSVs in data/raw/cwc/ and record them in data/raw/MANIFEST.csv
make pipeline    # Run Bronze ingestion -> dbt staging & tests -> dbt marts & tests
make test        # Run pytest unit tests + dbt schema & custom hydrological tests
make bench       # Run Experiments 1, 2, and 3 into experiments/results/
make hecras STATION_ID=<real_cwc_station_id> HECRAS_START=2018-08-01 HECRAS_END=2018-08-31
```

### Interactive Web Dashboard (AI Studio / Local Preview)

```bash
npm install
npm run dev
# Runs on http://localhost:3000 (boots with clearly-labelled SAMPLE_SEED data for UI preview until real files are uploaded)
```

> **Single-Stack Repo Cleanup Note (for Standalone Python Submission):** The `server.ts`, `backend/`, `src/`, `package.json`, and `metadata.json` files power the live AI Studio web preview on port 3000. When publishing a pure Python DEAI submission repo, either point the frontend strictly at the Python-built DuckDB Gold tables (removing `backend/db/seedSampleData.ts` and `metadata.json`) or replace the UI with a read-only Streamlit app querying the dbt marts.

---

## 6. Repository Structure

```text
IndiaFloodLake/
├── Makefile                          # Single-command workflow: data, pipeline, test, bench, hecras
├── requirements.txt                  # Python 3.11 data engineering dependencies
├── data/raw/MANIFEST.csv             # Blank provenance template (raw downloads are git-ignored)
├── ingestion/
│   ├── imd_rainfall.py               # imdlib download + -999->NULL + partitioned Bronze Parquet + rejects
│   ├── cwc_river.py                  # India-WRIS CSV -> Bronze Parquet + rejects + SHA-256 idempotency
│   ├── events.py                     # Flood events CSV -> typed Bronze Parquet
│   └── data/historical_flood_events.csv  # Header-only template awaiting verified primary-source rows
├── dbt/
│   ├── dbt_project.yml & profiles.yml
│   ├── models/staging/               # Silver tables: stg_rainfall_daily, stg_river_daily, stg_flood_events
│   ├── models/marts/                 # Gold tables: dim_date, dim_basin, dim_grid, dim_station,
│   │                                 #   fact_rainfall_daily, fact_river_daily, gold_basin_daily_rainfall,
│   │                                 #   gold_station_warning_days, gold_event_rainfall_lag
│   ├── models/schema.yml             # not_null, unique, relationships, and datum warn tests
│   └── tests/assert_danger_level_preceded_by_rain.sql
├── airflow/dags/
│   └── indiafloodlake_medallion_dag.py  # 9-task Airflow DAG executing real Python/dbt/HEC-RAS steps
├── hecras/export.py                  # Gold -> HEC-RAS boundary exporter (requires real STATION_ID)
├── experiments/                      # bench_formats.py, quality_report.py, event_analysis.py, README.md
├── tests/                            # pytest unit tests & synthetic unit-test fixtures
├── docs/technical_report.md          # Draft report template (fill metrics only after make bench)
├── server.ts, backend/, src/         # Live interactive web preview on port 3000
```

---

## 7. Data Model (Star Schema)

| Table | Role | Grain / Primary Key | Key Attributes |
|---|---|---|---|
| `dim_date` | Dimension | 1 row per calendar day (`date_key`) | `full_date`, `day`, `month`, `year`, `season` |
| `dim_basin` | Dimension | 1 row per basin (`basin_key`) | `basin_code`, `basin_name`, `state` |
| `dim_grid` | Dimension | 1 row per 0.25° IMD land cell (`grid_key`) | `latitude`, `longitude`, `grid_resolution`, `basin_key` |
| `dim_station` | Dimension | 1 row per CWC gauge (`station_key`) | `station_id`, `station_name`, `river_name`, `warning_level_m`, `danger_level_m`, `reference_datum`, `datum_missing_flag` |
| `fact_rainfall_daily` | Fact | **Cell × Day** `(date_key, grid_key)` | `basin_key`, `rainfall_mm` (nullable, never zero-filled) |
| `fact_river_daily` | Fact | **Station × Day** `(date_key, station_key)` | `water_level`, `discharge`, `observation_count`, `datum_missing_flag` |

---

## 8. Limitations and Next Steps

- **Manual CWC/India-WRIS Downloads**: India-WRIS hydrological observations require manual portal download and provenance logging in `data/raw/MANIFEST.csv`.
- **Basin Polygon Assignment**: `stg_rainfall_daily.sql` currently scopes basin assignment to the Cauvery bounding envelope (`10.0–13.5°N, 75.5–80.0°E`) and leaves all cells outside that box `NULL` rather than mislabelling them. For multi-basin all-India analysis, join official India-WRIS basin boundary shapefiles using DuckDB's `spatial` extension (`ST_Within`).
- **Missing Metadata & Vertical Datums**: Missing CWC `reference_datum`, `state`, and `basin_code` values are intentionally preserved as `NULL` and flagged (`datum_missing_flag`) so HEC-RAS boundary exports never silently assume an unverified datum.
- **Next Steps**: Execute 10-year IMD + CWC runs locally via `make data && make pipeline && make bench`, populate verified flood events with primary-source URLs, verify rating curves for stations lacking discharge records, and connect HEC-RAS 2D outputs to fast flood-inundation surrogate modeling.
