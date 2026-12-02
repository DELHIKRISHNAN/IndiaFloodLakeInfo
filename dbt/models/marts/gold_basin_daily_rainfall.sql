-- Gold Summary: Basin daily rainfall with strict complete-window 3-day and 7-day rolling totals
-- Uses calendar RANGE windows (INTERVAL 2 DAY = 3 calendar days: t-2, t-1, t;
-- INTERVAL 6 DAY = 7 calendar days: t-6 .. t) so missing dates NEVER stretch the window.
-- Strict completeness policy:
--   - Missing daily rainfall stays SQL NULL (never coerced to 0).
--   - `rolling_3d_rain_mm` is populated ONLY when `valid_days_in_3d_window = 3` (else NULL).
--   - `rolling_7d_rain_mm` is populated ONLY when `valid_days_in_7d_window = 7` (else NULL).
-- This prevents partial windows (e.g., 2 of 3 days present) from silently deflating storm totals.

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
),
windowed AS (
    SELECT
        full_date,
        basin_code,
        reporting_cells,
        missing_cells,
        basin_mean_rain_mm,
        basin_max_rain_mm,
        SUM(basin_mean_rain_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
        ) AS raw_rolling_3d_rain_mm,
        COUNT(basin_mean_rain_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
        )::INTEGER AS valid_days_in_3d_window,
        SUM(basin_mean_rain_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW
        ) AS raw_rolling_7d_rain_mm,
        COUNT(basin_mean_rain_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 6 DAY PRECEDING AND CURRENT ROW
        )::INTEGER AS valid_days_in_7d_window
    FROM basin_daily
)
SELECT
    full_date,
    basin_code,
    reporting_cells,
    missing_cells,
    basin_mean_rain_mm,
    basin_max_rain_mm,
    CASE
        WHEN valid_days_in_3d_window = 3 THEN ROUND(raw_rolling_3d_rain_mm, 2)
        ELSE NULL
    END AS rolling_3d_rain_mm,
    valid_days_in_3d_window,
    CASE
        WHEN valid_days_in_7d_window = 7 THEN ROUND(raw_rolling_7d_rain_mm, 2)
        ELSE NULL
    END AS rolling_7d_rain_mm,
    valid_days_in_7d_window
FROM windowed
ORDER BY basin_code, full_date
