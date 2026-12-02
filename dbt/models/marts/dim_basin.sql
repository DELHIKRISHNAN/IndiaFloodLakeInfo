-- Gold Dimension: River basins present in validated staging observations

WITH distinct_basins AS (
    SELECT DISTINCT basin_code, CAST(NULL AS VARCHAR) AS state_name
    FROM {{ ref('stg_rainfall_daily') }}
    WHERE basin_code IS NOT NULL
    UNION
    SELECT DISTINCT basin_code, state_name
    FROM {{ ref('stg_river_daily') }}
    WHERE basin_code IS NOT NULL
),
collapsed AS (
    SELECT
        basin_code,
        STRING_AGG(DISTINCT state_name, ', ') FILTER (WHERE state_name IS NOT NULL) AS state
    FROM distinct_basins
    GROUP BY basin_code
)
SELECT
    ROW_NUMBER() OVER (ORDER BY basin_code)::INTEGER AS basin_key,
    basin_code,
    basin_code AS basin_name,
    state
FROM collapsed
ORDER BY basin_key
