{{ config(severity = 'warn') }}

-- Custom Data Quality Check:
-- Flags (does not fail) any gauge station day reporting above danger level
-- without >= 60 mm 3-day antecedent basin rainfall or a catalogued flood event.

WITH rolling_rain AS (
    SELECT
        obs_date,
        basin_code,
        SUM(COALESCE(AVG(rainfall_mm), 0)) OVER (
            PARTITION BY basin_code
            ORDER BY obs_date
            ROWS BETWEEN 3 PRECEDING AND CURRENT ROW
        ) AS antecedent_3d_rain_mm
    FROM {{ ref('stg_rainfall_daily') }}
    GROUP BY obs_date, basin_code
),
danger_days AS (
    SELECT
        r.station_id,
        r.basin_code,
        r.obs_date,
        r.water_level_m
    FROM {{ ref('stg_river_daily') }} r
    JOIN dim_station s ON r.station_id = s.station_id
    WHERE s.danger_level_m IS NOT NULL
      AND r.water_level_m >= s.danger_level_m
)
SELECT
    d.station_id,
    d.basin_code,
    d.obs_date,
    d.water_level_m,
    rr.antecedent_3d_rain_mm
FROM danger_days d
LEFT JOIN rolling_rain rr
    ON d.basin_code = rr.basin_code AND d.obs_date = rr.obs_date
LEFT JOIN {{ ref('stg_flood_events') }} e
    ON d.basin_code = e.basin_code
   AND d.obs_date BETWEEN e.start_date - INTERVAL 2 DAY AND e.end_date + INTERVAL 3 DAY
WHERE COALESCE(rr.antecedent_3d_rain_mm, 0) < 60.0
  AND e.event_id IS NULL
