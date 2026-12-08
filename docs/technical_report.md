# IndiaFloodLake: Technical Report
**Indian Flood and Rainfall Data Lakehouse Architecture, Data Quality, and Empirical Evaluation**

> **Status:** All figures below come from the real-data run on 2026-12-08/09 (provenance in `data/raw/MANIFEST.csv`, measured outputs in `experiments/results/*.json`). Nothing is estimated; values that were not measured are stated as such.

---

## Abstract

Flood-relevant hydrological data in India is fragmented across meteorological and river-monitoring agencies, creating manual preprocessing overhead for hydraulic engineers building flood models such as HEC-RAS. **IndiaFloodLake** implements an end-to-end Medallion Lakehouse (Bronze, Silver, Gold) using Python, Apache Parquet, DuckDB (`spatial` extension), dbt and a read-only Streamlit dashboard (an Apache Airflow DAG is included as code but was not executed, because Airflow does not run natively on Windows) to unify India Meteorological Department (IMD) 0.25° daily gridded rainfall with Central Water Commission (CWC / India-WRIS) river water-level observations. Applied to the Cauvery basin, the warehouse holds 1,048,698 rainfall cell-days (2014–2024, 113 of 261 land cells inside the official Cauvery polygon) and 9,010 daily water levels from three CWC gauges (2015-06 → 2025-01), each the daily mean of hourly readings. Building it exposed three silent failures that tests on empty tables would not catch: basin polygons in a projected CRS (EPSG:7755) that matched no lon/lat cell, India-WRIS exports mixing MSL and gauge-zero series in one sheet, and 241 physically implausible daily levels (2.675 %), which are now flagged rather than deleted. Parquet stored the rainfall fact ~12.5× smaller than CSV and answered the benchmark queries 7.5–14× faster in DuckDB; Spark was not benchmarked. Basin-mean rainfall correlated only weakly with gauge stage (r = 0.07–0.11), consistent with reservoir-controlled flow downstream of Mettur.

---

## 1. Problem Statement

Flood-relevant data in India is spread across IMD (rainfall grids, NetCDF/binary) and CWC/India-WRIS (river gauges, manual downloads), in different formats, with gaps and errors. Engineers who build hydraulic models such as HEC-RAS spend days cleaning it by hand. IndiaFloodLake ingests, validates and joins it into one warehouse and exports model-ready series.

---

## 2. Data Sources & Provenance

All files were downloaded on 2026-12-08 and are logged in `data/raw/MANIFEST.csv`; checksums are SHA-256 of the raw files.

1. **IMD 0.25° Daily Gridded Rainfall**: Acquired via `imdlib` (`make data`) from IMD Pune (`https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_Bin.html`, binary `.grd`). Sentinel `-999.0` represents missing or ocean cells and is mapped strictly to SQL `NULL`.
   - Years downloaded: 2014–2024 (11 yearly files; 1,145,130 cell-days in the Cauvery bounding box, of which 96,432 were `-999` and stored as `NULL`)
   - Land cells inside vs outside the official Cauvery polygon (`ST_Within`): 113 inside, 148 outside (of 261 land cells in the box; 254 fall in some basin, 7 in none)
2. **Official NWIC / India-WRIS Basin Boundary Polygons**: Downloaded from the National Water Data Portal (`https://nwdp.nwic.gov.in/` — `basin_cwc_geojson.zip`), staged via `ingestion/boundaries.py`, and joined in DuckDB with `ST_Within` so neighbouring Kerala west-flowing and Palar cells are never counted inside Cauvery totals.
   - Boundary file SHA-256 `ff76ff0a1736f5b811759218d17578f0d76d38a07cff9e7fda6826e868ff5657`, 22 basin features, declared CRS EPSG:7755 (WGS 84 / India NSF LCC, metres). `ingestion/boundaries.py` reprojects to EPSG:4326 with DuckDB `ST_Transform` using the file's own `crs` member; before this fix every rainfall cell received a `NULL` basin.
