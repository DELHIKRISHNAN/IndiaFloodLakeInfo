-- Gold Fact Table: Daily river gauge observations
-- Grain: 1 row per (date_key, station_key) — station x day
-- Water level (m) and discharge (m3/s) are strictly separated and nullable.

SELECT
    d.date_key,
    s.station_key,
    r.water_level_m AS water_level,          -- QC-passed only (NULL if missing or flagged)
    r.water_level_raw_m AS water_level_raw,  -- as received, for audit
    r.qc_flag,
    r.discharge_cumecs AS discharge,
    CASE WHEN r.water_level_m IS NULL THEN 0 ELSE 1 END AS observation_count,
    r.datum_missing_flag,
    r.ingestion_id
FROM {{ ref('stg_river_daily') }} r
INNER JOIN {{ ref('dim_date') }} d
    ON r.obs_date = d.full_date
INNER JOIN {{ ref('dim_station') }} s
    ON r.station_id = s.station_id
