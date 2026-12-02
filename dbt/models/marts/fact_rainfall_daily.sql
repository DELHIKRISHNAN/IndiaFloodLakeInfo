-- Gold Fact Table: Daily gridded rainfall
-- Grain: 1 row per (date_key, grid_key) — cell x day
-- Missing observations stay strictly SQL NULL (never coerced to 0).

SELECT
    d.date_key,
    g.grid_key,
    g.basin_key,
    r.rainfall_mm,
    r.ingestion_id
FROM {{ ref('stg_rainfall_daily') }} r
INNER JOIN {{ ref('dim_date') }} d
    ON r.obs_date = d.full_date
INNER JOIN {{ ref('dim_grid') }} g
    ON r.latitude = g.latitude AND r.longitude = g.longitude
