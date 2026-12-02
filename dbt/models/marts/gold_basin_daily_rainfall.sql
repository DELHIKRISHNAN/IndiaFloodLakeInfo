-- Gold Summary: Basin daily rainfall with true calendar 3-day and 7-day rolling totals
-- Uses calendar RANGE windows (INTERVAL 2 DAY = 3 calendar days: t-2, t-1, t;
-- INTERVAL 6 DAY = 7 calendar days: t-6 .. t) so missing dates NEVER stretch the window.
-- Never coerces NULL rainfall to 0; sets rolling sum to NULL if all days in window are NULL
-- and exposes valid_days_in_3d_window / valid_days_in_7d_window for completeness audits.

WITH basin_daily AS (
    SELECT
        d.full_date,
        b.basin_code,
        COUNT(f.rainfall_mm)::INTEGER AS reporting_cells,
        SUM(CASE WHEN f.rainfall_mm IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_cells,
        ROUND(AVG(f.rainfall_mm), 2) AS basin_mean_rain_mm,
        ROUND(MAX(f.rainfall_mm), 2) AS basin_max_rain_mm
    FROM {{ ref('fact_rainfall_daily') }} f
    INNER JOIN {{ ref('dim_date') }} d ON f.date_key = d.date_key
    INNER JOIN {{ ref('dim_basin') }} b ON f.basin_key = b.basin_key
    GROUP BY d.full_date, b.basin_code
)
SELECT
    full_date,
    basin_code,
    reporting_cells,
    missing_cells,
    basin_mean_rain_mm,
    basin_max_rain_mm,
    ROUND(
        SUM(basin_mean_rain_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
        ), 2
    ) AS rolling_3d_rain_mm,
    COUNT(basin_mean_rain_mm) OVER (
        PARTITION BY basin_code
        ORDER BY full_date
        RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
    )::INTEGER AS valid_days_in_3d_window,
    ROUND(
        SUM(basin_mean_rain_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW
        ), 2
    ) AS rolling_7d_rain_mm,
    COUNT(basin_mean_rain_mm) OVER (
        PARTITION BY basin_code
        ORDER BY full_date
        RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW
    )::INTEGER AS valid_days_in_7d_window
FROM basin_daily
ORDER BY basin_code, full_date
