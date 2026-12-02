-- Gold Dimension: CWC / India-WRIS river gauge stations
-- Keeps reference_datum, warning_level_m, and danger_level_m strictly NULL when absent in source files.

WITH latest_meta AS (
    SELECT
        station_id,
        station_name,
        river_name,
        basin_code,
        state_name,
        latitude,
        longitude,
        warning_level_m,
        danger_level_m,
        reference_datum,
        datum_missing_flag,
        ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY obs_date DESC, ingested_at DESC) AS rn
    FROM {{ ref('stg_river_daily') }}
)
SELECT
    ROW_NUMBER() OVER (ORDER BY m.station_id)::INTEGER AS station_key,
    m.station_id,
    m.station_name,
    m.river_name,
    m.latitude,
    m.longitude,
    b.basin_key,
    m.basin_code,
    m.state_name,
    m.warning_level_m,
    m.danger_level_m,
    m.reference_datum,
    m.datum_missing_flag
FROM latest_meta m
LEFT JOIN {{ ref('dim_basin') }} b
    ON m.basin_code = b.basin_code
WHERE m.rn = 1
ORDER BY station_key
