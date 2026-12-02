import fs from 'fs';
import path from 'path';
import { query } from '../db/duckdbClient.ts';
import { PATHS } from '../db/lakehousePaths.ts';

interface TableCatalogItem {
  tableName: string;
  layer: 'Bronze' | 'Silver' | 'Gold' | 'Star Schema';
  description: string;
  parquetFile?: string;
}

const LAKEHOUSE_CATALOG: TableCatalogItem[] = [
  { tableName: 'bronze_imd_rainfall', layer: 'Bronze', description: 'Raw IMD gridded daily rainfall records with ingestion metadata', parquetFile: path.join(PATHS.bronzeParquet, 'bronze_imd_rainfall.parquet') },
  { tableName: 'bronze_cwc_river', layer: 'Bronze', description: 'Raw CWC / India-WRIS river gauge observations with source metadata', parquetFile: path.join(PATHS.bronzeParquet, 'bronze_cwc_river.parquet') },
  { tableName: 'silver_rainfall_grid_daily', layer: 'Silver', description: 'Cleaned, deduplicated daily gridded rainfall preserving SQL NULL missing values', parquetFile: path.join(PATHS.silverParquet, 'silver_rainfall_grid_daily.parquet') },
  { tableName: 'silver_river_observations', layer: 'Silver', description: 'Validated river gauge stage and discharge records with standardized units', parquetFile: path.join(PATHS.silverParquet, 'silver_river_observations.parquet') },
  { tableName: 'gold_daily_rainfall_grid', layer: 'Gold', description: 'Daily rainfall by 0.25° grid cell joined with date, district, and basin', parquetFile: path.join(PATHS.goldParquet, 'gold_daily_rainfall_grid.parquet') },
  { tableName: 'gold_daily_rainfall_basin', layer: 'Gold', description: 'Basin-level daily mean, max, and missing-cell rainfall aggregations', parquetFile: path.join(PATHS.goldParquet, 'gold_daily_rainfall_basin.parquet') },
  { tableName: 'gold_daily_river_station', layer: 'Gold', description: 'Daily river water levels, discharge, and threshold alert classifications', parquetFile: path.join(PATHS.goldParquet, 'gold_daily_river_station.parquet') },
  { tableName: 'gold_monthly_rainfall_summary', layer: 'Gold', description: 'Monthly and seasonal rainfall accumulations across basins', parquetFile: path.join(PATHS.goldParquet, 'gold_monthly_rainfall_summary.parquet') },
  { tableName: 'gold_historical_river_summary', layer: 'Gold', description: 'Station-wise historical stage extrema and warning/danger exceedance counts', parquetFile: path.join(PATHS.goldParquet, 'gold_historical_river_summary.parquet') },
  { tableName: 'gold_rainfall_river_comparison', layer: 'Gold', description: 'Combined basin rainfall, 3-day rolling totals, and river water-level series', parquetFile: path.join(PATHS.goldParquet, 'gold_rainfall_river_comparison.parquet') },
  { tableName: 'dim_date', layer: 'Star Schema', description: 'Calendar dimension with Indian monsoon seasons' },
  { tableName: 'dim_basin', layer: 'Star Schema', description: 'River basin dimension (Cauvery, Vaigai, Palar, Krishna, Godavari)' },
  { tableName: 'dim_station', layer: 'Star Schema', description: 'River gauge station metadata, coordinates, and reference datums' },
  { tableName: 'dim_grid', layer: 'Star Schema', description: 'IMD 0.25° x 0.25° rainfall grid coordinates and district mapping' },
  { tableName: 'fact_rainfall_grid_daily', layer: 'Star Schema', description: 'Fact table at (date_key, grid_key) grain for daily rainfall' },
  { tableName: 'fact_river_daily', layer: 'Star Schema', description: 'Fact table at (date_key, station_key) grain for daily river levels & discharge' },
];