3. **CWC / India-WRIS River Gauges**: Hourly "River Water Level" `.xlsx` exports from `https://indiawris.gov.in/` (`data/raw/nwic_xlsx/`), converted to daily CSVs in `data/raw/cwc/` by `scripts/convert_nwic_xlsx.py`. Discharge was not downloaded.
   - Stations downloaded & date ranges (after keeping the HHS series only):

     | Station | CWC code | Daily rows | Coverage | xlsx SHA-256 |
     |---|---|---|---|---|
     | Urachikottai | `009-srdcbe` | 3,385 | 2015-06-01 → 2025-01-01 | `23f7beba…f04587` |
     | Kodumudi | `011-SRDCBE` | 3,373 | 2015-06-01 → 2025-01-01 | `9242a417…be06f` |
     | Grand Anicut | `0026-srdcbe` | 2,252 | 2016-09-26 → 2024-12-31 | `14a3cb67…d5ada` |
   - Daily observation convention: **daily mean of the hourly/sub-daily readings** (Kodumudi and Urachikottai have a median of 48 raw rows per day across all series; Grand Anicut 2). India-WRIS sheets mix several series under one table — HHS (manual staff gauge, m above MSL), HZS (staff gauge above gauge zero, m), HZF (the same in feet) and HHT (INSAT telemetry). Averaging them together produced meaningless levels (e.g. ~62 m at Kodumudi, whose MSL level is ~123 m), so the converter keeps exactly one code, HHS, before averaging. `--daily max` and `--daily 0800` are available alternatives but were not used.
4. **Verified Historical Flood Events**: Manually curated in `ingestion/data/historical_flood_events.csv` with one verified primary-source report or news article URL per row (generic agency homepages are rejected at ingestion).
   - Events included (9): CAU-2018-07, CAU-2018-08, CAU-2019-08, CAU-2021-11A, CAU-2021-11B, CAU-2022-07, CAU-2022-08, CAU-2022-10, CAU-2024-07 (2018-07-22 → 2024-08-06), each with a specific news or CWC report URL. A second manual check of each URL's dates is still in progress.

---

## 3. Architecture & Design Decisions

### 3.1 Medallion Layering (Bronze / Silver / Gold)
- **Bronze (`ingestion/`)**: Archives original files untouched in `data/raw/`, stages official India-WRIS basin polygons (`boundaries/basins.geojson`), writes audit columns (`ingestion_id`, `source_file`, `ingested_at`, `source_url`), enforces SHA-256 checksum idempotency, partitions IMD rainfall by year (`lakehouse/bronze/imd_rain/year=YYYY/part.parquet`), and routes invalid rows to `lakehouse/bronze/rejects/` with `reject_reason`.
- **Silver (`dbt/models/staging/`)**: Materialized as tables (`stg_rainfall_daily`, `stg_river_daily`, `stg_flood_events`). Removes ocean cells, deduplicates keys, enforces India coordinate bounds (`6–38°N, 68–98°E`), joins grid cells to official basin polygons using DuckDB's `spatial` extension (`ST_Within(ST_Point(longitude, latitude), geom)`), leaves unmatched cells as `NULL`, and preserves missing river metadata/datums as `NULL` with explicit flags (`datum_missing_flag`, `metadata_incomplete_flag`).
- **Gold (`dbt/models/marts/`)**: Materialized as a Star Schema (`dim_date`, `dim_basin`, `dim_grid`, `dim_station`, `fact_rainfall_daily`, `fact_river_daily`) plus summary marts (`gold_basin_daily_rainfall`, `gold_station_warning_days`, `gold_event_rainfall_lag`).

### 3.2 Fact Grain Separation & Complete Calendar Window Semantics
- Rainfall (`fact_rainfall_daily`) is stored at `(date_key, grid_key)` grain, while river gauges (`fact_river_daily`) are stored at `(date_key, station_key)` grain to prevent many-to-many join fan-out.
- Rolling 3-day and 7-day rainfall totals in `gold_basin_daily_rainfall` use calendar `RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW` and `INTERVAL 6 DAY PRECEDING AND CURRENT ROW` without `COALESCE(rainfall_mm, 0)` and emit `NULL` whenever `valid_days_in_3d_window < 3` or `valid_days_in_7d_window < 7` so partial windows never silently deflate storm totals.

---

## 4. Data Quality & Hydraulic Export Safeguards

