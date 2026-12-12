-- Gold Mart: one row per verified flood event with its Sentinel-1 flooded area (all tracks
-- combined) next to the event's rainfall and river-gauge peaks.
-- Grain: event_id. LEFT JOINs keep every event: missing SAR / rain / gauge values stay NULL.
-- Rain and gauge columns come from gold_event_rainfall_lag (complete 3-/7-day windows only,
-- QC-passed water levels only); gauge values are the maximum over the basin's stations.

WITH sar AS (
    SELECT *
    FROM {{ ref('stg_sar_flood_area') }}
    WHERE scope = 'EVENT'
),
rain_gauge AS (
    SELECT
        event_id,
        MAX(max_3d_rain_mm) AS max_3d_rain_mm,
        MAX(max_7d_rain_mm) AS max_7d_rain_mm,
        MAX(peak_water_level_m) AS max_peak_water_level_m,
        MAX(peak_discharge_cumecs) AS max_peak_discharge_cumecs,
        MIN(rainfall_to_peak_lag_days) AS min_rainfall_to_peak_lag_days,
        MAX(rainfall_to_peak_lag_days) AS max_rainfall_to_peak_lag_days,
        COUNT(DISTINCT station_id) AS stations_with_peak
    FROM {{ ref('gold_event_rainfall_lag') }}
    GROUP BY event_id
)
SELECT
    e.event_id,
    e.event_name,
    e.basin_code,
    e.start_date,
    e.end_date,
    s.tracks AS sar_tracks,
    s.pre_dates AS sar_pre_dates,
    s.post_dates AS sar_post_dates,
    s.post_within_event_dates AS sar_post_within_event_dates,
    s.flooded_area_km2,
    s.observed_area_km2,
    s.observed_share_of_aoi,
    ROUND(s.flooded_area_km2 / NULLIF(s.observed_area_km2, 0), 4) AS flooded_share_of_observed,
    r.max_3d_rain_mm,
    r.max_7d_rain_mm,
    r.max_peak_water_level_m,
    r.max_peak_discharge_cumecs,
    r.min_rainfall_to_peak_lag_days,
    r.max_rainfall_to_peak_lag_days,
    r.stations_with_peak,
    s.method AS sar_method
FROM {{ ref('stg_flood_events') }} e
LEFT JOIN sar s ON e.event_id = s.event_id
LEFT JOIN rain_gauge r ON e.event_id = r.event_id
WHERE e.basin_code = 'CAUVERY'
ORDER BY e.start_date
