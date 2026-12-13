-- Silver Layer: Sentinel-1 flooded area per event (scope = 'EVENT', all tracks combined)
-- and per satellite track (scope = 'D092', 'D165', ...). Produced by `python -m sar_flood.area`;
-- areas are computed from 30 m masks in EPSG:32644 with a per-pixel UTM areal-scale correction.
-- Nothing is estimated here: events without a usable image pair simply have no row.

SELECT
    TRIM(CAST(event_id AS VARCHAR)) AS event_id,
    TRIM(CAST(scope AS VARCHAR)) AS scope,
    CAST(tracks AS VARCHAR) AS tracks,
    CAST(pre_dates AS VARCHAR) AS pre_dates,
    CAST(post_dates AS VARCHAR) AS post_dates,
    CAST(post_within_event_dates AS BOOLEAN) AS post_within_event_dates,
    CAST(flooded_area_km2 AS DOUBLE) AS flooded_area_km2,
    CAST(observed_area_km2 AS DOUBLE) AS observed_area_km2,
    CAST(aoi_area_km2 AS DOUBLE) AS aoi_area_km2,
    CAST(observed_share_of_aoi AS DOUBLE) AS observed_share_of_aoi,
    CAST(otsu_threshold_db AS DOUBLE) AS otsu_threshold_db,
    CAST(crs AS VARCHAR) AS crs,
    CAST(pixel_size_m AS INTEGER) AS pixel_size_m,
    CAST(method AS VARCHAR) AS method,
    CAST(generated_at AS TIMESTAMP) AS generated_at
FROM read_parquet('{{ env_var("DBT_BRONZE_DIR", "../lakehouse/bronze") }}/sar_flood_area/part.parquet')
