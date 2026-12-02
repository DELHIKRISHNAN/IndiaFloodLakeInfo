-- Silver Layer: Cleaned, typed, deduplicated IMD 0.25-deg daily rainfall
-- Ocean cells removed (grid cells whose rainfall_mm is NULL across all observed dates).
-- Missing sensor observations remain SQL NULL (never coerced to 0 mm).
-- Basin assignment: scoped strictly to defined Cauvery bounding box here until
-- India-WRIS basin boundary polygons (GeoJSON/Shapefile) are joined via DuckDB spatial:
--   ST_Within(ST_Point(r.longitude, r.latitude), b.geom)
-- Cells outside defined basins remain NULL (never defaulted to another basin).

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
    FROM read_parquet('../lakehouse/bronze/imd_rain/year=*/part.parquet', hive_partitioning = true)
    WHERE CAST(latitude AS DOUBLE) BETWEEN 6.0 AND 38.0
      AND CAST(longitude AS DOUBLE) BETWEEN 68.0 AND 98.0
      AND (rainfall_mm IS NULL OR rainfall_mm IN (-999.0, -9999.0) OR (rainfall_mm >= 0.0 AND rainfall_mm <= 1000.0))
),
land_cells AS (
    SELECT latitude, longitude
    FROM raw_imd
    GROUP BY latitude, longitude
    HAVING COUNT(rainfall_mm) > 0
)
SELECT
    r.obs_date,
    r.latitude,
    r.longitude,
    CASE
        -- Cauvery basin approximate envelope (replace with India-WRIS polygon ST_Within join once shapefile is staged)
        WHEN r.latitude BETWEEN 10.0 AND 13.5 AND r.longitude BETWEEN 75.5 AND 80.0 THEN 'CAUVERY'
        ELSE NULL
    END AS basin_code,
    r.rainfall_mm,
    r.ingestion_id,
    r.source_file,
    r.ingested_at,
    r.source_url
FROM raw_imd r
INNER JOIN land_cells l
    ON r.latitude = l.latitude AND r.longitude = l.longitude
WHERE r.rn = 1
