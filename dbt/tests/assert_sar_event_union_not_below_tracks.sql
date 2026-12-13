-- The all-track EVENT area is a union, so it must be >= every single track's area for that event.
SELECT t.event_id, t.scope, t.flooded_area_km2, e.flooded_area_km2 AS event_flooded_area_km2
FROM {{ ref('stg_sar_flood_area') }} t
JOIN {{ ref('stg_sar_flood_area') }} e
  ON t.event_id = e.event_id AND e.scope = 'EVENT'
WHERE t.scope <> 'EVENT'
  AND (t.flooded_area_km2 > e.flooded_area_km2 + 1e-6 OR t.observed_area_km2 > e.observed_area_km2 + 1e-6)
