-- Silver Layer: Cleaned, typed, deduplicated IMD 0.25-deg daily rainfall
-- Ocean cells removed (rainfall_mm IS NULL across all dates in a grid cell is filtered in land-mask CTE)
-- Missing sensor observations remain SQL NULL (never coerced to 0 mm)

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
        WHEN r.latitude BETWEEN 10.2 AND 12.6 AND r.longitude BETWEEN 75.2 AND 79.9 THEN 'CAUVERY'
        WHEN r.latitude < 10.2 AND r.longitude BETWEEN 77.0 AND 79.5 THEN 'VAIGAI'
        WHEN r.latitude > 12.6 AND r.latitude <= 13.8 AND r.longitude BETWEEN 78.5 AND 80.5 THEN 'PALAR'
        WHEN r.latitude > 14.5 AND r.latitude <= 17.2 THEN 'KRISHNA'
        ELSE 'GODAVARI'
    END AS basin_code,
    r.rainfall_mm,
    r.ingestion_id,
    r.source_file,
    r.ingested_at
FROM raw_imd r
INNER JOIN land_cells l
    ON r.latitude = l.latitude AND r.longitude = l.longitude
WHERE r.rn = 1
