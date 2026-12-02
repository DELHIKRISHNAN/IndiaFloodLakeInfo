import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { parse as parseCsv } from 'csv-parse/sync';
import { NetCDFReader } from 'netcdfjs';
import { exec, getConnection, query, rebuildGoldAndParquet } from '../db/duckdbClient.ts';
import { ensureLakehouseDirectories, PATHS, resolveConfinedPath, sanitizeFilename, sqlEscapePath } from '../db/lakehousePaths.ts';
import { getIndianSeason } from '../db/seedSampleData.ts';
import { runDataQualityChecks } from './qualityService.ts';

export type DatasetType = 'RAINFALL_GRID' | 'RIVER_GAUGE';

export interface ParsedRainfallRow {
  date: string;
  latitude: number;
  longitude: number;
  rainfall_mm: number | null;
  district: string;
  basin: string;
  quality_flag: string;
}

export interface ParsedRiverRow {
  station_id: string;
  station_name: string;
  river_name: string;
  basin_name: string | null;
  state: string | null;
  latitude: number;
  longitude: number;
  timestamp: string;
  obs_date: string;
  water_level_m: number | null;
  discharge_cumecs: number | null;
  warning_level_m: number | null;
  danger_level_m: number | null;
  datum: string | null;
  quality_flag: string;
}

export interface IngestionValidationPreview {
  valid: boolean;
  fileName: string;
  fileFormat: 'CSV' | 'NETCDF' | 'PARQUET';
  fileSizeBytes: number;
  datasetType: DatasetType;
  detectedColumns: string[];
  totalRows: number;
  validRows: number;
  rejectedRows: number;
  duplicateRows: number;
  missingValueRows: number;
  errors: string[];
  warnings: string[];
  sampleRows: Array<Record<string, unknown>>;
}

function normalizeBasinCode(raw: string | undefined, lat: number, lon: number): string | null {
  const upper = (raw || '').trim().toUpperCase();
  if (upper.includes('CAUVERY') || upper.includes('KAVERI')) return 'CAUVERY';
  if (upper.includes('VAIGAI')) return 'VAIGAI';
  if (upper.includes('PALAR') || upper.includes('CHENNAI')) return 'PALAR';
  if (upper.includes('KRISHNA')) return 'KRISHNA';
  if (upper.includes('GODAVARI')) return 'GODAVARI';
  // Only assign Cauvery bounding envelope when no explicit basin is supplied; never force outside cells into another basin
  if (lat >= 10.0 && lat <= 13.5 && lon >= 75.5 && lon <= 80.0) return 'CAUVERY';
  return null;
}

