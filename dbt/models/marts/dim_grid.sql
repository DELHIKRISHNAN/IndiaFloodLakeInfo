-- Gold Dimension: IMD 0.25-deg rainfall grid cells

WITH distinct_cells AS (
    SELECT
        latitude,
        longitude,
        ANY_VALUE(basin_code) AS basin_code
    FROM {{ ref('stg_rainfall_daily') }}
    GROUP BY latitude, longitude
)
SELECT
    ROW_NUMBER() OVER (ORDER BY c.latitude, c.longitude)::INTEGER AS grid_key,
    c.latitude,
    c.longitude,
    '0.25x0.25 deg' AS grid_resolution,
    b.basin_key,
    c.basin_code
FROM distinct_cells c
LEFT JOIN {{ ref('dim_basin') }} b
    ON c.basin_code = b.basin_code
ORDER BY grid_key
