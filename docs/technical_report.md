# IndiaFloodLake: Technical Report (Draft Template)
**Indian Flood and Rainfall Data Lakehouse Architecture, Data Quality, and Empirical Evaluation**

> **Draft Notice:** This document is a structured outline prepared prior to running the 10-year real-data pipeline (`make data && make pipeline && make bench`). All `[PENDING]` placeholders below must be populated strictly from verified local downloads logged in `data/raw/MANIFEST.csv` and measured outputs in `experiments/results/*.json`.

---

## Abstract

Flood-relevant hydrological data in India is fragmented across meteorological and river-monitoring agencies, creating manual preprocessing overhead for hydraulic engineers building flood models such as HEC-RAS. **IndiaFloodLake** implements an end-to-end Medallion Lakehouse (Bronze, Silver, Gold) using Python, Apache Parquet, DuckDB, dbt, and Apache Airflow to unify India Meteorological Department (IMD) 0.25° daily gridded rainfall with Central Water Commission (CWC / India-WRIS) river water-level and discharge observations. *[PENDING: summarize measured dataset size, quality-check findings, and benchmark speedup once `make bench` is complete.]*

---

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Data Sources & Provenance

*[PENDING: update each item below with exact downloaded year spans, station names/IDs, download dates, and file checksums from `data/raw/MANIFEST.csv`.]*

1. **IMD 0.25° Daily Gridded Rainfall**: Acquired via `imdlib` (`make data`) from IMD Pune (`https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html`). Sentinel `-999.0` represents missing or ocean cells and is mapped strictly to SQL `NULL`.
   - Years downloaded: *[PENDING]*
   - Total grid-days before/after ocean cell removal: *[PENDING]*
2. **CWC / India-WRIS River Gauges**: Unclassified hydrological observation CSV downloads from `https://indiawris.gov.in/` placed in `data/raw/cwc/`.
   - Stations downloaded & date ranges: *[PENDING]*
   - Daily observation convention (08:00 IST vs daily mean): *[PENDING — verify from downloaded India-WRIS export]*
3. **Verified Historical Flood Events**: Manually curated in `ingestion/data/historical_flood_events.csv` with one verified primary-source report or news article URL per row.
   - Verified events included: *[PENDING]*

---

## 3. Architecture & Design Decisions

### 3.1 Medallion Layering (Bronze / Silver / Gold)
- **Bronze (`ingestion/`)**: Archives original files untouched in `data/raw/`, writes audit columns (`ingestion_id`, `source_file`, `ingested_at`, `source_url`), enforces SHA-256 checksum idempotency, partitions IMD rainfall by year (`lakehouse/bronze/imd_rain/year=YYYY/part.parquet`), and routes invalid rows to `lakehouse/bronze/rejects/` with `reject_reason`.
- **Silver (`dbt/models/staging/`)**: Materialized as tables (`stg_rainfall_daily`, `stg_river_daily`, `stg_flood_events`). Removes ocean cells, deduplicates keys, enforces India coordinate bounds (`6–38°N, 68–98°E`), leaves unassigned basins as `NULL` (never falling back to an arbitrary basin), and leaves missing river metadata/datums as `NULL` with explicit flags (`datum_missing_flag`, `metadata_incomplete_flag`).
- **Gold (`dbt/models/marts/`)**: Materialized as a Star Schema (`dim_date`, `dim_basin`, `dim_grid`, `dim_station`, `fact_rainfall_daily`, `fact_river_daily`) plus summary marts (`gold_basin_daily_rainfall`, `gold_station_warning_days`, `gold_event_rainfall_lag`).

### 3.2 Fact Grain Separation & Calendar Window Semantics
- Rainfall (`fact_rainfall_daily`) is stored at `(date_key, grid_key)` grain, while river gauges (`fact_river_daily`) are stored at `(date_key, station_key)` grain to prevent many-to-many join fan-out.
- Rolling 3-day and 7-day rainfall summaries in `gold_basin_daily_rainfall` use calendar `RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW` (3 calendar days) and `INTERVAL 6 DAY PRECEDING AND CURRENT ROW` (7 calendar days) without `COALESCE(rainfall_mm, 0)` so missing dates never stretch windows and missing observations are never silently treated as `0 mm`.

---

## 4. Data Quality & Hydraulic Export Safeguards

- **Zero-Imputation Policy**: Missing IMD (`-999.0`) and CWC sensor gaps stay SQL `NULL`.
- **dbt Test Suite (`dbt/models/schema.yml` & `dbt/tests/`)**: Primary key uniqueness, `not_null`, fact-to-dimension foreign-key `relationships`, a `warn` check on missing vertical `reference_datum`, and `assert_danger_level_preceded_by_rain.sql` (warning-only).
- **HEC-RAS Export (`hecras/export.py`)**: Keeps water-level stage (`m`) strictly distinct from discharge (`m³/s`), surfaces vertical datum metadata, and labels rainfall series strictly for 2D Rain-on-Grid or HEC-HMS routing.

---

## 5. Experiments & Results (`make bench`)

*[PENDING: Insert tables and charts directly from `experiments/results/experiment1_bench_formats.json`, `experiment2_quality_report.json`, and `experiment3_event_analysis.json` along with machine specs.]*

- **5.1 Experiment 1 — Storage & Query Scaling**: *[PENDING]*
- **5.2 Experiment 2 — Real-World Data Quality & Rejects**: *[PENDING]*
- **5.3 Experiment 3 — Flood-Event Rainfall-to-Peak Lag**: *[PENDING]*

---

## 6. Limitations

1. Basin assignment in `stg_rainfall_daily.sql` currently uses a Cauvery bounding envelope and leaves outside cells `NULL`; multi-basin all-India analysis requires joining India-WRIS basin boundary polygons via DuckDB's `spatial` extension (`ST_Within`).
2. CWC/India-WRIS gauge downloads remain manual due to portal authentication and download controls.
3. *[PENDING: Add empirical limitations discovered during Experiments 1–3.]*

---

## 7. References

- India Meteorological Department (IMD) Pune — 0.25° × 0.25° Daily Gridded Rainfall: https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_NetCDF.html
- Central Water Commission (CWC) / India-WRIS: https://indiawris.gov.in/
- USACE HEC-RAS Hydraulic Reference Manual: https://www.hec.usace.army.mil/software/hec-ras/
- DuckDB Documentation: https://duckdb.org/docs/
- dbt-duckdb Adapter: https://github.com/duckdb/dbt-duckdb
