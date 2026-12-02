-- Gold Mart: Basin rainfall (strict complete 3-day and 7-day calendar rolling totals)
-- vs downstream CWC station peak & lag in days.
-- Partial rolling windows (valid_days_in_3d_window < 3 or valid_days_in_7d_window < 7) are excluded
-- so missing observations never artificially depress storm accumulation totals.

WITH event_rain_peaks AS (
    SELECT
        e.event_id,
        e.event_name,
        e.basin_code,
        e.start_date,
        e.end_date,
        ARG_MAX(
            r.full_date,
            CASE WHEN r.valid_days_in_3d_window = 3 THEN r.rolling_3d_rain_mm ELSE NULL END
        ) AS peak_3d_rain_date,
        MAX(CASE WHEN r.valid_days_in_3d_window = 3 THEN r.rolling_3d_rain_mm ELSE NULL END) AS max_3d_rain_mm,
        MAX(CASE WHEN r.valid_days_in_7d_window = 7 THEN r.rolling_7d_rain_mm ELSE NULL END) AS max_7d_rain_mm
    FROM {{ ref('stg_flood_events') }} e
    INNER JOIN {{ ref('gold_basin_daily_rainfall') }} r
        ON e.basin_code = r.basin_code
       AND r.full_date BETWEEN e.start_date - INTERVAL 3 DAY AND e.end_date
    WHERE r.valid_days_in_3d_window = 3
      AND r.rolling_3d_rain_mm IS NOT NULL
    GROUP BY e.event_id, e.event_name, e.basin_code, e.start_date, e.end_date
),
event_river_peaks AS (
    SELECT
        e.event_id,
        s.station_id,
        s.station_name,
        ARG_MAX(d.full_date, f.water_level) AS peak_stage_date,
        MAX(f.water_level) AS peak_water_level_m,
        MAX(f.discharge) AS peak_discharge_cumecs
    FROM {{ ref('stg_flood_events') }} e
    INNER JOIN {{ ref('dim_station') }} s
        ON e.basin_code = s.basin_code
    INNER JOIN {{ ref('fact_river_daily') }} f
        ON s.station_key = f.station_key
    INNER JOIN {{ ref('dim_date') }} d
        ON f.date_key = d.date_key
       AND d.full_date BETWEEN e.start_date AND e.end_date + INTERVAL 5 DAY
    WHERE f.water_level IS NOT NULL
    GROUP BY e.event_id, s.station_id, s.station_name
)
SELECT
    er.event_id,
    er.event_name,
    er.basin_code,
    er.start_date,
    er.end_date,
    rv.station_id,
    rv.station_name,
    er.peak_3d_rain_date,
    rv.peak_stage_date,
    DATEDIFF('day', er.peak_3d_rain_date, rv.peak_stage_date) AS rainfall_to_peak_lag_days,
    er.max_3d_rain_mm,
    er.max_7d_rain_mm,
    rv.peak_water_level_m,
    rv.peak_discharge_cumecs
FROM event_rain_peaks er
INNER JOIN event_river_peaks rv
    ON er.event_id = rv.event_id
ORDER BY er.start_date DESC, rv.station_id
