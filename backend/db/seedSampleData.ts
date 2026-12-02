import fs from 'fs';
import path from 'path';
import { getConnection, query, rebuildGoldAndParquet } from './duckdbClient.ts';
import { PATHS, ensureLakehouseDirectories } from './lakehousePaths.ts';

export interface BasinDef {
  basinKey: number;
  basinCode: string;
  basinName: string;
  state: string;
  areaSqKm: number;
  primaryRiver: string;
  centerLat: number;
  centerLon: number;
}

export const INDIA_BASINS: BasinDef[] = [
  {
    basinKey: 1,
    basinCode: 'CAUVERY',
    basinName: 'Cauvery River Basin',
    state: 'Tamil Nadu & Karnataka',
    areaSqKm: 81155,
    primaryRiver: 'Cauvery',
    centerLat: 11.15,
    centerLon: 78.05,
  },
  {
    basinKey: 2,
    basinCode: 'VAIGAI',
    basinName: 'Vaigai River Basin',
    state: 'Tamil Nadu',
    areaSqKm: 7031,
    primaryRiver: 'Vaigai',
    centerLat: 9.92,
    centerLon: 78.12,
  },
  {
    basinKey: 3,
    basinCode: 'PALAR',
    basinName: 'Palar & Chennai Basin',
    state: 'Tamil Nadu',
    areaSqKm: 17871,
    primaryRiver: 'Palar',
    centerLat: 12.88,
    centerLon: 79.82,
  },
  {
    basinKey: 4,
    basinCode: 'KRISHNA',
    basinName: 'Krishna River Basin',
    state: 'Maharashtra, Karnataka, Telangana & Andhra Pradesh',
    areaSqKm: 258948,
    primaryRiver: 'Krishna',
    centerLat: 16.45,
    centerLon: 77.65,
  },
  {
    basinKey: 5,
    basinCode: 'GODAVARI',
    basinName: 'Godavari River Basin',
    state: 'Maharashtra, Telangana & Andhra Pradesh',
    areaSqKm: 312812,
    primaryRiver: 'Godavari',
    centerLat: 18.20,
    centerLon: 79.95,
  },
];

interface StationSeed {
  stationKey: number;
  stationId: string;
  stationName: string;
  riverName: string;
  latitude: number;
  longitude: number;
  basinKey: number;
  basinCode: string;
  state: string;
  baseLevel: number;
  warningLevel: number;
  dangerLevel: number;
  thresholdVerified: boolean;
  baseDischarge: number;
  datum: string;
  lagDays: number;
}

