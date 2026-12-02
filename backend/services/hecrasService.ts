import crypto from 'crypto';
import fs from 'fs';
import { exec, query } from '../db/duckdbClient.ts';
import { ensureLakehouseDirectories, PATHS, resolveConfinedPath, sanitizeFilename } from '../db/lakehousePaths.ts';

export interface HecRasExportRequest {
  basinCode: string;
  stationId: string;
  startDate: string;
  endDate: string;
  includeWaterLevel: boolean;
  includeDischarge: boolean;
  includeRainfall: boolean;
  referenceDatum: string;
  exportFormat: 'HECRAS_DSS_CSV' | 'HECRAS_UNSTEADY_TEXT' | 'HECRAS_METADATA_JSON';
}

export async function validateAndGenerateHecRasExport(req: HecRasExportRequest) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(req.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(req.endDate)) {
    throw new Error('Start date and end date must be valid YYYY-MM-DD dates.');
  }
  if (req.startDate > req.endDate) {
    throw new Error('Start date must be on or before end date.');
  }
  if (!req.includeWaterLevel && !req.includeDischarge && !req.includeRainfall) {
    throw new Error('Select at least one hydrological time series to export.');
  }

  const stationRows = await query<{
    station_id: string;
    station_name: string;
    river_name: string;
    basin_code: string;
    basin_name: string;
    reference_datum: string;
    latitude: number;
    longitude: number;
  }>(
    `SELECT s.station_id, s.station_name, s.river_name, b.basin_code, b.basin_name, s.reference_datum, s.latitude, s.longitude
     FROM dim_station s
     JOIN dim_basin b ON s.basin_key = b.basin_key
     WHERE s.station_id = ?`,
    [req.stationId]
  );

  if (stationRows.length === 0) {
    throw new Error(`Gauge station "${req.stationId}" not found in dim_station.`);
  }
  const station = stationRows[0];

  const riverRows = await query<{
    full_date: string;
    water_level: number | null;
    discharge: number | null;
    data_origin: string;
  }>(
    `SELECT CAST(full_date AS VARCHAR) AS full_date, water_level, discharge, data_origin
     FROM gold_daily_river_station
     WHERE station_id = ? AND full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
     ORDER BY full_date ASC`,
    [station.station_id, req.startDate, req.endDate]
  );

  const rainRows = await query<{
    full_date: string;
    avg_rainfall_mm: number | null;
    max_rainfall_mm: number | null;
  }>(
    `SELECT CAST(full_date AS VARCHAR) AS full_date, avg_rainfall_mm, max_rainfall_mm
     FROM gold_daily_rainfall_basin
     WHERE basin_code = ? AND full_date BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)
     ORDER BY full_date ASC`,
    [station.basin_code, req.startDate, req.endDate]
  );

  const rainByDate = new Map(rainRows.map((r) => [r.full_date, r]));

  const warnings: string[] = [];
  const validDischargeCount = riverRows.filter((r) => r.discharge !== null).length;
  const missingLevelCount = riverRows.filter((r) => r.water_level === null).length;

  // Critical hydraulic engineering validations
  if (req.includeDischarge && validDischargeCount === 0) {
    throw new Error(
      `No verified discharge (m³/s) measurements exist for station ${station.station_name} in ${req.startDate} to ${req.endDate}. IndiaFloodLake will never treat water-level stage (m) as discharge.`
    );
  }
  if (req.includeDischarge && validDischargeCount < riverRows.length) {
    warnings.push(
      `Discharge is unavailable on ${riverRows.length - validDischargeCount} of ${riverRows.length} days; missing discharge cells are exported as blank/NA (never substituted with stage values or zero).`
    );
  }
  if (req.includeWaterLevel) {
    warnings.push(
      `Stage Hydrograph boundary (water_level_m) is referenced to ${req.referenceDatum}. Verify datum alignment against your HEC-RAS terrain DEM vertical datum before running unsteady simulations.`
    );
    if (missingLevelCount > 0) {
      warnings.push(`${missingLevelCount} missing stage observations preserved as gaps; inspect and interpolate explicitly inside HEC-RAS DSSVue if required.`);
    }
  }
  if (req.includeRainfall) {
    warnings.push(
      `Rainfall time series (mm/day) is a meteorological hyetograph for HEC-RAS 2D Rain-on-Grid or HEC-HMS hydrologic routing — it is NOT a direct 1D channel inflow boundary condition.`
    );
  }
  if (req.referenceDatum !== station.reference_datum) {
    warnings.push(
      `Selected export datum (${req.referenceDatum}) differs from station metadata datum (${station.reference_datum}). Apply vertical offset conversion prior to hydraulic modeling.`
    );
  }
  if (riverRows.some((r) => r.data_origin === 'SAMPLE_SEED')) {
    warnings.push(
      `Dataset includes clearly-labelled SAMPLE_SEED records. Replace with verified IMD/CWC files before operational flood forecasting.`
    );
  }

  ensureLakehouseDirectories();
  const exportId = `HECRAS-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
  const ext = req.exportFormat === 'HECRAS_METADATA_JSON' ? 'json' : req.exportFormat === 'HECRAS_UNSTEADY_TEXT' ? 'u01.txt' : 'csv';
  const fileName = sanitizeFilename(`${exportId}_${station.basin_code}_${station.station_id}.${ext}`);
  const filePath = resolveConfinedPath(PATHS.exportsDir, fileName);

  const includedSeries: string[] = [];
  if (req.includeWaterLevel) includedSeries.push('STAGE_HYDROGRAPH_M');
  if (req.includeDischarge) includedSeries.push('FLOW_HYDROGRAPH_M3S');
  if (req.includeRainfall) includedSeries.push('PRECIPITATION_HYETOGRAPH_MM');

  let content = '';

  if (req.exportFormat === 'HECRAS_DSS_CSV') {
    const headerCols = ['Date_ISO', 'HEC_DSS_Date', 'Time_IST'];
    if (req.includeWaterLevel) headerCols.push('Stage_WaterLevel_m');
    if (req.includeDischarge) headerCols.push('Flow_Discharge_m3_per_s');
    if (req.includeRainfall) headerCols.push('BasinMean_Precipitation_mm_per_day');
    headerCols.push('Vertical_Datum', 'Data_Origin');

    const lines = [
      `# IndiaFloodLake HEC-RAS DSS-Compatible Time Series Export`,
      `# Export ID: ${exportId}`,
      `# Basin: ${station.basin_name} (${station.basin_code}) | Station: ${station.station_name} (${station.station_id}) | River: ${station.river_name}`,
      `# Reference Datum: ${req.referenceDatum} | Units: SI (meters, m3/s, mm/day) | Interval: 1DAY`,
      ...warnings.map((w) => `# WARNING: ${w}`),
      headerCols.join(','),
    ];

    for (const r of riverRows) {
      const dObj = new Date(`${r.full_date}T00:00:00Z`);
      const dssDate = dObj.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/ /g, '').toUpperCase();
      const rain = rainByDate.get(r.full_date);
      const cols: string[] = [r.full_date, dssDate, '0800'];
      if (req.includeWaterLevel) cols.push(r.water_level !== null ? String(r.water_level) : '');
      if (req.includeDischarge) cols.push(r.discharge !== null ? String(r.discharge) : '');
      if (req.includeRainfall) cols.push(rain && rain.avg_rainfall_mm !== null ? String(rain.avg_rainfall_mm) : '');
      cols.push(`"${req.referenceDatum}"`, r.data_origin);
      lines.push(cols.join(','));
    }
    content = lines.join('\n');
  } else if (req.exportFormat === 'HECRAS_UNSTEADY_TEXT') {
    const lines = [
      `Flow Title=IndiaFloodLake_${station.basin_code}_${station.station_id}`,
      `Program Version=6.41`,
      `Use Restart= 0`,
      `Boundary Location=${station.river_name},${station.station_name},RS_01`,
      `Interval=1DAY`,
      `Vertical Datum=${req.referenceDatum}`,
    ];
    if (req.includeDischarge) {
      lines.push(`Flow Hydrograph= ${riverRows.length}`);
      const vals = riverRows.map((r) => (r.discharge !== null ? r.discharge.toFixed(2).padStart(8) : '    NULL'));
      for (let i = 0; i < vals.length; i += 10) {
        lines.push(vals.slice(i, i + 10).join(''));
      }
      lines.push(`Flow Hydrograph Inital= ${riverRows.find((r) => r.discharge !== null)?.discharge ?? ''}`);
      lines.push(`DSS Path=//${station.basin_code}/${station.station_id}/FLOW//1DAY/INDIAFLOODLAKE/`);
    }
    if (req.includeWaterLevel) {
      lines.push(`Stage Hydrograph= ${riverRows.length}`);
      const vals = riverRows.map((r) => (r.water_level !== null ? r.water_level.toFixed(2).padStart(8) : '    NULL'));
      for (let i = 0; i < vals.length; i += 10) {
        lines.push(vals.slice(i, i + 10).join(''));
      }
      lines.push(`DSS Path=//${station.basin_code}/${station.station_id}/STAGE//1DAY/INDIAFLOODLAKE/`);
    }
    if (req.includeRainfall) {
      lines.push(`Precipitation Hydrograph (2D Rain-on-Grid / HMS Only)= ${riverRows.length}`);
      const vals = riverRows.map((r) => {
        const rain = rainByDate.get(r.full_date);
        return rain && rain.avg_rainfall_mm !== null ? rain.avg_rainfall_mm.toFixed(2).padStart(8) : '    NULL';
      });
      for (let i = 0; i < vals.length; i += 10) {
        lines.push(vals.slice(i, i + 10).join(''));
      }
    }
    content = lines.join('\n');
  } else {
    content = JSON.stringify(
      {
        exportId,
        generatedAt: new Date().toISOString(),
        station,
        configuration: {
          startDate: req.startDate,
          endDate: req.endDate,
          referenceDatum: req.referenceDatum,
          units: { waterLevel: 'm', discharge: 'm3/s', rainfall: 'mm/day' },
          includedSeries,
        },
        hydraulicValidationWarnings: warnings,
        records: riverRows.map((r) => {
          const rain = rainByDate.get(r.full_date);
          return {
            date: r.full_date,
            water_level_m: req.includeWaterLevel ? r.water_level : undefined,
            discharge_m3s: req.includeDischarge ? r.discharge : undefined,
            basin_avg_rainfall_mm: req.includeRainfall ? (rain?.avg_rainfall_mm ?? null) : undefined,
            data_origin: r.data_origin,
          };
        }),
      },
      null,
      2
    );
  }

  fs.writeFileSync(filePath, content, 'utf8');
  const fileSizeBytes = fs.statSync(filePath).size;
  const createdAt = new Date().toISOString().replace('T', ' ').slice(0, 19);

  await exec(
    `INSERT INTO hecras_exports VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      exportId, createdAt, station.basin_code, station.station_id,
      req.startDate, req.endDate, req.exportFormat, req.referenceDatum,
      includedSeries.join(','), fileName, fileSizeBytes, warnings.join(' | '),
    ]
  );

  return {
    exportId,
    fileName,
    fileSizeBytes,
    recordCount: riverRows.length,
    warnings,
    previewText: content.split('\n').slice(0, 28).join('\n'),
  };
}

export async function listHecRasExports() {
  return query<Record<string, unknown>>(`SELECT * FROM hecras_exports ORDER BY created_at DESC LIMIT 25`);
}

export function getExportFilePath(fileName: string): string {
  const safe = sanitizeFilename(fileName);
  const full = resolveConfinedPath(PATHS.exportsDir, safe);
  if (!fs.existsSync(full)) {
    throw new Error('Export file not found.');
  }
  return full;
}
