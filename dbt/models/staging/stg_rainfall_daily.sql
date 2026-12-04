-- Silver Layer: Cleaned, typed, deduplicated IMD 0.25-deg daily rainfall
-- Ocean cells removed (grid cells whose rainfall_mm is NULL across all observed dates).
-- Missing sensor observations remain SQL NULL (never coerced to 0 mm).
-- Basin assignment uses exact polygon containment via DuckDB's `spatial` extension
-- (`ST_Within`) against official India-WRIS / NWIC basin polygons staged by
-- `ingestion/boundaries.py` into `<DBT_BRONZE_DIR>/boundaries/basins.geojson`.
-- Cells outside every staged basin polygon remain NULL (never defaulted to a rectangle or another basin).
-- Note: target `ci_no_spatial` is used exclusively by GitHub Actions CI if the DuckDB
-- `spatial` extension cannot be downloaded; in that fallback, basin_code remains NULL.

WITH raw_imd AS (
    SELECT
        CAST(obs_date AS DATE) AS obs_date,
        ROUND(CAST(latitude AS DOUBLE), 4) AS latitude,
        ROUND(CAST(longitude AS DOUBLE), 4) AS longitude,
        CASE
            WHEN rainfall_mm IN (-999.0, -9999.0) THEN NULL
            ELSE CAST(rainfall_mm AS DOUBLE)
        END AS rainfall_mm,
        ingestion_id,
        source_file,
        CAST(ingested_at AS TIMESTAMP) AS ingested_at,
        source_url,
        ROW_NUMBER() OVER (
            PARTITION BY CAST(obs_date AS DATE), ROUND(CAST(latitude AS DOUBLE), 4), ROUND(CAST(longitude AS DOUBLE), 4)
            ORDER BY CAST(ingested_at AS TIMESTAMP) DESC
        ) AS rn
    FROM read_parquet('{{ env_var("DBT_BRONZE_DIR", "../lakehouse/bronze") }}/imd_rain/year=*/part.parquet', hive_partitioning = true)
    WHERE CAST(latitude AS DOUBLE) BETWEEN 6.0 AND 38.0
      AND CAST(longitude AS DOUBLE) BETWEEN 68.0 AND 98.0
      AND (rainfall_mm IS NULL OR rainfall_mm IN (-999.0, -9999.0) OR (rainfall_mm >= 0.0 AND rainfall_mm <= 1000.0))
),
{% if target.name != 'ci_no_spatial' %}
basin_polygons AS (
    SELECT
        UPPER(TRIM(CAST(basin_code AS VARCHAR))) AS basin_code,
        geom
    FROM ST_Read('{{ env_var("DBT_BRONZE_DIR", "../lakehouse/bronze") }}/boundaries/basins.geojson')
    WHERE basin_code IS NOT NULL
      AND geom IS NOT NULL
),
land_cells AS (
    SELECT
        r.latitude,
        r.longitude,
        MIN(b.basin_code) AS basin_code
    FROM (
        SELECT latitude, longitude
        FROM raw_imd
        GROUP BY latitude, longitude
        HAVING COUNT(rainfall_mm) > 0
    ) r
    LEFT JOIN basin_polygons b
        ON ST_Within(ST_Point(r.longitude, r.latitude), b.geom)
    GROUP BY r.latitude, r.longitude
)
{% else %}
land_cells AS (
    SELECT
        latitude,
        longitude,
        CAST(NULL AS VARCHAR) AS basin_code
    FROM raw_imd
    GROUP BY latitude, longitude
    HAVING COUNT(rainfall_mm) > 0
)
{% endif %}
SELECT
    r.obs_date,
    r.latitude,
    r.longitude,
    l.basin_code,
    r.rainfall_mm,
    r.ingestion_id,
    r.source_file,
    r.ingested_at,
    r.source_url
FROM raw_imd r
INNER JOIN land_cells l
    ON r.latitude = l.latitude AND r.longitude = l.longitude
WHERE r.rn = 1