const SAMPLE_STATIONS: StationSeed[] = [
  {
    stationKey: 101,
    stationId: 'CWC-TN-CAU-01',
    stationName: 'Biligundlu',
    riverName: 'Cauvery',
    latitude: 12.18,
    longitude: 77.72,
    basinKey: 1,
    basinCode: 'CAUVERY',
    state: 'Tamil Nadu',
    baseLevel: 248.4,
    warningLevel: 251.5,
    dangerLevel: 253.0,
    thresholdVerified: false,
    baseDischarge: 185,
    datum: 'MSL (m)',
    lagDays: 1,
  },
  {
    stationKey: 102,
    stationId: 'CWC-TN-CAU-02',
    stationName: 'Mettur Dam Inflow',
    riverName: 'Cauvery',
    latitude: 11.80,
    longitude: 77.81,
    basinKey: 1,
    basinCode: 'CAUVERY',
    state: 'Tamil Nadu',
    baseLevel: 229.8,
    warningLevel: 233.5,
    dangerLevel: 235.6,
    thresholdVerified: false,
    baseDischarge: 240,
    datum: 'MSL (m)',
    lagDays: 1,
  },
  {
    stationKey: 103,
    stationId: 'CWC-TN-CAU-03',
    stationName: 'Bhavani Sangamam',
    riverName: 'Bhavani',
    latitude: 11.44,
    longitude: 77.68,
    basinKey: 1,
    basinCode: 'CAUVERY',
    state: 'Tamil Nadu',
    baseLevel: 158.2,
    warningLevel: 161.4,
    dangerLevel: 163.0,
    thresholdVerified: false,
    baseDischarge: 145,
    datum: 'MSL (m)',
    lagDays: 2,
  },
  {
    stationKey: 104,
    stationId: 'CWC-TN-CAU-04',
    stationName: 'Musiri Gauge',
    riverName: 'Cauvery',
    latitude: 10.95,
    longitude: 78.44,
    basinKey: 1,
    basinCode: 'CAUVERY',
    state: 'Tamil Nadu',
    baseLevel: 82.4,
    warningLevel: 85.8,
    dangerLevel: 87.2,
    thresholdVerified: false,
    baseDischarge: 310,
    datum: 'MSL (m)',
    lagDays: 2,
  },
  {
    stationKey: 105,
    stationId: 'CWC-TN-CAU-05',
    stationName: 'Grand Anicut (Kallanai)',
    riverName: 'Cauvery',
    latitude: 10.83,
    longitude: 78.82,
    basinKey: 1,
    basinCode: 'CAUVERY',
    state: 'Tamil Nadu',
    baseLevel: 60.2,
    warningLevel: 63.1,
    dangerLevel: 64.5,
    thresholdVerified: false,
    baseDischarge: 345,
    datum: 'MSL (m)',
    lagDays: 3,
  },
  {
    stationKey: 201,
    stationId: 'CWC-TN-VAI-01',
    stationName: 'Madurai Vaigai Bridge',
    riverName: 'Vaigai',
    latitude: 9.93,
    longitude: 78.12,
    basinKey: 2,
    basinCode: 'VAIGAI',
    state: 'Tamil Nadu',
    baseLevel: 131.5,
    warningLevel: 134.2,
    dangerLevel: 135.8,
    thresholdVerified: false,
    baseDischarge: 68,
    datum: 'MSL (m)',
    lagDays: 1,
  },
  {
    stationKey: 301,
    stationId: 'CWC-TN-PAL-01',
    stationName: 'Chengalpattu Palar',
    riverName: 'Palar',
    latitude: 12.69,
    longitude: 79.97,
    basinKey: 3,
    basinCode: 'PALAR',
    state: 'Tamil Nadu',
    baseLevel: 32.6,
    warningLevel: 35.8,
    dangerLevel: 37.5,
    thresholdVerified: false,
    baseDischarge: 112,
    datum: 'MSL (m)',
    lagDays: 1,
  },
  {
    stationKey: 401,
    stationId: 'CWC-AP-KRI-01',
    stationName: 'Vijayawada Prakasam Barrage',
    riverName: 'Krishna',
    latitude: 16.51,
    longitude: 80.60,
    basinKey: 4,
    basinCode: 'KRISHNA',
    state: 'Andhra Pradesh',
    baseLevel: 14.8,
    warningLevel: 17.5,
    dangerLevel: 19.2,
    thresholdVerified: false,
    baseDischarge: 820,
    datum: 'MSL (m)',
    lagDays: 2,
  },
  {
    stationKey: 501,
    stationId: 'CWC-AP-GOD-01',
    stationName: 'Bhadrachalam',
    riverName: 'Godavari',
    latitude: 17.67,
    longitude: 80.89,
    basinKey: 5,
    basinCode: 'GODAVARI',
    state: 'Telangana',
    baseLevel: 38.4,
    warningLevel: 43.0,
    dangerLevel: 48.0,
    thresholdVerified: false,
    baseDischarge: 1420,
    datum: 'MSL (m)',
    lagDays: 2,
  },
];

interface GridSeed {
  gridKey: number;
  latitude: number;
  longitude: number;
  district: string;
  basinKey: number;
  basinCode: string;
}

