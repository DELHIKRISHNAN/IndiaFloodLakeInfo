{{ config(severity = 'warn') }}

-- Custom Data Quality Check (warning only, does not halt pipeline):
-- Flags any gauge station day reporting at or above danger level without either:
--   (a) >= 60 mm of complete 3-day calendar antecedent basin rainfall (valid_days_in_3d_window = 3), OR
--   (b) a verified historical flood event in stg_flood_events.
-- Uses dbt ref() for dim_station, fact_river_daily, dim_date, and gold_basin_daily_rainfall.
-- Partial 3-day windows (< 3 valid days) are surfaced as NULL rolling sums and flagged rather than silently deflated.

WITH danger_days AS (
    SELECT
        s.station_id,
        s.basin_code,
        d.full_date AS obs_date,
        f.water_level
    FROM {{ ref('fact_river_daily') }} f
    INNER JOIN {{ ref('dim_station') }} s ON f.station_key = s.station_key
    INNER JOIN {{ ref('dim_date') }} d ON f.date_key = d.date_key
    WHERE s.danger_level_m IS NOT NULL
      AND f.water_level IS NOT NULL
      AND f.water_level >= s.danger_level_m
)
SELECT
    dd.station_id,
    dd.basin_code,
    dd.obs_date,
    dd.water_level,
    r.rolling_3d_rain_mm,
    r.valid_days_in_3d_window
FROM danger_days dd
LEFT JOIN {{ ref('gold_basin_daily_rainfall') }} r
    ON dd.basin_code = r.basin_code
   AND dd.obs_date = r.full_date
LEFT JOIN {{ ref('stg_flood_events') }} e
    ON dd.basin_code = e.basin_code
   AND dd.obs_date BETWEEN e.start_date - INTERVAL 2 DAY AND e.end_date + INTERVAL 3 DAY
WHERE (
    r.valid_days_in_3d_window IS NULL
    OR r.valid_days_in_3d_window < 3
    OR r.rolling_3d_rain_mm IS NULL
    OR r.rolling_3d_rain_mm < 60.0
)
  AND e.event_id IS NULL
