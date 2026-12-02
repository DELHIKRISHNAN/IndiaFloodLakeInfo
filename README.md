# IndiaFloodLake — Indian Flood and Rainfall Data Lakehouse

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Architecture

```
+-----------------------------------+      +------------------------------------+
| IMD 0.25-deg Rainfall (.grd/.nc)  |      | CWC / India-WRIS River Gauges (CSV)|
| via imdlib / manual portal export |      | + Curated Flood Events Catalog     |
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
| - Missing values (-999.0 / sensor gaps) mapped strictly to SQL NULL (never 0) |
| - Units standardized: mm/day, water level (m above datum), discharge (m3/s)   |
+---------------------------------------+---------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
| GOLD LAYER & STAR SCHEMA WAREHOUSE  (DuckDB + Apache Parquet)                 |
| - Dimensions: dim_date, dim_basin, dim_grid, dim_station                      |
| - Facts: fact_rainfall_grid_daily (cell x day), fact_river_daily (stn x day)  |
| - Marts: basin daily/monthly rainfall, 3d/7d rolling rain, event peak lag     |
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

| Source | Dataset | Access Mechanism | Licence & Notes |
|---|---|---|---|
| **IMD** ([mausam.imd.gov.in](https://mausam.imd.gov.in/)) | 0.25° × 0.25° Daily Gridded Rainfall (All India / Cauvery) | Python `imdlib` (`make data`) or manual NetCDF/CSV upload | IMD Pune open gridded rainfall archive. Sentinel `-999.0` represents missing/ocean cells and is strictly converted to SQL `NULL`. |
| **CWC / India-WRIS** ([indiawris.gov.in](https://indiawris.gov.in/)) | Daily River Water Level & Discharge at Hydrological Observation Stations | Unclassified CWC download via India-WRIS portal + CSV ingestion | Recorded in `data/raw/MANIFEST.csv`. Daily observation represents the 08:00 IST gauge reading (or daily mean where reported). Gaps are retained as `NULL`. |
| **Curated Flood Events** (`ingestion/data/historical_flood_events.csv`) | Historical Indian & Cauvery Basin Flood Events (2015–2025) | Hand-curated CSV with official IMD/CWC/NDMA source URLs | Each row links directly to an official agency bulletin or report. |

> **Important Distinction**: The web preview boots with a clearly labelled `SAMPLE_SEED` dataset for immediate UI verification. All real datasets uploaded via the UI or ingested via `make pipeline` are explicitly tagged `USER_UPLOADED_IMD` / `USER_UPLOADED_CWC` and documented in `data/raw/MANIFEST.csv`.

---

## 4. Key Experimental Results (`make bench`)

Reproduce all three experiments locally after downloading 10 years of IMD data (`make data && make pipeline && make bench`). Outputs are written to `experiments/results/*.json`:

1. **Experiment 1 — Storage & Query Scaling (`experiments/bench_formats.py`)**: Measures storage footprint (MB) and 5-run median latency across CSV, single Parquet, year-partitioned Parquet, and DuckDB Star Schema for `Q1` (basin monthly total), `Q2` (top-10 wettest days), and `Q3` (7-day rolling max for one cell).
2. **Experiment 2 — Data Quality & Rejects (`experiments/quality_report.py`)**: Audits rejected and flagged records by category (missing `NULL` preservation, duplicates, out-of-bounds coordinates, negative discharge, sensor gaps).
3. **Experiment 3 — Flood-Event Rainfall-to-Peak Lag (`experiments/event_analysis.py`)**: Evaluates 3-day vs 7-day antecedent basin rainfall against downstream CWC gauge water-level peaks and computes rainfall-to-peak lag in days.

---

## 5. How to Run

### Web Dashboard & Live DuckDB Lakehouse (Node + TypeScript + DuckDB)

```bash
npm install
npm run dev
# Opens IndiaFloodLake on http://localhost:3000
```

### Python Data Engineering Pipeline (IMD + CWC + dbt + Experiments + HEC-RAS)

```bash
make install     # Install Python dependencies (duckdb, pyarrow, imdlib, dbt-duckdb, pytest)
make data        # Download real 2014-2024 IMD 0.25-deg rainfall via imdlib into data/raw/imd/
make pipeline    # Run Bronze ingestion -> dbt staging -> dbt test -> dbt marts -> dbt test
make test        # Run pytest ingestion tests + dbt schema & quality tests
make bench       # Run Experiments 1, 2, and 3 and save JSON results
make hecras      # Export validated HEC-RAS DSS CSV / .u01 boundary files into exports/
```

---

## 6. Repository Structure

```text
IndiaFloodLake/
├── Makefile                          # Single-command workflow: data, pipeline, test, bench, hecras
├── requirements.txt                  # Python 3.11 data engineering stack
├── package.json                      # Interactive web dashboard + DuckDB Node API
├── server.ts                         # Express + Vite full-stack server (port 3000)
├── data/raw/MANIFEST.csv             # Raw source provenance log (raw binaries git-ignored)
├── ingestion/
│   ├── imd_rainfall.py               # imdlib download + -999->NULL + partitioned Bronze Parquet + rejects
│   ├── cwc_river.py                  # India-WRIS CSV -> Bronze Parquet + rejects + SHA-256 idempotency
│   ├── events.py                     # Curated flood event list -> Bronze Parquet
│   └── data/historical_flood_events.csv
├── dbt/
│   ├── dbt_project.yml & profiles.yml
│   ├── models/staging/               # Silver: stg_rainfall_daily, stg_river_daily, stg_flood_events
│   ├── models/marts/                 # Gold: star schema & gold_event_rainfall_lag
│   ├── models/schema.yml             # dbt not_null, unique, and referential tests
│   └── tests/                        # Custom hydrological warning check
├── airflow/dags/
│   └── indiafloodlake_medallion_dag.py  # Real 9-task Airflow DAG (download -> ingest -> dbt -> HEC-RAS)
├── hecras/export.py                  # Standalone Gold -> HEC-RAS boundary exporter
├── experiments/                      # bench_formats.py, quality_report.py, event_analysis.py, README.md
├── backend/                          # TypeScript DuckDB warehouse & REST API powering the web UI
├── src/                              # React + TypeScript + Recharts + Leaflet 11-module dashboard
├── tests/                            # pytest unit tests & tiny real-structure fixtures
└── docs/technical_report.md          # Technical report draft (4-6 page structure)
```

---

## 7. Data Model (Star Schema)

| Table | Role | Grain / Primary Key | Key Attributes |
|---|---|---|---|
| `dim_date` | Dimension | 1 row per calendar day (`date_key`) | `full_date`, `day`, `month`, `year`, `season` (SW/NE Monsoon, Winter, Pre-Monsoon) |
| `dim_basin` | Dimension | 1 row per river basin (`basin_key`) | `basin_code`, `basin_name`, `state`, `area_sq_km`, `primary_river` |
| `dim_grid` | Dimension | 1 row per 0.25° IMD cell (`grid_key`) | `latitude`, `longitude`, `grid_resolution`, `district_name`, `basin_key` |
| `dim_station` | Dimension | 1 row per CWC gauge (`station_key`) | `station_id`, `station_name`, `river_name`, `warning_level_m`, `danger_level_m`, `reference_datum` |
| `fact_rainfall_grid_daily` | Fact | **Cell × Day** `(date_key, grid_key)` | `basin_key`, `rainfall_mm` (nullable), `data_origin`, `source_quality_flag` |
| `fact_river_daily` | Fact | **Station × Day** `(date_key, station_key)` | `water_level`, `max_water_level`, `min_water_level`, `discharge`, `observation_count` |

---

## 8. Limitations and Next Steps

- **Manual CWC/India-WRIS Downloads**: India-WRIS does not offer a stable unauthenticated bulk REST endpoint for all CWC stations; downloads are logged in `data/raw/MANIFEST.csv` and ingested via file upload or `make pipeline`.
- **Partition Pruning Trade-offs**: Hive partitioning by `year` improves annual and seasonal basin queries but does not accelerate single-grid multi-year window queries (`Q3`), which scan across all year directories unless clustered by `(grid_key, obs_date)`.
- **Next Steps**: Integrate automated rating-curve verification for stations lacking direct discharge measurements, train surrogate fast flood-inundation models from HEC-RAS 2D outputs, and explore verifiable data provenance anchoring for parametric flood insurance triggers.