export async function getLakehouseInventory() {
  const datasets = [];
  const lastIngestionRows = await query<{ dataset_type: string; last_ts: string }>(`
    SELECT dataset_type, CAST(MAX(completed_at) AS VARCHAR) AS last_ts
    FROM ingestion_runs
    WHERE status = 'COMPLETED'
    GROUP BY dataset_type
  `);
  const lastMap = new Map(lastIngestionRows.map((r) => [r.dataset_type, r.last_ts]));

  for (const item of LAKEHOUSE_CATALOG) {
    const cntRows = await query<{ cnt: number }>(`SELECT COUNT(*)::INTEGER AS cnt FROM ${item.tableName}`);
    const schemaRows = await query<{ column_name: string; column_type: string; null: string }>(`DESCRIBE ${item.tableName}`);
    let fileSizeBytes = 0;
    let lastModified: string | null = null;
    if (item.parquetFile && fs.existsSync(item.parquetFile)) {
      const stat = fs.statSync(item.parquetFile);
      fileSizeBytes = stat.size;
      lastModified = stat.mtime.toISOString();
    }

    datasets.push({
      tableName: item.tableName,
      layer: item.layer,
      description: item.description,
      recordCount: cntRows[0]?.cnt || 0,
      fileSizeBytes,
      parquetPath: item.parquetFile ? path.relative(process.cwd(), item.parquetFile) : null,
      lastModified: lastModified || lastMap.get('RAINFALL_GRID') || lastMap.get('RIVER_GAUGE') || null,
      columns: schemaRows.map((c) => ({
        name: c.column_name,
        type: c.column_type,
        nullable: c.null === 'YES',
      })),
    });
  }

  // Also list preserved Bronze raw files
  const rawFiles: Array<{ fileName: string; sizeBytes: number; modifiedAt: string }> = [];
  if (fs.existsSync(PATHS.bronzeRaw)) {
    for (const f of fs.readdirSync(PATHS.bronzeRaw)) {
      const full = path.join(PATHS.bronzeRaw, f);
      const st = fs.statSync(full);
      if (st.isFile()) {
        rawFiles.push({ fileName: f, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() });
      }
    }
  }

  const warehouseSizeBytes = fs.existsSync(PATHS.warehouseDb) ? fs.statSync(PATHS.warehouseDb).size : 0;

  const transformationHistory = await query<Record<string, unknown>>(
    `SELECT run_id, dag_id, trigger_type, status, CAST(started_at AS VARCHAR) AS started_at, CAST(completed_at AS VARCHAR) AS completed_at, duration_ms, summary
     FROM pipeline_runs
     ORDER BY started_at DESC
     LIMIT 10`
  );

  return {
    datasets,
    rawFiles,
    warehouseSizeBytes,
    transformationHistory,
  };
}

const FORBIDDEN_SQL_PATTERNS: RegExp[] = [
  /;/,
  /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|TRUNCATE|MERGE|UPSERT)\b/i,
  /\b(COPY|ATTACH|DETACH|INSTALL|LOAD|PRAGMA|SET|RESET|EXPORT|IMPORT|CALL|CHECKPOINT|VACUUM|FORCE)\b/i,
  /\b(read_csv|read_csv_auto|read_parquet|read_json|read_json_auto|read_text|read_blob|glob|getenv|current_setting|duckdb_secrets|duckdb_settings|httpfs)\b/i,
  /\b(admin_config|admin_sessions)\b/i,
];

export async function executeReadOnlySql(rawSql: string): Promise<{
  columns: string[];
  rows: Array<Record<string, unknown>>;
  rowCount: number;
  executionMs: number;
  appliedLimit: number;
}> {
  const cleaned = rawSql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim()
    .replace(/;+\s*$/, '');

  if (!cleaned) {
    throw new Error('SQL query cannot be empty.');
  }
  if (cleaned.length > 4000) {
    throw new Error('SQL query exceeds the 4,000-character safety limit.');
  }

  if (!/^(SELECT|WITH|DESCRIBE|SHOW|EXPLAIN)\b/i.test(cleaned)) {
    throw new Error('Only read-only SELECT, WITH, DESCRIBE, SHOW, or EXPLAIN queries are permitted.');
  }

  for (const pattern of FORBIDDEN_SQL_PATTERNS) {
    if (pattern.test(cleaned)) {
      throw new Error('Query blocked by read-only SQL firewall: DDL, DML, multiple statements, system tables, and file-reader functions are prohibited.');
    }
  }

  const MAX_ROWS = 500;
  const wrappedSql = /^(SELECT|WITH)\b/i.test(cleaned)
    ? `SELECT * FROM (${cleaned}) AS _ro_subquery LIMIT ${MAX_ROWS}`
    : cleaned;

  const start = Date.now();
  const rows = await query<Record<string, unknown>>(wrappedSql);
  const executionMs = Date.now() - start;
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  return {
    columns,
    rows,
    rowCount: rows.length,
    executionMs,
    appliedLimit: MAX_ROWS,
  };
}