function parseNullableNumber(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  if (s === '' || s.toLowerCase() === 'null' || s.toLowerCase() === 'na' || s.toLowerCase() === 'nan' || s === '-999' || s === '-9999') {
    return null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function isValidIsoDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const parsed = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(d);
}

function extractDateString(val: unknown): string | null {
  if (!val) return null;
  const s = String(val).trim();
  const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch && isValidIsoDate(isoMatch[1])) return isoMatch[1];
  const dmyMatch = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmyMatch) {
    const iso = `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
    if (isValidIsoDate(iso)) return iso;
  }
  return null;
}

function detectFileFormat(fileName: string): 'CSV' | 'NETCDF' | 'PARQUET' {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.csv') return 'CSV';
  if (ext === '.nc' || ext === '.nc4' || ext === '.cdf') return 'NETCDF';
  if (ext === '.parquet') return 'PARQUET';
  throw new Error(`Unsupported file extension "${ext}". Supported formats: .csv, .nc, .parquet`);
}

async function readRawRecordsFromBuffer(
  buffer: Buffer,
  fileName: string,
  format: 'CSV' | 'NETCDF' | 'PARQUET'
): Promise<{ records: Array<Record<string, unknown>>; columns: string[] }> {
  if (format === 'CSV') {
    const text = buffer.toString('utf8');
    const records = parseCsv(text, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    }) as Array<Record<string, unknown>>;
    const columns = records.length > 0 ? Object.keys(records[0]) : [];
    return { records, columns };
  }

  if (format === 'NETCDF') {
    const reader = new NetCDFReader(buffer);
    const varNames = reader.variables.map((v) => v.name);
    const latVar = varNames.find((n) => /^(lat|latitude|y)$/i.test(n));
    const lonVar = varNames.find((n) => /^(lon|longitude|x)$/i.test(n));
    const timeVar = varNames.find((n) => /^(time|date|day)$/i.test(n));
    const rainVar = varNames.find((n) => /^(rain|rf|rainfall|precip|pr|precipitation)$/i.test(n));

    if (!latVar || !lonVar || !rainVar) {
      throw new Error(
        `NetCDF file missing required IMD grid variables (lat/latitude, lon/longitude, rf/rainfall/precip). Found: ${varNames.join(', ')}`
      );
    }

    const lats = reader.getDataVariable(latVar) as number[];
    const lons = reader.getDataVariable(lonVar) as number[];
    const times = timeVar ? (reader.getDataVariable(timeVar) as number[]) : [0];
    const rainData = reader.getDataVariable(rainVar) as number[];

    const records: Array<Record<string, unknown>> = [];
    const baseEpoch = new Date('2025-01-01T00:00:00Z').getTime();
    let idx = 0;

    for (let t = 0; t < Math.min(times.length, 366); t++) {
      const dayOffset = Number(times[t]) || t;
      const dt = new Date(baseEpoch + dayOffset * 86400000);
      const dateStr = dt.toISOString().slice(0, 10);

      for (let li = 0; li < lats.length; li++) {
        for (let lo = 0; lo < lons.length; lo++) {
          const val = rainData[idx++];
          const cleanVal = val === undefined || Number.isNaN(val) || val < -90 ? null : Number(Number(val).toFixed(2));
          records.push({
            date: dateStr,
            latitude: Number(Number(lats[li]).toFixed(4)),
            longitude: Number(Number(lons[lo]).toFixed(4)),
            rainfall_mm: cleanVal,
            district: 'IMD NetCDF Grid',
            basin: normalizeBasinCode('', Number(lats[li]), Number(lons[lo])),
            quality_flag: cleanVal === null ? 'NETCDF_FILL_NULL' : 'IMD_NETCDF_VALID',
          });
          if (records.length >= 25000) break;
        }
        if (records.length >= 25000) break;
      }
      if (records.length >= 25000) break;
    }

    return {
      records,
      columns: ['date', 'latitude', 'longitude', 'rainfall_mm', 'district', 'basin', 'quality_flag'],
    };
  }

  // PARQUET via DuckDB native parquet reader on confined temporary path
  ensureLakehouseDirectories();
  const safeTmpName = `tmp_${Date.now()}_${sanitizeFilename(fileName)}`;
  const tmpPath = resolveConfinedPath(PATHS.bronzeRaw, safeTmpName);
  fs.writeFileSync(tmpPath, buffer);
  try {
    const records = await query<Record<string, unknown>>(
      `SELECT * FROM read_parquet('${sqlEscapePath(tmpPath)}') LIMIT 25000`
    );
    const columns = records.length > 0 ? Object.keys(records[0]) : [];
    return { records, columns };
  } finally {
    if (fs.existsSync(tmpPath)) {
      fs.unlinkSync(tmpPath);
    }
  }
}

function pickField(row: Record<string, unknown>, candidates: string[]): unknown {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const match = keys.find((k) => k.toLowerCase().trim() === cand.toLowerCase());
    if (match !== undefined) return row[match];
  }
  return undefined;
}

function validateAndParseRows(
  records: Array<Record<string, unknown>>,
  datasetType: DatasetType
): {
  rainfallRows: ParsedRainfallRow[];
  riverRows: ParsedRiverRow[];
  rejectedRows: number;
  duplicateRows: number;
  missingValueRows: number;
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  let rejectedRows = 0;
  let duplicateRows = 0;
  let missingValueRows = 0;

  if (records.length === 0) {
    errors.push('Uploaded dataset contains zero data rows.');
    return { rainfallRows: [], riverRows: [], rejectedRows: 0, duplicateRows: 0, missingValueRows: 0, errors, warnings };
  }

  if (datasetType === 'RAINFALL_GRID') {
    const seen = new Set<string>();
    const validRows: ParsedRainfallRow[] = [];

    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      const dateStr = extractDateString(pickField(r, ['date', 'obs_date', 'full_date', 'day', 'time']));
      const lat = parseNullableNumber(pickField(r, ['latitude', 'lat', 'y']));
      const lon = parseNullableNumber(pickField(r, ['longitude', 'lon', 'lng', 'x']));
      const rain = parseNullableNumber(pickField(r, ['rainfall_mm', 'rainfall', 'rf', 'precip_mm', 'precipitation']));
      const district = String(pickField(r, ['district', 'district_name', 'location']) || 'Unmapped Grid').trim();
      const rawBasin = String(pickField(r, ['basin', 'basin_name', 'basin_code']) || '').trim();
      const qFlag = String(pickField(r, ['quality_flag', 'flag', 'status']) || (rain === null ? 'MISSING_OBS' : 'VALID')).trim();

      if (!dateStr) {
        rejectedRows++;
        if (errors.length < 5) errors.push(`Row ${i + 2}: Invalid or missing date value.`);
        continue;
      }
      if (lat === null || lon === null || lat < 6.0 || lat > 38.0 || lon < 68.0 || lon > 98.0) {
        rejectedRows++;
        if (errors.length < 5) errors.push(`Row ${i + 2}: Coordinates (${lat}, ${lon}) outside India bounds (6–38°N, 68–98°E).`);
        continue;
      }
      if (rain !== null && (rain < 0 || rain > 1000)) {
        rejectedRows++;
        if (errors.length < 5) errors.push(`Row ${i + 2}: Rainfall ${rain} mm outside valid range [0, 1000].`);
        continue;
      }
      if (rain === null) {
        missingValueRows++;
      }

      const key = `${dateStr}|${lat}|${lon}`;
      if (seen.has(key)) {
        duplicateRows++;
        continue;
      }
      seen.add(key);

      validRows.push({
        date: dateStr,
        latitude: Number(lat.toFixed(4)),
        longitude: Number(lon.toFixed(4)),
        rainfall_mm: rain,
        district,
        basin: normalizeBasinCode(rawBasin, lat, lon) || 'UNASSIGNED',
        quality_flag: qFlag,
      });
    }

    if (missingValueRows > 0) {
      warnings.push(`${missingValueRows} rows have missing rainfall values; these will be preserved as SQL NULL (never replaced with 0).`);
    }
    if (duplicateRows > 0) {
      warnings.push(`${duplicateRows} duplicate (date, latitude, longitude) rows will be deduplicated in Silver.`);
    }

    return { rainfallRows: validRows, riverRows: [], rejectedRows, duplicateRows, missingValueRows, errors, warnings };
  }

  // RIVER_GAUGE
  const seen = new Set<string>();
  const validRows: ParsedRiverRow[] = [];

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const stationId = String(pickField(r, ['station_id', 'station_code', 'site_id', 'id']) || '').trim();
    const stationName = String(pickField(r, ['station_name', 'site_name', 'station']) || '').trim();
    const riverName = String(pickField(r, ['river_name', 'river']) || '').trim();
    const rawBasin = String(pickField(r, ['basin_name', 'basin', 'basin_code']) || '').trim();
    const rawState = String(pickField(r, ['state', 'state_name']) || '').trim();
    const state = rawState || null;
    const lat = parseNullableNumber(pickField(r, ['latitude', 'lat']));
    const lon = parseNullableNumber(pickField(r, ['longitude', 'lon', 'lng']));
    const rawTs = String(pickField(r, ['timestamp', 'obs_timestamp', 'datetime', 'date', 'obs_date']) || '').trim();
    const obsDate = extractDateString(rawTs);
    const level = parseNullableNumber(pickField(r, ['water_level_m', 'water_level', 'stage_m', 'level_m', 'level']));
    const discharge = parseNullableNumber(pickField(r, ['discharge_cumecs', 'discharge', 'flow_cumecs', 'q_cumecs']));
    const warnLvl = parseNullableNumber(pickField(r, ['warning_level_m', 'warning_level']));
    const dangerLvl = parseNullableNumber(pickField(r, ['danger_level_m', 'danger_level']));
    const rawDatum = String(pickField(r, ['datum', 'reference_datum']) || '').trim();
    const datum = rawDatum || null;
    const qFlag = String(pickField(r, ['quality_flag', 'flag']) || (level === null ? 'MISSING_OBS' : datum === null ? 'DATUM_UNSPECIFIED' : 'USER_VERIFIED')).trim();

    if (!stationId || !stationName || !riverName) {
      rejectedRows++;
      if (errors.length < 5) errors.push(`Row ${i + 2}: Missing mandatory station_id, station_name, or river_name.`);
      continue;
    }
    if (!obsDate) {
      rejectedRows++;
      if (errors.length < 5) errors.push(`Row ${i + 2}: Invalid or missing timestamp/date.`);
      continue;
    }
    if (lat === null || lon === null || lat < 6.0 || lat > 38.0 || lon < 68.0 || lon > 98.0) {
      rejectedRows++;
      if (errors.length < 5) errors.push(`Row ${i + 2}: Station coordinates (${lat}, ${lon}) outside India bounds.`);
      continue;
    }
    if (level === null) {
      missingValueRows++;
    }

    const key = `${stationId}|${obsDate}`;
    if (seen.has(key)) {
      duplicateRows++;
      continue;
    }
    seen.add(key);

    validRows.push({
      station_id: stationId,
      station_name: stationName,
      river_name: riverName,
      basin_name: normalizeBasinCode(rawBasin, lat, lon),
      state,
      latitude: Number(lat.toFixed(4)),
      longitude: Number(lon.toFixed(4)),
      timestamp: rawTs.length >= 19 ? rawTs.slice(0, 19).replace('T', ' ') : `${obsDate} 08:00:00`,
      obs_date: obsDate,
      water_level_m: level,
      discharge_cumecs: discharge,
      warning_level_m: warnLvl,
      danger_level_m: dangerLvl,
      datum,
      quality_flag: qFlag,
    });
  }

  if (missingValueRows > 0) {
    warnings.push(`${missingValueRows} observations have missing water levels; preserved as SQL NULL.`);
  }
  if (duplicateRows > 0) {
    warnings.push(`${duplicateRows} duplicate (station_id, date) rows will be deduplicated.`);
  }

  return { rainfallRows: [], riverRows: validRows, rejectedRows, duplicateRows, missingValueRows, errors, warnings };
}

export async function previewUploadedFile(
  buffer: Buffer,
  originalName: string,
  datasetType: DatasetType
): Promise<IngestionValidationPreview> {
  const format = detectFileFormat(originalName);
  const { records, columns } = await readRawRecordsFromBuffer(buffer, originalName, format);
  const parsed = validateAndParseRows(records, datasetType);

  const sampleRows = datasetType === 'RAINFALL_GRID'
    ? parsed.rainfallRows.slice(0, 10) as unknown as Array<Record<string, unknown>>
    : parsed.riverRows.slice(0, 10) as unknown as Array<Record<string, unknown>>;

  const validCount = datasetType === 'RAINFALL_GRID' ? parsed.rainfallRows.length : parsed.riverRows.length;

  return {
    valid: validCount > 0,
    fileName: sanitizeFilename(originalName),
    fileFormat: format,
    fileSizeBytes: buffer.length,
    datasetType,
    detectedColumns: columns,
    totalRows: records.length,
    validRows: validCount,
    rejectedRows: parsed.rejectedRows,
    duplicateRows: parsed.duplicateRows,
    missingValueRows: parsed.missingValueRows,
    errors: parsed.errors,
    warnings: parsed.warnings,
    sampleRows,
  };
}

export async function executeFileIngestion(
  buffer: Buffer,
  originalName: string,
  datasetType: DatasetType
): Promise<{
  ingestionId: string;
  status: string;
  totalRows: number;
  acceptedRows: number;
  rejectedRows: number;
  duplicateRows: number;
  missingValueRows: number;
  bronzeFilePath: string;
}> {
  ensureLakehouseDirectories();
  const format = detectFileFormat(originalName);
  const safeName = sanitizeFilename(originalName);
  const ingestionId = `ING-${datasetType === 'RAINFALL_GRID' ? 'IMD' : 'CWC'}-${Date.now().toString(36).toUpperCase()}`;
  const startedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  // Preserve original source file in Bronze raw storage
  const rawStoredName = `${ingestionId}_${safeName}`;
  const rawStoredPath = resolveConfinedPath(PATHS.bronzeRaw, rawStoredName);
  fs.writeFileSync(rawStoredPath, buffer);

  const { records } = await readRawRecordsFromBuffer(buffer, originalName, format);
  const parsed = validateAndParseRows(records, datasetType);

  const conn = await getConnection();
  const dataOrigin = datasetType === 'RAINFALL_GRID' ? 'USER_UPLOADED_IMD' : 'USER_UPLOADED_CWC';
  const sourceSystem = datasetType === 'RAINFALL_GRID' ? 'IMD' : 'CWC / India-WRIS';

  // Fetch basin lookup map
  const basins = await query<{ basin_key: number; basin_code: string }>(`SELECT basin_key, basin_code FROM dim_basin`);
  const basinKeyMap = new Map(basins.map((b) => [b.basin_code, b.basin_key]));

  let acceptedRows = 0;

  if (datasetType === 'RAINFALL_GRID') {
    if (parsed.rainfallRows.length === 0) {
      throw new Error(`No valid rainfall rows to ingest. ${parsed.errors.join(' ')}`);
    }

    for (const row of parsed.rainfallRows) {
      const [yStr, mStr, dStr] = row.date.split('-');
      const year = Number(yStr);
      const month = Number(mStr);
      const day = Number(dStr);
      const dateKey = year * 10000 + month * 100 + day;
      const basinKey = basinKeyMap.get(row.basin) || 1;

      // 1. Bronze insert
      const bronzeId = `BRZ-${crypto.randomBytes(6).toString('hex')}`;
      await conn.run(
        `INSERT INTO bronze_imd_rainfall VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [bronzeId, ingestionId, rawStoredName, format, dataOrigin, startedAt, row.date, row.latitude, row.longitude, row.rainfall_mm, row.district, row.basin, row.quality_flag]
      );

      // 2. Silver idempotent upsert
      const recKey = `${row.date}|${row.latitude}|${row.longitude}`;
      await conn.run(
        `INSERT INTO silver_rainfall_grid_daily VALUES (?, ?, ?, ?, '0.25x0.25 deg', ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (record_key) DO UPDATE SET
           rainfall_mm = EXCLUDED.rainfall_mm,
           district_name = EXCLUDED.district_name,
           basin_code = EXCLUDED.basin_code,
           source_quality_flag = EXCLUDED.source_quality_flag,
           data_origin = EXCLUDED.data_origin,
           ingestion_id = EXCLUDED.ingestion_id,
           updated_at = EXCLUDED.updated_at`,
        [recKey, row.date, row.latitude, row.longitude, row.district, row.basin, row.rainfall_mm, row.quality_flag, dataOrigin, ingestionId, startedAt]
      );

      // 3. Ensure dim_date
      await conn.run(
        `INSERT INTO dim_date (date_key, full_date, day, month, year, season) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (date_key) DO NOTHING`,
        [dateKey, row.date, day, month, year, getIndianSeason(month)]
      );

      // 4. Ensure dim_grid
      const existingGrid = await query<{ grid_key: number }>(
        `SELECT grid_key FROM dim_grid WHERE latitude = ? AND longitude = ? AND grid_resolution = '0.25x0.25 deg'`,
        [row.latitude, row.longitude]
      );
      let gridKey = existingGrid[0]?.grid_key;
      if (!gridKey) {
        const maxG = await query<{ m: number }>(`SELECT COALESCE(MAX(grid_key), 0)::INTEGER AS m FROM dim_grid`);
        gridKey = (maxG[0]?.m || 0) + 1;
        await conn.run(
          `INSERT INTO dim_grid (grid_key, latitude, longitude, grid_resolution, district_name, basin_key) VALUES (?, ?, ?, '0.25x0.25 deg', ?, ?)`,
          [gridKey, row.latitude, row.longitude, row.district, basinKey]
        );
      }

      // 5. Idempotent fact_rainfall_grid_daily upsert
      await conn.run(
        `INSERT INTO fact_rainfall_grid_daily (date_key, grid_key, basin_key, rainfall_mm, data_origin, source_quality_flag)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (date_key, grid_key) DO UPDATE SET
           rainfall_mm = EXCLUDED.rainfall_mm,
           data_origin = EXCLUDED.data_origin,
           source_quality_flag = EXCLUDED.source_quality_flag`,
        [dateKey, gridKey, basinKey, row.rainfall_mm, dataOrigin, row.quality_flag]
      );
      acceptedRows++;
    }
  } else {
    if (parsed.riverRows.length === 0) {
      throw new Error(`No valid river gauge rows to ingest. ${parsed.errors.join(' ')}`);
    }

    for (const row of parsed.riverRows) {
      const [yStr, mStr, dStr] = row.obs_date.split('-');
      const year = Number(yStr);
      const month = Number(mStr);
      const day = Number(dStr);
      const dateKey = year * 10000 + month * 100 + day;
      const basinKey = row.basin_name ? (basinKeyMap.get(row.basin_name) || 1) : 1;

      // 1. Bronze insert
      const bronzeId = `BRZ-${crypto.randomBytes(6).toString('hex')}`;
      await conn.run(
        `INSERT INTO bronze_cwc_river VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          bronzeId, ingestionId, rawStoredName, format, dataOrigin, startedAt,
          row.station_id, row.station_name, row.river_name, row.basin_name, row.state,
          row.latitude, row.longitude, row.timestamp, row.water_level_m, row.discharge_cumecs,
          row.warning_level_m, row.danger_level_m, row.datum, row.quality_flag,
        ]
      );

      // 2. Silver idempotent upsert
      const recKey = `${row.station_id}|${row.obs_date}`;
      await conn.run(
        `INSERT INTO silver_river_observations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (record_key) DO UPDATE SET
           water_level_m = EXCLUDED.water_level_m,
           discharge_cumecs = EXCLUDED.discharge_cumecs,
           warning_level_m = COALESCE(EXCLUDED.warning_level_m, silver_river_observations.warning_level_m),
           danger_level_m = COALESCE(EXCLUDED.danger_level_m, silver_river_observations.danger_level_m),
           source_quality_flag = EXCLUDED.source_quality_flag,
           data_origin = EXCLUDED.data_origin,
           ingestion_id = EXCLUDED.ingestion_id,
           updated_at = EXCLUDED.updated_at`,
        [
          recKey, row.station_id, row.station_name, row.river_name, row.basin_name, row.state,
          row.latitude, row.longitude, row.obs_date, row.timestamp, row.water_level_m, row.discharge_cumecs,
          row.warning_level_m, row.danger_level_m, row.datum, row.quality_flag, dataOrigin, ingestionId, startedAt,
        ]
      );

      // 3. Ensure dim_date
      await conn.run(
        `INSERT INTO dim_date (date_key, full_date, day, month, year, season) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (date_key) DO NOTHING`,
        [dateKey, row.obs_date, day, month, year, getIndianSeason(month)]
      );

      // 4. Ensure dim_station
      const existingStation = await query<{ station_key: number }>(
        `SELECT station_key FROM dim_station WHERE station_id = ?`,
        [row.station_id]
      );
      let stationKey = existingStation[0]?.station_key;
      if (!stationKey) {
        const maxS = await query<{ m: number }>(`SELECT COALESCE(MAX(station_key), 500)::INTEGER AS m FROM dim_station`);
        stationKey = (maxS[0]?.m || 500) + 1;
        await conn.run(
          `INSERT INTO dim_station (station_key, station_id, station_name, river_name, latitude, longitude, basin_key, warning_level_m, danger_level_m, threshold_verified, reference_datum)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            stationKey, row.station_id, row.station_name, row.river_name,
            row.latitude, row.longitude, basinKey, row.warning_level_m, row.danger_level_m,
            Boolean(row.warning_level_m && row.danger_level_m), row.datum,
          ]
        );
      }

      // 5. Idempotent fact_river_daily upsert
      await conn.run(
        `INSERT INTO fact_river_daily (date_key, station_key, water_level, max_water_level, min_water_level, discharge, observation_count, data_origin, source_quality_flag)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (date_key, station_key) DO UPDATE SET
           water_level = EXCLUDED.water_level,
           max_water_level = EXCLUDED.max_water_level,
           min_water_level = EXCLUDED.min_water_level,
           discharge = EXCLUDED.discharge,
           observation_count = EXCLUDED.observation_count,
           data_origin = EXCLUDED.data_origin,
           source_quality_flag = EXCLUDED.source_quality_flag`,
        [
          dateKey, stationKey, row.water_level_m, row.water_level_m, row.water_level_m,
          row.discharge_cumecs, row.water_level_m === null ? 0 : 1, dataOrigin, row.quality_flag,
        ]
      );
      acceptedRows++;
    }
  }

  const completedAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const parquetOut = datasetType === 'RAINFALL_GRID'
    ? `${PATHS.bronzeParquet}/bronze_imd_rainfall.parquet`
    : `${PATHS.bronzeParquet}/bronze_cwc_river.parquet`;

  await exec(
    `INSERT INTO ingestion_runs VALUES (?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ingestionId, sourceSystem, datasetType, safeName, format, buffer.length, dataOrigin,
      records.length, acceptedRows, parsed.rejectedRows, parsed.duplicateRows, parsed.missingValueRows,
      parquetOut, parsed.errors.length > 0 ? parsed.errors.join(' | ') : null, startedAt, completedAt,
    ]
  );

  // Rebuild Gold analytical tables, Parquet files, and Data Quality reports
  await rebuildGoldAndParquet();
  await runDataQualityChecks();

  return {
    ingestionId,
    status: 'COMPLETED',
    totalRows: records.length,
    acceptedRows,
    rejectedRows: parsed.rejectedRows,
    duplicateRows: parsed.duplicateRows,
    missingValueRows: parsed.missingValueRows,
    bronzeFilePath: rawStoredPath,
  };
}

export async function getIngestionHistory(): Promise<Array<Record<string, unknown>>> {
  return query<Record<string, unknown>>(
    `SELECT * FROM ingestion_runs ORDER BY started_at DESC LIMIT 50`
  );
}

export function getSampleTemplateCsv(datasetType: DatasetType): { fileName: string; content: string } {
  if (datasetType === 'RAINFALL_GRID') {
    return {
      fileName: 'imd_rainfall_upload_template.csv',
      content: [
        'date,latitude,longitude,rainfall_mm,district,basin,quality_flag',
        '2025-12-01,11.00,78.75,42.5,Tiruchirappalli,CAUVERY,IMD_OBSERVED',
        '2025-12-01,10.75,79.25,68.0,Thanjavur,CAUVERY,IMD_HEAVY_RAIN',
        '2025-12-01,13.00,80.25,,Chennai,PALAR,MISSING_OBS',
        '2025-12-02,11.00,78.75,18.2,Tiruchirappalli,CAUVERY,IMD_OBSERVED',
      ].join('\n'),
    };
  }
  return {
    fileName: 'cwc_river_gauge_upload_template.csv',
    content: [
      'station_id,station_name,river_name,basin_name,state,latitude,longitude,timestamp,water_level_m,discharge_cumecs,warning_level_m,danger_level_m,datum,quality_flag',
      'CWC-TN-CAU-04,Musiri Gauge,Cauvery,CAUVERY,Tamil Nadu,10.95,78.44,2025-12-01 08:00:00,84.95,412.5,85.8,87.2,MSL (m),CWC_VERIFIED',
      'CWC-TN-CAU-05,Grand Anicut (Kallanai),Cauvery,CAUVERY,Tamil Nadu,10.83,78.82,2025-12-01 08:00:00,62.80,455.0,63.1,64.5,MSL (m),CWC_VERIFIED',
      'CWC-TN-PAL-01,Chengalpattu Palar,Palar,PALAR,Tamil Nadu,12.69,79.97,2025-12-01 08:00:00,34.10,,35.8,37.5,MSL (m),LEVEL_ONLY_NO_DISCHARGE',
    ].join('\n'),
  };
}
