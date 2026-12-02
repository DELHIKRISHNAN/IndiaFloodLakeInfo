-- Gold Dimension: Calendar date dimension derived from observed rainfall and river dates

WITH all_dates AS (
    SELECT obs_date AS full_date FROM {{ ref('stg_rainfall_daily') }}
    UNION
    SELECT obs_date AS full_date FROM {{ ref('stg_river_daily') }}
)
SELECT
    CAST(STRFTIME(full_date, '%Y%m%d') AS INTEGER) AS date_key,
    full_date,
    EXTRACT(DAY FROM full_date)::INTEGER AS day,
    EXTRACT(MONTH FROM full_date)::INTEGER AS month,
    EXTRACT(YEAR FROM full_date)::INTEGER AS year,
    CASE
        WHEN EXTRACT(MONTH FROM full_date) BETWEEN 6 AND 9 THEN 'Southwest Monsoon'
        WHEN EXTRACT(MONTH FROM full_date) BETWEEN 10 AND 12 THEN 'Northeast Monsoon'
        WHEN EXTRACT(MONTH FROM full_date) BETWEEN 1 AND 2 THEN 'Winter'
        ELSE 'Pre-Monsoon'
    END AS season
FROM all_dates
WHERE full_date IS NOT NULL
ORDER BY full_date
