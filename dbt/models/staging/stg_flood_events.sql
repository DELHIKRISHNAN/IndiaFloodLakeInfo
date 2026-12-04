-- Silver Layer: Curated historical Indian & Cauvery flood events with official source URLs

SELECT
    TRIM(CAST(event_id AS VARCHAR)) AS event_id,
    TRIM(CAST(event_name AS VARCHAR)) AS event_name,
    UPPER(TRIM(CAST(basin_code AS VARCHAR))) AS basin_code,
    CAST(start_date AS DATE) AS start_date,
    CAST(end_date AS DATE) AS end_date,
    DATEDIFF('day', CAST(start_date AS DATE), CAST(end_date AS DATE)) + 1 AS duration_days,
    TRIM(CAST(affected_districts AS VARCHAR)) AS affected_districts,
    TRIM(CAST(severity AS VARCHAR)) AS severity,
    TRIM(CAST(official_source_url AS VARCHAR)) AS official_source_url,
    TRIM(CAST(notes AS VARCHAR)) AS notes
FROM read_parquet('{{ env_var("DBT_BRONZE_DIR", "../lakehouse/bronze") }}/flood_events/part.parquet')
WHERE event_id IS NOT NULL
  AND CAST(end_date AS DATE) >= CAST(start_date AS DATE)