- **Zero-Imputation Policy**: Missing IMD (`-999.0`) and CWC sensor gaps stay SQL `NULL`. Stations without an official warning/danger level report `days_above_warning/danger = NULL` (unknown), never 0.
- **River QC flag**: `stg_river_daily.qc_flag = 'OUT_OF_RANGE'` when a daily level is more than 25 m (`var qc_max_dev_from_median_m`) from its station's median; the threshold sits in an empty gap of the observed deviation distribution. The raw value is kept in `water_level_raw_m`; `water_level_m` (used by every Gold model) is `NULL` for flagged days. Nothing is deleted.
- **dbt Test Suite (`dbt/models/schema.yml` & `dbt/tests/`)**: Primary key uniqueness, `not_null`, fact-to-dimension foreign-key `relationships`, a `warn` check on missing vertical `reference_datum`, and `assert_danger_level_preceded_by_rain.sql` (warning-only, checking complete 3-day windows).
- **HEC-RAS Export (`hecras/export.py`)**: Writes CSV and `.u01`-style files (10 fixed-width 8-character values per line). Queries the dbt Star Schema, keeps water-level stage (`m`) strictly distinct from discharge (`m³/s`), reads `dim_station.reference_datum` directly (refusing to guess `"MSL (m)"` when missing unless explicitly passed via `--datum`), and labels rainfall series strictly for 2D Rain-on-Grid or HEC-HMS routing.

---

## 5. Experiments & Results (`make bench`)

**Machine**: AMD Ryzen 5 5600H (6 cores / 12 threads), 15.3 GB RAM, KIOXIA 512 GB NVMe SSD, Windows 11 Home (build 26300). **Software**: Python 3.10.0, DuckDB 1.5.6, dbt-core 1.12.8 + dbt-duckdb 1.11.1. Steps were run by hand in pipeline order; the Airflow DAG was not executed.

### 5.1 Experiment 1 — Storage & Query Scaling

1,048,698 rainfall cell-days exported from the star schema to each layout; median of 5 runs; single-year filter 2024; Q3 on grid key 19.

| Layout (DuckDB) | Size (MB) | Q1a all years | Q1b 2024 only | Q2 top-10 | Q3 7-day rolling |
|---|---|---|---|---|---|
| CSV | 69.439 | 316.48 ms | 269.12 ms | 277.66 ms | 272.83 ms |
| Single Parquet | 5.535 | 42.22 ms | 20.75 ms | 20.03 ms | 26.93 ms |
| Year-partitioned Parquet | 5.422 | 46.35 ms | 18.51 ms | 22.65 ms | 24.40 ms |
| Star schema (warehouse) | 43.762 (whole DB file) | 40.92 ms | 10.08 ms | 12.83 ms | 17.27 ms |

Parquet is ~12.5× smaller than CSV and 7.5–14× faster. Year partitioning gives only a small gain on the single-year query (18.51 vs 20.75 ms) and is slightly slower on the full scan: at ~5.5 MB the dataset is far too small for file pruning to matter. The warehouse size covers every table, so it is not a like-for-like storage comparison. **PySpark was not measured**: on native Windows it needs unofficial `winutils.exe`/`hadoop.dll` builds for its bundled Hadoop 3.5.0, which were not installed; the JSON records `measured: false` and no Spark timings.

### 5.2 Experiment 2 — Real-World Data Quality & Rejects

| Check | Result |
|---|---|
| Bronze rejects (IMD / CWC) | 0 / 0 |
| Silver rainfall rows · NULL % | 1,048,698 · 0.0 % (ocean cells removed) |
| Rows outside every basin polygon | 28,126 (2.682 %) |
| Land cells in some basin / total | 254 / 261 (Cauvery: 113) |
| Silver river rows | 9,010 |
| QC `OUT_OF_RANGE` (= all NULL levels) | 241 (2.675 %): Urachikottai 240, Grand Anicut 1 |
| NULL discharge | 100 % (not downloaded) |
| Missing datum | 0 % |
| Unreported calendar days within each station's span | Grand Anicut 768 of 3,019 · Urachikottai 358 of 3,503 · Kodumudi 130 of 3,503 |

The flagged values are clearly not river levels at those gauges: 226 Urachikottai days at 3.7–6.4 m (its MSL median is 158.7 m; they resemble gauge-zero readings filed under the MSL code), a single 330.44 m value, 12 days near 193 m in January 2018 and one 106.7 m day; at Grand Anicut one 29.6 m day against a 59.2 m median. Borderline values 15–25 m from the median (21 Kodumudi days at 140–145 m, 5 Urachikottai days at 176–182 m) are kept, because they may be genuine high flows.

