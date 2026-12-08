-- Gold Summary: Days above official warning and danger levels per station per year
-- days_above_* are NULL (unknown) when the station has no official warning/danger level, never 0.

SELECT
    d.year,
    s.station_id,
    s.station_name,
    s.river_name,
    s.basin_code,
    s.reference_datum,
    COUNT(f.water_level)::INTEGER AS valid_obs_days,
    SUM(CASE WHEN f.water_level IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_obs_days,
    SUM(CASE WHEN f.qc_flag = 'OUT_OF_RANGE' THEN 1 ELSE 0 END)::INTEGER AS qc_flagged_days,
    ROUND(MAX(f.water_level), 2) AS max_water_level_m,
    ROUND(MIN(f.water_level), 2) AS min_water_level_m,
    SUM(CASE WHEN s.warning_level_m IS NULL THEN NULL WHEN f.water_level >= s.warning_level_m THEN 1 ELSE 0 END)::INTEGER AS days_above_warning,
    SUM(CASE WHEN s.danger_level_m IS NULL THEN NULL WHEN f.water_level >= s.danger_level_m THEN 1 ELSE 0 END)::INTEGER AS days_above_danger
FROM {{ ref('fact_river_daily') }} f
INNER JOIN {{ ref('dim_date') }} d ON f.date_key = d.date_key
INNER JOIN {{ ref('dim_station') }} s ON f.station_key = s.station_key
GROUP BY
    d.year, s.station_id, s.station_name, s.river_name, s.basin_code, s.reference_datum
ORDER BY d.year DESC, s.station_id
