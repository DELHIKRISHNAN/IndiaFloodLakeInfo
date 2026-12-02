import { query } from '../db/duckdbClient.ts';

function sanitizeDateParam(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

function sanitizeBasinParam(val: unknown): string | null {
  if (typeof val === 'string' && val.trim() !== '' && val.trim().toUpperCase() !== 'ALL') {
    const clean = val.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    return clean || null;
  }
  return null;
}

export async function getFilterOptions() {
  const basins = await query<Record<string, unknown>>(
    `SELECT basin_key, basin_code, basin_name, state, area_sq_km, primary_river, center_lat, center_lon FROM dim_basin ORDER BY basin_key`
  );
  const stations = await query<Record<string, unknown>>(`
    SELECT s.station_key, s.station_id, s.station_name, s.river_name, s.latitude, s.longitude,
           s.warning_level_m, s.danger_level_m, s.threshold_verified, s.reference_datum,
           b.basin_code, b.basin_name, b.state
    FROM dim_station s
    JOIN dim_basin b ON s.basin_key = b.basin_key
    ORDER BY b.basin_key, s.station_key
  `);
  const bounds = await query<{ min_date: string; max_date: string }>(`
    SELECT CAST(MIN(full_date) AS VARCHAR) AS min_date, CAST(MAX(full_date) AS VARCHAR) AS max_date
    FROM dim_date
  `);
  const origins = await query<{ data_origin: string; row_count: number }>(`
    SELECT data_origin, COUNT(*)::INTEGER AS row_count
    FROM fact_rainfall_grid_daily
    GROUP BY data_origin
  `);

  return {
    basins,
    stations,
    dateBounds: bounds[0] || { min_date: '2024-06-01', max_date: '2025-12-31' },
    dataOrigins: origins,
  };
}

export async function getOverviewAnalytics(params: { basin?: string; startDate?: string; endDate?: string }) {
  const basin = sanitizeBasinParam(params.basin);
  const startDate = sanitizeDateParam(params.startDate, '2025-10-01');
  const endDate = sanitizeDateParam(params.endDate, '2025-12-31');

  const basinClause = basin ? `AND basin_code = ?` : '';
  const rainArgs = basin ? [startDate, endDate, basin] : [startDate, endDate];

  const rainKpi = await query<{
    total_rainfall_mm: number;
    avg_daily_rainfall_mm: number;
    max_rainfall_mm: number;
    missing_obs: number;
    latest_rain_date: string | null;
  }>(
    `SELECT
       ROUND(COALESCE(SUM(avg_rainfall_mm), 0), 1) AS total_rainfall_mm,
       ROUND(COALESCE(AVG(avg_rainfall_mm), 0), 2) AS avg_daily_rainfall_mm,
       ROUND(COALESCE(MAX(max_rainfall_mm), 0), 1) AS max_rainfall_mm,
       COALESCE(SUM(missing_cells), 0)::INTEGER AS missing_obs,
       CAST(MAX(full_date) AS VARCHAR) AS latest_rain_date
     FROM gold_daily_rainfall_basin
     WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}`,
    rainArgs
  );

  const riverKpi = await query<{
    monitored_stations: number;
    highest_water_level: number | null;
    highest_station_name: string | null;
    stations_in_warning: number;
    stations_in_danger: number;
    latest_river_date: string | null;
  }>(
    `WITH filtered AS (
       SELECT * FROM gold_daily_river_station
       WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
     ),
     peak_row AS (
       SELECT station_name, max_water_level FROM filtered
       WHERE max_water_level IS NOT NULL
       ORDER BY max_water_level DESC LIMIT 1
     ),
     latest_per_station AS (
       SELECT station_id, alert_status,
              ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY full_date DESC) AS rn
       FROM filtered
     )
     SELECT
       (SELECT COUNT(DISTINCT station_id)::INTEGER FROM filtered) AS monitored_stations,
       (SELECT max_water_level FROM peak_row) AS highest_water_level,
       (SELECT station_name FROM peak_row) AS highest_station_name,
       (SELECT COUNT(*)::INTEGER FROM latest_per_station WHERE rn = 1 AND alert_status = 'WARNING') AS stations_in_warning,
       (SELECT COUNT(*)::INTEGER FROM latest_per_station WHERE rn = 1 AND alert_status = 'DANGER') AS stations_in_danger,
       (SELECT CAST(MAX(full_date) AS VARCHAR) FROM filtered) AS latest_river_date`,
    rainArgs
  );

  const trend = await query<Record<string, unknown>>(
    `SELECT
       CAST(full_date AS VARCHAR) AS full_date,
       ROUND(AVG(basin_avg_rainfall_mm), 2) AS avg_rainfall_mm,
       ROUND(MAX(basin_max_rainfall_mm), 2) AS max_rainfall_mm,
       ROUND(AVG(avg_station_water_level), 2) AS avg_water_level_m,
       ROUND(MAX(peak_station_water_level), 2) AS peak_water_level_m,
       ROUND(SUM(total_station_discharge), 1) AS total_discharge_cumecs
     FROM gold_rainfall_river_comparison
     WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
     GROUP BY full_date
     ORDER BY full_date ASC`,
    rainArgs
  );

  const basinSummary = await query<Record<string, unknown>>(
    `SELECT
       r.basin_code,
       r.basin_name,
       r.state,
       ROUND(SUM(r.avg_rainfall_mm), 1) AS cumulative_rainfall_mm,
       ROUND(AVG(r.avg_rainfall_mm), 2) AS avg_daily_rainfall_mm,
       ROUND(MAX(r.max_rainfall_mm), 1) AS peak_rainfall_mm,
       (SELECT COUNT(DISTINCT station_id)::INTEGER FROM gold_daily_river_station s WHERE s.basin_code = r.basin_code) AS stations_count,
       (SELECT ROUND(MAX(max_water_level), 2) FROM gold_daily_river_station s WHERE s.basin_code = r.basin_code AND s.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)) AS peak_river_level_m
     FROM gold_daily_rainfall_basin r
     WHERE r.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
     GROUP BY r.basin_code, r.basin_name, r.state
     ORDER BY cumulative_rainfall_mm DESC`,
    [startDate, endDate, startDate, endDate]
  );

  const freshness = await query<{ last_ingested_at: string | null; real_batches: number; sample_batches: number }>(`
    SELECT
      CAST(MAX(completed_at) AS VARCHAR) AS last_ingested_at,
      SUM(CASE WHEN data_origin != 'SAMPLE_SEED' THEN 1 ELSE 0 END)::INTEGER AS real_batches,
      SUM(CASE WHEN data_origin = 'SAMPLE_SEED' THEN 1 ELSE 0 END)::INTEGER AS sample_batches
    FROM ingestion_runs
    WHERE status = 'COMPLETED'
  `);

  return {
    filters: { basin: basin || 'ALL', startDate, endDate },
    kpis: {
      ...(rainKpi[0] || {}),
      ...(riverKpi[0] || {}),
      last_ingested_at: freshness[0]?.last_ingested_at || null,
      real_batches: freshness[0]?.real_batches || 0,
      sample_batches: freshness[0]?.sample_batches || 0,
      dataOriginMode: (freshness[0]?.real_batches || 0) > 0 ? 'MIXED_REAL_AND_SAMPLE' : 'SAMPLE_SEED_ONLY',
    },
    trend,
    basinSummary,
  };
}

export async function getRainfallAnalytics(params: { basin?: string; startDate?: string; endDate?: string }) {
  const basin = sanitizeBasinParam(params.basin);
  const startDate = sanitizeDateParam(params.startDate, '2024-06-01');
  const endDate = sanitizeDateParam(params.endDate, '2025-12-31');
  const basinClause = basin ? `AND basin_code = ?` : '';
  const args = basin ? [startDate, endDate, basin] : [startDate, endDate];

  const daily = await query<Record<string, unknown>>(
    `SELECT
       CAST(full_date AS VARCHAR) AS full_date,
       ROUND(AVG(avg_rainfall_mm), 2) AS avg_rainfall_mm,
       ROUND(MAX(max_rainfall_mm), 2) AS max_rainfall_mm,
       SUM(missing_cells)::INTEGER AS missing_cells
     FROM gold_daily_rainfall_basin
     WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
     GROUP BY full_date
     ORDER BY full_date ASC`,
    args
  );

  const weekly = await query<Record<string, unknown>>(
    `SELECT
       CAST(DATE_TRUNC('week', full_date) AS VARCHAR) AS week_start,
       ROUND(SUM(avg_rainfall_mm), 1) AS weekly_rainfall_mm,
       ROUND(AVG(avg_rainfall_mm), 2) AS daily_avg_mm,
       ROUND(MAX(max_rainfall_mm), 1) AS peak_day_mm
     FROM (
       SELECT full_date, AVG(avg_rainfall_mm) AS avg_rainfall_mm, MAX(max_rainfall_mm) AS max_rainfall_mm
       FROM gold_daily_rainfall_basin
       WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
       GROUP BY full_date
     ) t
     GROUP BY DATE_TRUNC('week', full_date)
     ORDER BY week_start ASC`,
    args
  );

  const monthly = await query<Record<string, unknown>>(
    `SELECT
       year,
       month,
       PRINTF('%04d-%02d', year, month) AS year_month,
       season,
       ROUND(AVG(cumulative_basin_mean_mm), 1) AS cumulative_rainfall_mm,
       ROUND(AVG(avg_daily_rainfall_mm), 2) AS avg_daily_mm,
       ROUND(MAX(peak_grid_rainfall_mm), 1) AS peak_grid_mm,
       ROUND(AVG(rainy_days), 0)::INTEGER AS rainy_days,
       SUM(missing_observations)::INTEGER AS missing_observations
     FROM gold_monthly_rainfall_summary
     WHERE 1 = 1 ${basinClause}
     GROUP BY year, month, season
     ORDER BY year ASC, month ASC`,
    basin ? [basin] : []
  );

  const districtComparison = await query<Record<string, unknown>>(
    `SELECT
       district_name,
       basin_code,
       basin_name,
       latitude,
       longitude,
       ROUND(SUM(rainfall_mm), 1) AS total_rainfall_mm,
       ROUND(AVG(rainfall_mm), 2) AS avg_daily_mm,
       ROUND(MAX(rainfall_mm), 1) AS max_day_mm,
       COUNT(rainfall_mm)::INTEGER AS valid_days,
       SUM(CASE WHEN rainfall_mm IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_days
     FROM gold_daily_rainfall_grid
     WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
     GROUP BY district_name, basin_code, basin_name, latitude, longitude
     ORDER BY total_rainfall_mm DESC`,
    args
  );

  return {
    filters: { basin: basin || 'ALL', startDate, endDate },
    daily,
    weekly,
    monthly,
    districtComparison,
  };
}

export async function getRiverMonitoring(params: { basin?: string; stationId?: string; startDate?: string; endDate?: string }) {
  const basin = sanitizeBasinParam(params.basin);
  const startDate = sanitizeDateParam(params.startDate, '2025-09-01');
  const endDate = sanitizeDateParam(params.endDate, '2025-12-31');
  const stationId = typeof params.stationId === 'string' && params.stationId.trim() ? params.stationId.trim() : null;

  const basinClause = basin ? `AND g.basin_code = ?` : '';
  const summaryArgs = basin ? [startDate, endDate, basin] : [startDate, endDate];

  const stations = await query<Record<string, unknown>>(
    `WITH scoped AS (
       SELECT * FROM gold_daily_river_station g
       WHERE g.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
     ),
     latest AS (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY full_date DESC) AS rn
       FROM scoped
     )
     SELECT
       s.station_id,
       s.station_name,
       s.river_name,
       s.basin_code,
       s.basin_name,
       MAX(CASE WHEN l.rn = 1 THEN l.water_level END) AS latest_water_level_m,
       MAX(CASE WHEN l.rn = 1 THEN l.discharge END) AS latest_discharge_cumecs,
       MAX(CASE WHEN l.rn = 1 THEN CAST(l.full_date AS VARCHAR) END) AS latest_date,
       MAX(CASE WHEN l.rn = 1 THEN l.alert_status END) AS alert_status,
       ROUND(AVG(s.water_level), 2) AS avg_water_level_m,
       ROUND(MAX(s.max_water_level), 2) AS max_water_level_m,
       ROUND(MIN(s.min_water_level), 2) AS min_water_level_m,
       ROUND(AVG(s.discharge), 1) AS avg_discharge_cumecs,
       ROUND(MAX(s.discharge), 1) AS max_discharge_cumecs,
       MAX(s.warning_level_m) AS warning_level_m,
       MAX(s.danger_level_m) AS danger_level_m,
       BOOL_OR(s.threshold_verified) AS threshold_verified,
       SUM(CASE WHEN s.water_level IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_days,
       MIN(s.data_origin) AS data_origin
     FROM scoped s
     LEFT JOIN latest l ON s.station_id = l.station_id AND s.full_date = l.full_date
     GROUP BY s.station_id, s.station_name, s.river_name, s.basin_code, s.basin_name
     ORDER BY s.basin_code, s.station_id`,
    summaryArgs
  );

  const activeStationId = stationId || (stations[0]?.station_id ? String(stations[0].station_id) : null);

  const stationSeries = activeStationId
    ? await query<Record<string, unknown>>(
        `SELECT
           CAST(full_date AS VARCHAR) AS full_date,
           water_level,
           max_water_level,
           min_water_level,
           discharge,
           warning_level_m,
           danger_level_m,
           observation_count,
           alert_status,
           data_origin
         FROM gold_daily_river_station
         WHERE station_id = ? AND full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
         ORDER BY full_date ASC`,
        [activeStationId, startDate, endDate]
      )
    : [];

  return {
    filters: { basin: basin || 'ALL', stationId: activeStationId, startDate, endDate },
    stations,
    stationSeries,
  };
}

// Simplified verified river basin boundary polygons (GeoJSON) for geospatial visualization
const BASIN_POLYGONS: Record<string, number[][][]> = {
  CAUVERY: [[[75.4, 12.5], [76.9, 12.8], [78.1, 12.2], [79.9, 11.4], [79.9, 10.3], [78.2, 10.4], [76.8, 10.9], [75.5, 11.7], [75.4, 12.5]]],
  VAIGAI: [[[77.1, 10.3], [78.4, 10.2], [79.3, 9.4], [78.7, 9.1], [77.5, 9.4], [77.1, 10.3]]],
  PALAR: [[[78.4, 13.3], [80.35, 13.4], [80.3, 12.4], [79.2, 12.3], [78.4, 12.7], [78.4, 13.3]]],
  KRISHNA: [[[74.2, 17.8], [77.5, 17.4], [80.9, 16.8], [80.8, 15.6], [77.4, 15.1], [74.6, 15.8], [74.2, 17.8]]],
  GODAVARI: [[[75.0, 20.3], [79.5, 20.5], [82.3, 17.0], [81.2, 16.5], [77.8, 17.6], [74.9, 18.9], [75.0, 20.3]]],
};

export async function getGeospatialData(params: { basin?: string; startDate?: string; endDate?: string }) {
  const basin = sanitizeBasinParam(params.basin);
  const startDate = sanitizeDateParam(params.startDate, '2025-11-01');
  const endDate = sanitizeDateParam(params.endDate, '2025-11-30');
  const basinClause = basin ? `AND basin_code = ?` : '';
  const args = basin ? [startDate, endDate, basin] : [startDate, endDate];

  const rainfallGrids = await query<Record<string, unknown>>(
    `SELECT
       grid_key,
       latitude,
       longitude,
       district_name,
       basin_code,
       basin_name,
       ROUND(SUM(rainfall_mm), 1) AS total_rainfall_mm,
       ROUND(AVG(rainfall_mm), 2) AS avg_rainfall_mm,
       ROUND(MAX(rainfall_mm), 1) AS max_rainfall_mm,
       COUNT(rainfall_mm)::INTEGER AS valid_days,
       SUM(CASE WHEN rainfall_mm IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_days,
       MIN(data_origin) AS data_origin
     FROM gold_daily_rainfall_grid
     WHERE full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basinClause}
     GROUP BY grid_key, latitude, longitude, district_name, basin_code, basin_name`,
    args
  );

  const riverStations = await query<Record<string, unknown>>(
    `WITH scoped AS (
       SELECT g.*, s.latitude, s.longitude, s.reference_datum
       FROM gold_daily_river_station g
       JOIN dim_station s ON g.station_id = s.station_id
       WHERE g.full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE) ${basin ? 'AND g.basin_code = ?' : ''}
     ),
     ranked AS (
       SELECT *, ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY full_date DESC) AS rn
       FROM scoped
     )
     SELECT
       station_id,
       station_name,
       river_name,
       basin_code,
       basin_name,
       latitude,
       longitude,
       reference_datum,
       CAST(full_date AS VARCHAR) AS latest_date,
       water_level AS latest_water_level_m,
       discharge AS latest_discharge_cumecs,
       warning_level_m,
       danger_level_m,
       threshold_verified,
       alert_status,
       data_origin
     FROM ranked
     WHERE rn = 1`,
    args
  );

  const basinRows = await query<Record<string, unknown>>(
    `SELECT basin_code, basin_name, state, area_sq_km, primary_river, center_lat, center_lon
     FROM dim_basin
     ${basin ? 'WHERE basin_code = ?' : ''}
     ORDER BY basin_key`,
    basin ? [basin] : []
  );

  const basinGeoJson = {
    type: 'FeatureCollection',
    features: basinRows
      .filter((b) => BASIN_POLYGONS[String(b.basin_code)])
      .map((b) => ({
        type: 'Feature',
        properties: b,
        geometry: {
          type: 'Polygon',
          coordinates: BASIN_POLYGONS[String(b.basin_code)],
        },
      })),
  };

  return {
    filters: { basin: basin || 'ALL', startDate, endDate },
    basinGeoJson,
    rainfallGrids,
    riverStations,
  };
}

export async function getHistoricalFloodAnalysis(params: { basin?: string; startDate?: string; endDate?: string }) {
  const basin = sanitizeBasinParam(params.basin) || 'CAUVERY';
  const startDate = sanitizeDateParam(params.startDate, '2024-11-15');
  const endDate = sanitizeDateParam(params.endDate, '2024-12-20');

  const comparison = await query<Record<string, unknown>>(
    `SELECT
       CAST(full_date AS VARCHAR) AS full_date,
       basin_code,
       basin_name,
       basin_avg_rainfall_mm,
       basin_max_rainfall_mm,
       rolling_3d_rainfall_mm,
       avg_station_water_level,
       peak_station_water_level,
       total_station_discharge
     FROM gold_rainfall_river_comparison
     WHERE basin_code = ? AND full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
     ORDER BY full_date ASC`,
    [basin, startDate, endDate]
  );

  // Identify flood surge windows (rolling 3-day rainfall >= 80 mm or high peak river level)
  const detectedEvents = await query<Record<string, unknown>>(
    `WITH flagged AS (
       SELECT
         full_date,
         basin_code,
         basin_name,
         basin_avg_rainfall_mm,
         rolling_3d_rainfall_mm,
         peak_station_water_level,
         total_station_discharge,
         CASE WHEN rolling_3d_rainfall_mm >= 90 THEN 1 ELSE 0 END AS is_surge
       FROM gold_rainfall_river_comparison
       WHERE basin_code = ?
     ),
     grouped AS (
       SELECT *,
         SUM(CASE WHEN is_surge = 0 THEN 1 ELSE 0 END) OVER (ORDER BY full_date) AS grp
       FROM flagged
     )
     SELECT
       CAST(MIN(full_date) AS VARCHAR) AS event_start,
       CAST(MAX(full_date) AS VARCHAR) AS event_end,
       COUNT(*)::INTEGER AS duration_days,
       ROUND(SUM(basin_avg_rainfall_mm), 1) AS total_event_rainfall_mm,
       ROUND(MAX(rolling_3d_rainfall_mm), 1) AS peak_3d_rainfall_mm,
       ROUND(MAX(peak_station_water_level), 2) AS peak_river_level_m,
       ROUND(MAX(total_station_discharge), 1) AS peak_discharge_cumecs
     FROM grouped
     WHERE is_surge = 1
     GROUP BY grp
     HAVING COUNT(*) >= 2
     ORDER BY total_event_rainfall_mm DESC
     LIMIT 8`,
    [basin]
  );

  // Lag correlation check: true calendar rainfall t-0, t-1, t-2, t-3 vs peak river level
  const lagAnalysis = await query<Record<string, unknown>>(
    `WITH scoped AS (
       SELECT full_date, peak_station_water_level, basin_avg_rainfall_mm
       FROM gold_rainfall_river_comparison
       WHERE basin_code = ? AND full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
     ),
     lagged AS (
       SELECT
         c.peak_station_water_level AS lvl,
         c.basin_avg_rainfall_mm AS r0,
         r1.basin_avg_rainfall_mm AS r1,
         r2.basin_avg_rainfall_mm AS r2,
         r3.basin_avg_rainfall_mm AS r3
       FROM scoped c
       LEFT JOIN gold_rainfall_river_comparison r1
         ON r1.basin_code = ? AND r1.full_date = c.full_date - INTERVAL 1 DAY
       LEFT JOIN gold_rainfall_river_comparison r2
         ON r2.basin_code = ? AND r2.full_date = c.full_date - INTERVAL 2 DAY
       LEFT JOIN gold_rainfall_river_comparison r3
         ON r3.basin_code = ? AND r3.full_date = c.full_date - INTERVAL 3 DAY
     )
     SELECT
       ROUND(CORR(lvl, r0), 3) AS lag_0d_corr,
       ROUND(CORR(lvl, r1), 3) AS lag_1d_corr,
       ROUND(CORR(lvl, r2), 3) AS lag_2d_corr,
       ROUND(CORR(lvl, r3), 3) AS lag_3d_corr
     FROM lagged`,
    [basin, startDate, endDate, basin, basin, basin]
  );

  return {
    filters: { basin, startDate, endDate },
    comparison,
    detectedEvents,
    lagAnalysis: lagAnalysis[0] || { lag_0d_corr: null, lag_1d_corr: null, lag_2d_corr: null, lag_3d_corr: null },
  };
}
