# IndiaFloodLake: Technical Report
**Indian Flood and Rainfall Data Lakehouse Architecture, Data Quality, and Empirical Evaluation**

---

## Abstract

Flood-relevant hydrological data in India is fragmented across meteorological and river-monitoring agencies, creating substantial manual preprocessing overhead for hydraulic engineers building flood models such as HEC-RAS. **IndiaFloodLake** implements an end-to-end Medallion Lakehouse (Bronze, Silver, Gold) backed by Apache Parquet, DuckDB, dbt, and Apache Airflow to unify India Meteorological Department (IMD) 0.25° daily gridded rainfall with Central Water Commission (CWC / India-WRIS) river water-level and discharge observations. This report documents the schema design, data-quality safeguards, hydraulic export validation, and three reproducible experiments evaluating storage/query scaling, real-world data anomalies, and antecedent rainfall-to-peak stage lag in the Cauvery River Basin.

---

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Data Sources & Provenance

1. **IMD 0.25° Daily Gridded Rainfall**: Accessed via `imdlib` (`make data`) or manual NetCDF/CSV upload from IMD Pune (`mausam.imd.gov.in`). Covers a 129 × 135 latitude-longitude grid (~64M grid-days over 10 years for all-India). Missing and ocean cells are encoded as `-999.0` and mapped strictly to SQL `NULL`.
2. **CWC / India-WRIS River Gauges**: Unclassified hydrological observation data downloaded from `indiawris.gov.in` (Cauvery stations including Biligundlu, Mettur Dam Inflow, Bhavani Sangamam, Musiri, and Grand Anicut / Kallanai). Daily observations standardize water level (m above reference datum) and discharge (m³/s where available).
3. **Curated Historical Flood Events**: 12 verified South Indian & Cauvery flood events (2015–2025) stored in `ingestion/data/historical_flood_events.csv` with official agency links.

---

## 3. Architecture & Design Decisions

### 3.1 Why Medallion (Bronze / Silver / Gold)?
- **Bronze** preserves immutable source files plus audit columns (`ingestion_id`, `source_file`, `ingested_at`, `source_url`) and isolates invalid rows in `bronze/rejects/` with explicit `reject_reason` tags so data-quality metrics remain auditable.
- **Silver** (`dbt` staging) enforces idempotent deduplication, Indian coordinate validation (`6°N–38°N, 68°E–98°E`), ocean-cell removal, unit standardization, and strict SQL `NULL` preservation.
- **Gold** (`dbt` marts) materializes query-optimized Parquet files and a DuckDB Star Schema feeding both the interactive dashboard and HEC-RAS exporter.

### 3.2 Why DuckDB + Parquet?
Analytical flood queries aggregate millions of grid-days across time windows while operating on commodity laptops or single-node containers. DuckDB's vectorized columnar execution over Apache Parquet provides orders-of-magnitude faster scans than CSV without cluster administration overhead.

### 3.3 Why Separate Fact Grains?
Rainfall (`fact_rainfall_grid_daily`) is recorded at `(date_key, grid_key)` grain, whereas river gauges (`fact_river_daily`) operate at `(date_key, station_key)` grain. Combining them into a single table before basin aggregation causes fan-out duplication errors. Joining only in Gold summaries (`gold_rainfall_river_comparison`, `gold_event_rainfall_lag`) preserves exact hydrological mass balance.

---

## 4. Data Quality & Hydraulic Export Safeguards

- **Zero-Imputation Ban**: Missing IMD (`-999.0`) and CWC sensor gaps are never coerced to `0`.
- **Automated `dbt` & SQL Checks**: Primary key uniqueness, referential integrity, physical bounds (`[0, 1000]` mm/day), stage-jump anomaly detection (`> 4.5 m/day`), and a custom warning test verifying danger-level crossings follow antecedent rainfall or documented events.
- **HEC-RAS Guardrails**: `hecras/export.py` and `/api/hecras/export` refuse to substitute water-level stage (m) as discharge (m³/s), require explicit vertical datum verification (MSL / GTS / Local), and annotate precipitation series as valid only for 2D Rain-on-Grid or HEC-HMS hydrologic routing.

---

## 5. Experiments & Reproducible Benchmarks (`make bench`)

Populate the tables below with your local `experiments/results/*.json` outputs after running `make data && make pipeline && make bench` on 10 years of IMD data:

- **Experiment 1 (`bench_formats.py`)**: Storage (MB) & 5-run median query latency across CSV, Parquet, Year-Partitioned Parquet, and DuckDB Star Schema for `Q1`, `Q2`, and `Q3`.
- **Experiment 2 (`quality_report.py`)**: Counts and percentages of rejected/flagged rows per layer with concrete station gap examples.
- **Experiment 3 (`event_analysis.py`)**: Basin 3-day vs 7-day antecedent rainfall correlations and rainfall-to-peak lag (days) per flood event.

---

## 6. Limitations & Future Work

1. Year-based Hive partitioning accelerates single-year queries (`Q1`) but does not prune partitions for single-cell multi-year scans (`Q3`); future layouts can cluster/sort by `(basin_code, grid_key, obs_date)`.
2. Unverified illustrative warning/danger thresholds in sample records must be replaced with official CWC station flood forecasting bulletins before operational deployment.
3. Future iterations will pair HEC-RAS 2D outputs with surrogate flood-depth models for sub-minute inundation screening.

---

## 7. References

- India Meteorological Department (IMD) Pune — 0.25° × 0.25° Daily Gridded Rainfall Archive: https://www.imdpune.gov.in/
- Central Water Commission (CWC) & India-WRIS: https://indiawris.gov.in/
- USACE HEC-RAS Hydraulic Reference Manual v6.x: https://www.hec.usace.army.mil/software/hec-ras/
- DuckDB Analytical SQL Engine: https://duckdb.org/
