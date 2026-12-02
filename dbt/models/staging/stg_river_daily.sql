-- Silver Layer: Cleaned, deduplicated CWC / India-WRIS daily river observations
-- Grain: one row per (station_id, obs_date) using 08:00 IST reading or daily mean
-- Units standardized: water_level_m (m above reference datum), discharge_cumecs (m3/s)

WITH raw_cwc AS (
    SELECT
        TRIM(CAST(station_id AS VARCHAR)) AS station_id,
        TRIM(CAST(station_name AS VARCHAR)) AS station_name,
        TRIM(CAST(river_name AS VARCHAR)) AS river_name,
        UPPER(TRIM(COALESCE(CAST(basin_name AS VARCHAR), 'CAUVERY'))) AS basin_code,
        TRIM(COALESCE(CAST(state AS VARCHAR), 'Tamil Nadu')) AS state_name,
        ROUND(CAST(latitude AS DOUBLE), 4) AS latitude,
        ROUND(CAST(longitude AS DOUBLE), 4) AS longitude,
        CAST(obs_date AS DATE) AS obs_date,
        CAST(water_level_m AS DOUBLE) AS water_level_m,
        CAST(discharge_cumecs AS DOUBLE) AS discharge_cumecs,
        COALESCE(CAST(datum AS VARCHAR), 'MSL (m)') AS reference_datum,
        ingestion_id,
        source_file,
        CAST(ingested_at AS TIMESTAMP) AS ingested_at,
        ROW_NUMBER() OVER (
            PARTITION BY TRIM(CAST(station_id AS VARCHAR)), CAST(obs_date AS DATE)
            ORDER BY CAST(ingested_at AS TIMESTAMP) DESC
        ) AS rn
    FROM read_parquet('../lakehouse/bronze/cwc_river/part.parquet')
    WHERE station_id IS NOT NULL
      AND CAST(latitude AS DOUBLE) BETWEEN 6.0 AND 38.0
      AND CAST(longitude AS DOUBLE) BETWEEN 68.0 AND 98.0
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
    water_level_m,
    discharge_cumecs,
    reference_datum,
    ingestion_id,
    source_file,
    ingested_at
FROM raw_cwc
WHERE rn = 1
