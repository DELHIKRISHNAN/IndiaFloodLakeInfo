-- Silver Layer: Cleaned, deduplicated CWC / India-WRIS daily river observations
-- Grain: one row per (station_id, obs_date) using 08:00 IST reading or daily mean (stated per source in MANIFEST.csv).
-- Missing basin, state, datum, water_level_m, or discharge_cumecs stay strictly NULL and are flagged;
-- NEVER invent a default datum (e.g. 'MSL (m)') or default basin/state.
-- QC: qc_flag = 'OUT_OF_RANGE' when a daily level lies more than var('qc_max_dev_from_median_m')
-- metres from that station's all-time median (e.g. gauge-zero readings filed as MSL, typing
-- errors such as 330 m at an ~159 m gauge). Flagged values are kept in water_level_raw_m and
-- removed (set NULL) from water_level_m so Gold never uses them. Nothing is deleted.

WITH raw_cwc AS (
    SELECT
        NULLIF(TRIM(CAST(station_id AS VARCHAR)), '') AS station_id,
        NULLIF(TRIM(CAST(station_name AS VARCHAR)), '') AS station_name,
        NULLIF(TRIM(CAST(river_name AS VARCHAR)), '') AS river_name,
        NULLIF(UPPER(TRIM(CAST(basin_name AS VARCHAR))), '') AS basin_code,
        NULLIF(TRIM(CAST(state AS VARCHAR)), '') AS state_name,
        ROUND(CAST(latitude AS DOUBLE), 4) AS latitude,
        ROUND(CAST(longitude AS DOUBLE), 4) AS longitude,
        CAST(obs_date AS DATE) AS obs_date,
        CASE
            WHEN water_level_m IN (-999.0, -9999.0) THEN NULL
            ELSE CAST(water_level_m AS DOUBLE)
        END AS water_level_m,
        CASE
            WHEN discharge_cumecs IN (-999.0, -9999.0) THEN NULL
            ELSE CAST(discharge_cumecs AS DOUBLE)
        END AS discharge_cumecs,
        CAST(warning_level_m AS DOUBLE) AS warning_level_m,
        CAST(danger_level_m AS DOUBLE) AS danger_level_m,
        NULLIF(TRIM(CAST(datum AS VARCHAR)), '') AS reference_datum,
        ingestion_id,
        source_file,
        CAST(ingested_at AS TIMESTAMP) AS ingested_at,
        ROW_NUMBER() OVER (
            PARTITION BY NULLIF(TRIM(CAST(station_id AS VARCHAR)), ''), CAST(obs_date AS DATE)
            ORDER BY CAST(ingested_at AS TIMESTAMP) DESC
        ) AS rn
    FROM read_parquet('{{ env_var("DBT_BRONZE_DIR", "../lakehouse/bronze") }}/cwc_river/part.parquet')
    WHERE NULLIF(TRIM(CAST(station_id AS VARCHAR)), '') IS NOT NULL
      AND CAST(latitude AS DOUBLE) BETWEEN 6.0 AND 38.0
      AND CAST(longitude AS DOUBLE) BETWEEN 68.0 AND 98.0
),
deduped AS (
    SELECT *, MEDIAN(water_level_m) OVER (PARTITION BY station_id) AS station_median_wl_m
    FROM raw_cwc
    WHERE rn = 1
),
qc AS (
    SELECT
        *,
        CASE
            WHEN water_level_m IS NULL THEN NULL
            WHEN ABS(water_level_m - station_median_wl_m) > {{ var('qc_max_dev_from_median_m', 25) }} THEN 'OUT_OF_RANGE'
            ELSE 'OK'
        END AS qc_flag
    FROM deduped
)
SELECT
    station_id,
    station_name,
    river_name,
    basin_code,
    state_name,
    latitude,
    longitude,
    obs_date,
    CASE WHEN qc_flag = 'OUT_OF_RANGE' THEN NULL ELSE water_level_m END AS water_level_m,
    water_level_m AS water_level_raw_m,
    qc_flag,
    ROUND(station_median_wl_m, 3) AS station_median_wl_m,
    discharge_cumecs,
    warning_level_m,
    danger_level_m,
    reference_datum,
    (reference_datum IS NULL) AS datum_missing_flag,
    (basin_code IS NULL OR state_name IS NULL) AS metadata_incomplete_flag,
    ingestion_id,
    source_file,
    ingested_at
FROM qc