### 5.3 Experiment 3 — Flood-Event Rainfall-to-Peak Lag

Over 3,432 paired days (no partial 3-/7-day windows had to be excluded), the Pearson correlation between Cauvery basin-mean rainfall and daily peak water level is 0.070 at lag 0, 0.077 / 0.080 / 0.076 at lags 1–3 days, 0.094 for the complete 3-day total and 0.114 for the complete 7-day total.

For the 9 events, 25 event × station lags were computed (Grand Anicut has no readings in July–August 2018). Lags range from −4 to +11 days with a median of 2 days; 7 of 25 are negative, i.e. the gauge peaked before the basin's 3-day rainfall peak inside the event window.

| Event | Lag (days): Grand Anicut / Urachikottai / Kodumudi |
|---|---|
| CAU-2018-07 | – / −2 / −1 |
| CAU-2018-08 | – / 2 / 1 |
| CAU-2019-08 | 10 / 11 / 11 |
| CAU-2021-11A | 3 / 6 / 6 |
| CAU-2021-11B | 6 / −3 / −2 |
| CAU-2022-07 | 5 / −4 / −4 |
| CAU-2022-08 | −1 / 2 / 2 |
| CAU-2022-10 | 2 / 1 / 1 |
| CAU-2024-07 | 7 / 0 / 1 |

The relationship is weak. These Tamil Nadu gauges lie downstream of Mettur dam, so their stage follows reservoir releases driven largely by rain in Karnataka, not by the basin-mean daily rainfall. The negative lags show that a "peak rain → peak stage within the event window" rule cannot represent this routing. Grand Anicut lags are unreliable because of its flat-lined record (§6).

---

## 6. Limitations

1. CWC/India-WRIS gauge downloads remain manual due to portal authentication and download controls.
2. Spatial containment operates on IMD 0.25° cell centers (`ST_Point(longitude, latitude)`); area-weighted fractional cell intersection near narrow watershed ridges is left for future work.
3. **Mixed source series**: India-WRIS exports combine MSL, gauge-zero (m and feet) and telemetry series; only HHS (MSL) is used. Any future download must be checked for the same issue.
4. **Flat-lined gauge**: Grand Anicut reads 64.3102 m for 243 consecutive readings (2018-06-02 → 2019-08-06, with gaps) and exactly 59.208 m on 1,400 of 2,252 days. The median-based QC rule does not catch repeated values, so its levels and event peaks should not be trusted.
5. **Unverified datum and no warning levels**: "MSL (m)" is taken from the India-WRIS description, not an official CWC datum sheet; no station has official warning/danger levels, so exceedance counts are `NULL`.
6. **Stage only**: no discharge was downloaded, so the HEC-RAS export is a stage boundary only; its flow block is all `NULL`.
7. **Weak rainfall–stage signal and negative lags** (Experiment 3): reservoir releases dominate. Dam-release or upstream (Karnataka) rainfall features would be needed for a predictive model.
8. **Not executed on this machine**: the PySpark benchmark (needs winutils on Windows) and the Airflow DAG (Airflow does not run natively on Windows). Both are expected to work under WSL2 or Docker but were not tested.
9. **Small benchmark**: at ~5.5 MB of Parquet the storage benchmark cannot show partition-pruning benefits that appear at larger scales.

---

## 7. References

- India Meteorological Department (IMD) Pune — 0.25° × 0.25° Daily Gridded Rainfall: https://www.imdpune.gov.in/cmpg/Griddata/Rainfall_25_Bin.html
- National Water Informatics Centre (NWIC) — National Water Data Portal (Basin Polygons): https://nwdp.nwic.gov.in/
- Central Water Commission (CWC) / India-WRIS: https://indiawris.gov.in/
- USACE HEC-RAS Hydraulic Reference Manual: https://www.hec.usace.army.mil/software/hec-ras/
- DuckDB Spatial Extension Documentation: https://duckdb.org/docs/extensions/spatial/overview.html
- dbt-duckdb Adapter: https://github.com/duckdb/dbt-duckdb