const SAMPLE_GRIDS: GridSeed[] = [
  // Cauvery Basin (Tamil Nadu & Upper Catchment) — 0.25° IMD-compatible grid centers
  { gridKey: 1, latitude: 12.25, longitude: 75.75, district: 'Kodagu', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 2, latitude: 12.25, longitude: 76.75, district: 'Mysuru', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 3, latitude: 12.00, longitude: 77.75, district: 'Dharmapuri', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 4, latitude: 11.75, longitude: 78.00, district: 'Salem', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 5, latitude: 11.50, longitude: 77.50, district: 'Erode', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 6, latitude: 11.25, longitude: 78.25, district: 'Namakkal', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 7, latitude: 11.00, longitude: 78.75, district: 'Tiruchirappalli', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 8, latitude: 10.75, longitude: 79.25, district: 'Thanjavur', basinKey: 1, basinCode: 'CAUVERY' },
  { gridKey: 9, latitude: 10.75, longitude: 79.75, district: 'Nagapattinam', basinKey: 1, basinCode: 'CAUVERY' },
  // Vaigai Basin
  { gridKey: 10, latitude: 10.00, longitude: 77.50, district: 'Theni', basinKey: 2, basinCode: 'VAIGAI' },
  { gridKey: 11, latitude: 10.00, longitude: 78.25, district: 'Madurai', basinKey: 2, basinCode: 'VAIGAI' },
  { gridKey: 12, latitude: 9.50, longitude: 78.75, district: 'Ramanathapuram', basinKey: 2, basinCode: 'VAIGAI' },
  // Palar & Chennai Basin
  { gridKey: 13, latitude: 13.00, longitude: 80.25, district: 'Chennai', basinKey: 3, basinCode: 'PALAR' },
  { gridKey: 14, latitude: 12.75, longitude: 79.75, district: 'Kanchipuram', basinKey: 3, basinCode: 'PALAR' },
  { gridKey: 15, latitude: 12.75, longitude: 79.00, district: 'Vellore', basinKey: 3, basinCode: 'PALAR' },
  // Krishna Basin
  { gridKey: 16, latitude: 16.50, longitude: 80.50, district: 'Krishna (Vijayawada)', basinKey: 4, basinCode: 'KRISHNA' },
  { gridKey: 17, latitude: 16.25, longitude: 77.50, district: 'Raichur', basinKey: 4, basinCode: 'KRISHNA' },
  // Godavari Basin
  { gridKey: 18, latitude: 17.75, longitude: 81.00, district: 'Bhadradri Kothagudem', basinKey: 5, basinCode: 'GODAVARI' },
  { gridKey: 19, latitude: 18.75, longitude: 79.50, district: 'Karimnagar', basinKey: 5, basinCode: 'GODAVARI' },
];

export function getIndianSeason(month: number): string {
  if (month >= 6 && month <= 9) return 'Southwest Monsoon';
  if (month >= 10 && month <= 12) return 'Northeast Monsoon';
  if (month >= 1 && month <= 2) return 'Winter';
  return 'Pre-Monsoon';
}

function deterministicNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Generates realistic Indian monsoon & flood-event rainfall (mm/day)
 * for clearly-labelled sample testing across 2024-06-01 to 2025-12-31.
 */
function simulateRainfallMm(dateStr: string, month: number, dayOfYear: number, grid: GridSeed): number | null {
  const seed = dayOfYear * 31 + grid.gridKey * 17 + Number(dateStr.slice(0, 4)) * 7;
  const r = deterministicNoise(seed);

  // Deliberately preserve ~1.4% missing observations as NULL (never converted to 0)
  if (r > 0.986) return null;

  let base = 0;

  // Tamil Nadu coastal/delta & Palar/Vaigai peak in Northeast Monsoon (Oct–Dec)
  if (grid.basinCode === 'CAUVERY' || grid.basinCode === 'VAIGAI' || grid.basinCode === 'PALAR') {
    const isUpperCauvery = grid.district === 'Kodagu' || grid.district === 'Mysuru';
    if (isUpperCauvery && month >= 6 && month <= 9) {
      base = r > 0.25 ? 14 + r * 58 : 2.1;
    } else if (month >= 10 && month <= 12) {
      base = r > 0.30 ? 11 + r * 44 : 1.2;
    } else if (month >= 6 && month <= 9) {
      base = r > 0.45 ? 5 + r * 22 : 0.4;
    } else {
      base = r > 0.78 ? r * 9 : 0;
    }
  } else {
    // Krishna & Godavari peak in Southwest Monsoon (Jun–Sep)
    if (month >= 6 && month <= 9) {
      base = r > 0.25 ? 12 + r * 52 : 1.5;
    } else if (month === 10) {
      base = r > 0.48 ? 6 + r * 24 : 0.6;
    } else {
      base = r > 0.82 ? r * 8 : 0;
    }
  }

  // Named sample historical flood-event pulses (clearly labelled SAMPLE_SEED)
  // Event 1: Southwest Monsoon Upper Cauvery Surge (July 2024)
  if (dateStr >= '2024-07-16' && dateStr <= '2024-07-24' && grid.basinCode === 'CAUVERY') {
    const boost = (grid.district === 'Kodagu' || grid.district === 'Mysuru' || grid.district === 'Dharmapuri') ? 92 : 34;
    base += boost * (0.65 + 0.55 * deterministicNoise(seed + 11));
  }
  // Event 2: Northeast Monsoon Cyclone-style Tamil Nadu Surge (Nov 29 – Dec 5, 2024)
  if (dateStr >= '2024-11-29' && dateStr <= '2024-12-05' && (grid.basinCode === 'CAUVERY' || grid.basinCode === 'PALAR' || grid.basinCode === 'VAIGAI')) {
    const boost = grid.basinCode === 'PALAR' ? 128 : 88;
    base += boost * (0.6 + 0.65 * deterministicNoise(seed + 19));
  }
  // Event 3: Heavy Northeast Monsoon Spell (Nov 10 – Nov 16, 2025)
  if (dateStr >= '2025-11-10' && dateStr <= '2025-11-16' && (grid.basinCode === 'CAUVERY' || grid.basinCode === 'VAIGAI' || grid.basinCode === 'PALAR')) {
    base += 78 * (0.55 + 0.6 * deterministicNoise(seed + 29));
  }
  // Event 4: Godavari / Krishna Monsoon Peak (Aug 12 – Aug 19, 2025)
  if (dateStr >= '2025-08-12' && dateStr <= '2025-08-19' && (grid.basinCode === 'GODAVARI' || grid.basinCode === 'KRISHNA')) {
    base += 96 * (0.6 + 0.55 * deterministicNoise(seed + 37));
  }

  return Number(Math.max(0, base).toFixed(1));
}

