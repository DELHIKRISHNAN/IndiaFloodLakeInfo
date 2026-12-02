-- Gold Mart: Basin rainfall (3-day and 7-day rolling totals) vs downstream river-level peak & lag per flood event

WITH basin_daily AS (
    SELECT
        obs_date,
        basin_code,
        ROUND(AVG(rainfall_mm), 2) AS basin_mean_rain_mm,
        ROUND(MAX(rainfall_mm), 2) AS basin_max_rain_mm
    FROM {{ ref('stg_rainfall_daily') }}
    GROUP BY obs_date, basin_code
),
rolling_rain AS (
    SELECT
        obs_date,
        basin_code,
        basin_mean_rain_mm,
        ROUND(SUM(COALESCE(basin_mean_rain_mm, 0)) OVER (
            PARTITION BY basin_code ORDER BY obs_date ROWS BETWEEN 2 PRECEDING AND CURRENT ROW
        ), 2) AS rolling_3d_rain_mm,
        ROUND(SUM(COALESCE(basin_mean_rain_mm, 0)) OVER (
            PARTITION BY basin_code ORDER BY obs_date ROWS BETWEEN 6 PRECEDING AND CURRENT ROW
        ), 2) AS rolling_7d_rain_mm
    FROM basin_daily
),
event_rain_peaks AS (
    SELECT
        e.event_id,
        e.event_name,
        e.basin_code,
        e.start_date,
        e.end_date,
        ARG_MAX(r.obs_date, r.rolling_3d_rain_mm) AS peak_rain_date,
        MAX(r.rolling_3d_rain_mm) AS max_3d_rain_mm,
        MAX(r.rolling_7d_rain_mm) AS max_7d_rain_mm
    FROM {{ ref('stg_flood_events') }} e
    JOIN rolling_rain r
        ON e.basin_code = r.basin_code
       AND r.obs_date BETWEEN e.start_date - INTERVAL 3 DAY AND e.end_date
    GROUP BY e.event_id, e.event_name, e.basin_code, e.start_date, e.end_date
),
event_river_peaks AS (
    SELECT
        e.event_id,
        rv.station_id,
        rv.station_name,
        ARG_MAX(rv.obs_date, rv.water_level_m) AS peak_stage_date,
        MAX(rv.water_level_m) AS peak_water_level_m,
        MAX(rv.discharge_cumecs) AS peak_discharge_cumecs
    FROM {{ ref('stg_flood_events') }} e
    JOIN {{ ref('stg_river_daily') }} rv
        ON e.basin_code = rv.basin_code
       AND rv.obs_date BETWEEN e.start_date AND e.end_date + INTERVAL 5 DAY
    WHERE rv.water_level_m IS NOT NULL
    GROUP BY e.event_id, rv.station_id, rv.station_name
)
SELECT
    er.event_id,
    er.event_name,
    er.basin_code,
    er.start_date,
    er.end_date,
    rv.station_id,
    rv.station_name,
    er.peak_rain_date,
    rv.peak_stage_date,
    DATEDIFF('day', er.peak_rain_date, rv.peak_stage_date) AS rainfall_to_peak_lag_days,
    er.max_3d_rain_mm,
    er.max_7d_rain_mm,
    rv.peak_water_level_m,
    rv.peak_discharge_cumecs
FROM event_rain_peaks er
JOIN event_river_peaks rv
    ON er.event_id = rv.event_id
ORDER BY er.start_date DESC, rv.station_id
