-- Flooded area can never exceed the area the satellite actually observed, and areas are >= 0.
SELECT event_id, scope, flooded_area_km2, observed_area_km2
FROM {{ ref('stg_sar_flood_area') }}
WHERE flooded_area_km2 < 0
   OR observed_area_km2 < 0
   OR flooded_area_km2 > observed_area_km2
   OR observed_area_km2 > aoi_area_km2 * 1.001
