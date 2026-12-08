-- Every water level that reaches Gold must have passed QC: within the configured distance
-- of its station median. Returns offending rows (test passes when none are returned).
SELECT station_id, obs_date, water_level_m, station_median_wl_m
FROM {{ ref('stg_river_daily') }}
WHERE water_level_m IS NOT NULL
  AND ABS(water_level_m - station_median_wl_m) > {{ var('qc_max_dev_from_median_m', 25) }}