export async function seedSampleDatasetIfEmpty(forceReset = false): Promise<{ seeded: boolean; rainfallRows: number; riverRows: number }> {
  const conn = await getConnection();

  if (!forceReset) {
    const existing = await query<{ cnt: number }>(`SELECT COUNT(*)::INTEGER AS cnt FROM fact_rainfall_grid_daily`);
    if (existing[0] && existing[0].cnt > 0) {
      return { seeded: false, rainfallRows: existing[0].cnt, riverRows: 0 };
    }
  } else {
    const tablesToClear = [
      'bronze_imd_rainfall',
      'bronze_cwc_river',
      'silver_rainfall_grid_daily',
      'silver_river_observations',
      'fact_rainfall_grid_daily',
      'fact_river_daily',
      'dim_grid',
      'dim_station',
      'dim_basin',
      'dim_date',
      'ingestion_runs',
      'data_quality_reports',
      'pipeline_runs',
      'pipeline_task_logs',
    ];
    for (const t of tablesToClear) {
      await conn.run(`DELETE FROM ${t}`);
    }
  }

  ensureLakehouseDirectories();
  const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);

  // 1. Populate dim_basin
  for (const b of INDIA_BASINS) {
    await conn.run(
      `INSERT INTO dim_basin (basin_key, basin_code, basin_name, state, area_sq_km, primary_river, center_lat, center_lon)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (basin_key) DO UPDATE SET
         basin_name = EXCLUDED.basin_name,
         state = EXCLUDED.state,
         area_sq_km = EXCLUDED.area_sq_km,
         primary_river = EXCLUDED.primary_river,
         center_lat = EXCLUDED.center_lat,
         center_lon = EXCLUDED.center_lon`,
      [b.basinKey, b.basinCode, b.basinName, b.state, b.areaSqKm, b.primaryRiver, b.centerLat, b.centerLon]
    );
  }

  // 2. Populate dim_station
  for (const s of SAMPLE_STATIONS) {
    await conn.run(
      `INSERT INTO dim_station (station_key, station_id, station_name, river_name, latitude, longitude, basin_key, warning_level_m, danger_level_m, threshold_verified, reference_datum)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (station_key) DO UPDATE SET
         station_name = EXCLUDED.station_name,
         river_name = EXCLUDED.river_name,
         latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude,
         basin_key = EXCLUDED.basin_key,
         warning_level_m = EXCLUDED.warning_level_m,
         danger_level_m = EXCLUDED.danger_level_m,
         threshold_verified = EXCLUDED.threshold_verified,
         reference_datum = EXCLUDED.reference_datum`,
      [s.stationKey, s.stationId, s.stationName, s.riverName, s.latitude, s.longitude, s.basinKey, s.warningLevel, s.dangerLevel, s.thresholdVerified, s.datum]
    );
  }

  // 3. Populate dim_grid
  for (const g of SAMPLE_GRIDS) {
    await conn.run(
      `INSERT INTO dim_grid (grid_key, latitude, longitude, grid_resolution, district_name, basin_key)
       VALUES (?, ?, ?, '0.25x0.25 deg', ?, ?)
       ON CONFLICT (grid_key) DO UPDATE SET
         district_name = EXCLUDED.district_name,
         basin_key = EXCLUDED.basin_key`,
      [g.gridKey, g.latitude, g.longitude, g.district, g.basinKey]
    );
  }

  // 4. Generate Date Range: 2024-06-01 to 2025-12-31 (579 days covering two full monsoon cycles)
  const dates: Array<{ dateKey: number; fullDate: string; day: number; month: number; year: number; season: string; dayOfYear: number }> = [];
  const start = new Date('2024-06-01T00:00:00Z');
  const end = new Date('2025-12-31T00:00:00Z');
  for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const fullDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dateKey = year * 10000 + month * 100 + day;
    const jan1 = Date.UTC(year, 0, 1);
    const dayOfYear = Math.floor((d.getTime() - jan1) / 86400000) + 1;
    dates.push({ dateKey, fullDate, day, month, year, season: getIndianSeason(month), dayOfYear });
  }

  // Bulk insert dim_date using appender
  const dateAppender = await conn.createAppender('dim_date');
  for (const dt of dates) {
    dateAppender.appendInteger(dt.dateKey);
    dateAppender.appendVarchar(dt.fullDate);
    dateAppender.appendInteger(dt.day);
    dateAppender.appendInteger(dt.month);
    dateAppender.appendInteger(dt.year);
    dateAppender.appendVarchar(dt.season);
    dateAppender.endRow();
  }
  dateAppender.flushSync();
  dateAppender.closeSync();

  // 5. Generate Bronze, Silver & Fact Rainfall (keep basin daily mean map to drive lagged river hydrographs)
  const basinDailyRain = new Map<string, number>();
  const rainIngestionId = 'ING-SAMPLE-IMD-001';
  const cwcIngestionId = 'ING-SAMPLE-CWC-001';

  const bronzeRainAppender = await conn.createAppender('bronze_imd_rainfall');
  const silverRainAppender = await conn.createAppender('silver_rainfall_grid_daily');
  const factRainAppender = await conn.createAppender('fact_rainfall_grid_daily');

  let rainTotal = 0;
  let rainMissing = 0;
  const sampleImdCsvLines: string[] = ['date,latitude,longitude,rainfall_mm,district,basin,quality_flag'];

  for (let di = 0; di < dates.length; di++) {
    const dt = dates[di];
    const basinSum = new Map<string, { sum: number; count: number }>();

    for (const g of SAMPLE_GRIDS) {
      const mm = simulateRainfallMm(dt.fullDate, dt.month, dt.dayOfYear, g);
      const qFlag = mm === null ? 'MISSING_OBS' : mm >= 64.5 ? 'IMD_HEAVY_RAIN' : 'VALID';
      if (mm === null) {
        rainMissing++;
      } else {
        const cur = basinSum.get(g.basinCode) || { sum: 0, count: 0 };
        cur.sum += mm;
        cur.count += 1;
        basinSum.set(g.basinCode, cur);
      }

      const bronzeId = `BRZ-IMD-${dt.dateKey}-${g.gridKey}`;
      bronzeRainAppender.appendVarchar(bronzeId);
      bronzeRainAppender.appendVarchar(rainIngestionId);
      bronzeRainAppender.appendVarchar('sample_imd_gridded_rainfall_2024_2025.csv');
      bronzeRainAppender.appendVarchar('CSV');
      bronzeRainAppender.appendVarchar('SAMPLE_SEED');
      bronzeRainAppender.appendVarchar(nowIso);
      bronzeRainAppender.appendVarchar(dt.fullDate);
      bronzeRainAppender.appendDouble(g.latitude);
      bronzeRainAppender.appendDouble(g.longitude);
      if (mm === null) bronzeRainAppender.appendNull(); else bronzeRainAppender.appendDouble(mm);
      bronzeRainAppender.appendVarchar(g.district);
      bronzeRainAppender.appendVarchar(g.basinCode);
      bronzeRainAppender.appendVarchar(qFlag);
      bronzeRainAppender.endRow();

      const recKey = `${dt.fullDate}|${g.latitude}|${g.longitude}`;
      silverRainAppender.appendVarchar(recKey);
      silverRainAppender.appendVarchar(dt.fullDate);
      silverRainAppender.appendDouble(g.latitude);
      silverRainAppender.appendDouble(g.longitude);
      silverRainAppender.appendVarchar('0.25x0.25 deg');
      silverRainAppender.appendVarchar(g.district);
      silverRainAppender.appendVarchar(g.basinCode);
      if (mm === null) silverRainAppender.appendNull(); else silverRainAppender.appendDouble(mm);
      silverRainAppender.appendVarchar(qFlag);
      silverRainAppender.appendVarchar('SAMPLE_SEED');
      silverRainAppender.appendVarchar(rainIngestionId);
      silverRainAppender.appendVarchar(nowIso);
      silverRainAppender.endRow();

      factRainAppender.appendInteger(dt.dateKey);
      factRainAppender.appendInteger(g.gridKey);
      factRainAppender.appendInteger(g.basinKey);
      if (mm === null) factRainAppender.appendNull(); else factRainAppender.appendDouble(mm);
      factRainAppender.appendVarchar('SAMPLE_SEED');
      factRainAppender.appendVarchar(qFlag);
      factRainAppender.endRow();

      rainTotal++;
      // Write last 14 days to a sample raw bronze CSV on disk for real file auditability
      if (di >= dates.length - 14) {
        sampleImdCsvLines.push(`${dt.fullDate},${g.latitude},${g.longitude},${mm === null ? '' : mm},${g.district},${g.basinCode},${qFlag}`);
      }
    }

    for (const [bCode, agg] of basinSum.entries()) {
      basinDailyRain.set(`${bCode}|${dt.fullDate}`, agg.count > 0 ? agg.sum / agg.count : 0);
    }
  }

  // Add 2 intentional duplicate records in Bronze to verify deduplication reporting in Data Quality
  for (let dup = 1; dup <= 2; dup++) {
    bronzeRainAppender.appendVarchar(`BRZ-IMD-DUP-${dup}`);
    bronzeRainAppender.appendVarchar(rainIngestionId);
    bronzeRainAppender.appendVarchar('sample_imd_gridded_rainfall_2024_2025.csv');
    bronzeRainAppender.appendVarchar('CSV');
    bronzeRainAppender.appendVarchar('SAMPLE_SEED');
    bronzeRainAppender.appendVarchar(nowIso);
    bronzeRainAppender.appendVarchar('2025-11-12');
    bronzeRainAppender.appendDouble(11.00);
    bronzeRainAppender.appendDouble(78.75);
    bronzeRainAppender.appendDouble(84.2);
    bronzeRainAppender.appendVarchar('Tiruchirappalli');
    bronzeRainAppender.appendVarchar('CAUVERY');
    bronzeRainAppender.appendVarchar('DUPLICATE_SOURCE_ROW');
    bronzeRainAppender.endRow();
  }

  bronzeRainAppender.flushSync();
  bronzeRainAppender.closeSync();
  silverRainAppender.flushSync();
  silverRainAppender.closeSync();
  factRainAppender.flushSync();
  factRainAppender.closeSync();

  // 6. Generate Bronze, Silver & Fact River Gauge observations with physical rainfall-runoff lag
  const bronzeRiverAppender = await conn.createAppender('bronze_cwc_river');
  const silverRiverAppender = await conn.createAppender('silver_river_observations');
  const factRiverAppender = await conn.createAppender('fact_river_daily');

  let riverTotal = 0;
  let riverMissing = 0;
  const sampleCwcCsvLines: string[] = [
    'station_id,station_name,river_name,basin_name,state,latitude,longitude,timestamp,water_level_m,discharge_cumecs,warning_level_m,danger_level_m,datum,quality_flag',
  ];

  for (const s of SAMPLE_STATIONS) {
    let storageIndex = 0;
    for (let di = 0; di < dates.length; di++) {
      const dt = dates[di];
      const lagIdx = Math.max(0, di - s.lagDays);
      const laggedDate = dates[lagIdx].fullDate;
      const prevLagDate = dates[Math.max(0, lagIdx - 1)].fullDate;
      const rainLag = basinDailyRain.get(`${s.basinCode}|${laggedDate}`) || 0;
      const rainPrev = basinDailyRain.get(`${s.basinCode}|${prevLagDate}`) || 0;

      // Exponential catchment storage recession + lagged rainfall inflow
      storageIndex = storageIndex * 0.72 + (rainLag * 0.65 + rainPrev * 0.35) * 0.036;

      const seed = dt.dayOfYear * 13 + s.stationKey * 7 + dt.year;
      const noise = deterministicNoise(seed);

      // Preserve ~1.2% missing water-level readings as NULL (never coerced to zero)
      const isMissing = noise > 0.988;
      // Preserve ~15% stations/days without discharge measurement (null) to mirror real India-WRIS availability
      const hasDischarge = !isMissing && (s.stationKey !== 301 || noise < 0.72);

      let waterLevel: number | null = null;
      let maxLvl: number | null = null;
      let minLvl: number | null = null;
      let discharge: number | null = null;

      if (isMissing) {
        riverMissing++;
      } else {
        const seasonalWave = Math.sin(((dt.month - 4) / 12) * Math.PI * 2) * 0.45;
        const levelDelta = Math.min(6.4, storageIndex * 0.95 + seasonalWave + (noise - 0.5) * 0.25);
        waterLevel = Number((s.baseLevel + Math.max(-0.6, levelDelta)).toFixed(2));
        maxLvl = Number((waterLevel + 0.12 + noise * 0.28).toFixed(2));
        minLvl = Number((waterLevel - 0.10 - noise * 0.20).toFixed(2));
        if (hasDischarge) {
          const flowFactor = Math.pow(Math.max(0.2, 1 + Math.max(0, levelDelta) * 0.48), 1.65);
          discharge = Number((s.baseDischarge * flowFactor).toFixed(1));
        }
      }

      const obsTs = `${dt.fullDate} 08:00:00`;
      const qFlag = isMissing ? 'SENSOR_GAP_NULL' : hasDischarge ? 'PROVISIONAL_SAMPLE' : 'LEVEL_ONLY_NO_DISCHARGE';

      bronzeRiverAppender.appendVarchar(`BRZ-CWC-${dt.dateKey}-${s.stationKey}`);
      bronzeRiverAppender.appendVarchar(cwcIngestionId);
      bronzeRiverAppender.appendVarchar('sample_cwc_river_levels_2024_2025.csv');
      bronzeRiverAppender.appendVarchar('CSV');
      bronzeRiverAppender.appendVarchar('SAMPLE_SEED');
      bronzeRiverAppender.appendVarchar(nowIso);
      bronzeRiverAppender.appendVarchar(s.stationId);
      bronzeRiverAppender.appendVarchar(s.stationName);
      bronzeRiverAppender.appendVarchar(s.riverName);
      bronzeRiverAppender.appendVarchar(s.basinCode);
      bronzeRiverAppender.appendVarchar(s.state);
      bronzeRiverAppender.appendDouble(s.latitude);
      bronzeRiverAppender.appendDouble(s.longitude);
      bronzeRiverAppender.appendVarchar(obsTs);
      if (waterLevel === null) bronzeRiverAppender.appendNull(); else bronzeRiverAppender.appendDouble(waterLevel);
      if (discharge === null) bronzeRiverAppender.appendNull(); else bronzeRiverAppender.appendDouble(discharge);
      bronzeRiverAppender.appendDouble(s.warningLevel);
      bronzeRiverAppender.appendDouble(s.dangerLevel);
      bronzeRiverAppender.appendVarchar(s.datum);
      bronzeRiverAppender.appendVarchar(qFlag);
      bronzeRiverAppender.endRow();

      silverRiverAppender.appendVarchar(`${s.stationId}|${dt.fullDate}`);
      silverRiverAppender.appendVarchar(s.stationId);
      silverRiverAppender.appendVarchar(s.stationName);
      silverRiverAppender.appendVarchar(s.riverName);
      silverRiverAppender.appendVarchar(s.basinCode);
      silverRiverAppender.appendVarchar(s.state);
      silverRiverAppender.appendDouble(s.latitude);
      silverRiverAppender.appendDouble(s.longitude);
      silverRiverAppender.appendVarchar(dt.fullDate);
      silverRiverAppender.appendVarchar(obsTs);
      if (waterLevel === null) silverRiverAppender.appendNull(); else silverRiverAppender.appendDouble(waterLevel);
      if (discharge === null) silverRiverAppender.appendNull(); else silverRiverAppender.appendDouble(discharge);
      silverRiverAppender.appendDouble(s.warningLevel);
      silverRiverAppender.appendDouble(s.dangerLevel);
      silverRiverAppender.appendVarchar(s.datum);
      silverRiverAppender.appendVarchar(qFlag);
      silverRiverAppender.appendVarchar('SAMPLE_SEED');
      silverRiverAppender.appendVarchar(cwcIngestionId);
      silverRiverAppender.appendVarchar(nowIso);
      silverRiverAppender.endRow();

      factRiverAppender.appendInteger(dt.dateKey);
      factRiverAppender.appendInteger(s.stationKey);
      if (waterLevel === null) factRiverAppender.appendNull(); else factRiverAppender.appendDouble(waterLevel);
      if (maxLvl === null) factRiverAppender.appendNull(); else factRiverAppender.appendDouble(maxLvl);
      if (minLvl === null) factRiverAppender.appendNull(); else factRiverAppender.appendDouble(minLvl);
      if (discharge === null) factRiverAppender.appendNull(); else factRiverAppender.appendDouble(discharge);
      factRiverAppender.appendInteger(isMissing ? 0 : 4);
      factRiverAppender.appendVarchar('SAMPLE_SEED');
      factRiverAppender.appendVarchar(qFlag);
      factRiverAppender.endRow();

      riverTotal++;
      if (di >= dates.length - 14) {
        sampleCwcCsvLines.push(
          `${s.stationId},${s.stationName},${s.riverName},${s.basinCode},${s.state},${s.latitude},${s.longitude},${obsTs},${waterLevel ?? ''},${discharge ?? ''},${s.warningLevel},${s.dangerLevel},${s.datum},${qFlag}`
        );
      }
    }
  }

  bronzeRiverAppender.flushSync();
  bronzeRiverAppender.closeSync();
  silverRiverAppender.flushSync();
  silverRiverAppender.closeSync();
  factRiverAppender.flushSync();
  factRiverAppender.closeSync();

  // Save sample raw CSV snapshots in /lakehouse/bronze/raw/
  const imdSamplePath = path.join(PATHS.bronzeRaw, 'sample_imd_gridded_rainfall_2024_2025.csv');
  const cwcSamplePath = path.join(PATHS.bronzeRaw, 'sample_cwc_river_levels_2024_2025.csv');
  fs.writeFileSync(imdSamplePath, sampleImdCsvLines.join('\n'), 'utf8');
  fs.writeFileSync(cwcSamplePath, sampleCwcCsvLines.join('\n'), 'utf8');

  const imdBytes = fs.statSync(imdSamplePath).size;
  const cwcBytes = fs.statSync(cwcSamplePath).size;

  // Record sample ingestion runs in operational metadata
  await conn.run(
    `INSERT INTO ingestion_runs VALUES (?, 'IMD', 'RAINFALL_GRID', 'sample_imd_gridded_rainfall_2024_2025.csv', 'CSV', ?, 'SAMPLE_SEED', 'COMPLETED', ?, ?, 0, 2, ?, ?, NULL, ?, ?)
     ON CONFLICT (ingestion_id) DO UPDATE SET
       total_rows = EXCLUDED.total_rows,
       accepted_rows = EXCLUDED.accepted_rows,
       missing_value_rows = EXCLUDED.missing_value_rows,
       completed_at = EXCLUDED.completed_at`,
    [rainIngestionId, imdBytes, rainTotal + 2, rainTotal, rainMissing, `${PATHS.bronzeParquet}/bronze_imd_rainfall.parquet`, nowIso, nowIso]
  );
  await conn.run(
    `INSERT INTO ingestion_runs VALUES (?, 'CWC / India-WRIS', 'RIVER_GAUGE', 'sample_cwc_river_levels_2024_2025.csv', 'CSV', ?, 'SAMPLE_SEED', 'COMPLETED', ?, ?, 0, 0, ?, ?, NULL, ?, ?)
     ON CONFLICT (ingestion_id) DO UPDATE SET
       total_rows = EXCLUDED.total_rows,
       accepted_rows = EXCLUDED.accepted_rows,
       missing_value_rows = EXCLUDED.missing_value_rows,
       completed_at = EXCLUDED.completed_at`,
    [cwcIngestionId, cwcBytes, riverTotal, riverTotal, riverMissing, `${PATHS.bronzeParquet}/bronze_cwc_river.parquet`, nowIso, nowIso]
  );

  // Build Gold analytical layer and materialize Parquet files
  await rebuildGoldAndParquet();

  return { seeded: true, rainfallRows: rainTotal, riverRows: riverTotal };
}
