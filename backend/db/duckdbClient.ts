import { DuckDBConnection, DuckDBInstance, DuckDBValue } from '@duckdb/node-api';
import { ensureLakehouseDirectories, PATHS, sqlEscapePath } from './lakehousePaths.ts';

let instancePromise: Promise<DuckDBInstance> | null = null;
let connectionPromise: Promise<DuckDBConnection> | null = null;
let schemaInitialized = false;

export async function getConnection(): Promise<DuckDBConnection> {
  if (!instancePromise) {
    ensureLakehouseDirectories();
    instancePromise = DuckDBInstance.create(PATHS.warehouseDb);
  }
  if (!connectionPromise) {
    const inst = await instancePromise;
    connectionPromise = inst.connect();
  }
  return connectionPromise;
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params?: DuckDBValue[]
): Promise<T[]> {
  const conn = await getConnection();
  const reader = params && params.length > 0
    ? await conn.runAndReadAll(sql, params)
    : await conn.runAndReadAll(sql);
  const rows = reader.getRowObjectsJson();
  return rows as unknown as T[];
}

export async function exec(sql: string, params?: DuckDBValue[]): Promise<void> {
  const conn = await getConnection();
  if (params && params.length > 0) {
    await conn.run(sql, params);
  } else {
    await conn.run(sql);
  }
}

export async function initializeSchema(): Promise<void> {
  if (schemaInitialized) return;
  const conn = await getConnection();

  const ddlStatements = [
    // ==========================================
    // BRONZE LAYER TABLES
    // ==========================================
    `CREATE TABLE IF NOT EXISTS bronze_imd_rainfall (
      bronze_id VARCHAR PRIMARY KEY,
      ingestion_id VARCHAR NOT NULL,
      source_file VARCHAR NOT NULL,
      source_format VARCHAR NOT NULL,
      data_origin VARCHAR NOT NULL,
      ingested_at TIMESTAMP NOT NULL,
      raw_date VARCHAR,
      raw_latitude DOUBLE,
      raw_longitude DOUBLE,
      raw_rainfall_mm DOUBLE,
      raw_district VARCHAR,
      raw_basin VARCHAR,
      raw_quality_flag VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS bronze_cwc_river (
      bronze_id VARCHAR PRIMARY KEY,
      ingestion_id VARCHAR NOT NULL,
      source_file VARCHAR NOT NULL,
      source_format VARCHAR NOT NULL,
      data_origin VARCHAR NOT NULL,
      ingested_at TIMESTAMP NOT NULL,
      raw_station_id VARCHAR,
      raw_station_name VARCHAR,
      raw_river_name VARCHAR,
      raw_basin_name VARCHAR,
      raw_state VARCHAR,
      raw_latitude DOUBLE,
      raw_longitude DOUBLE,
      raw_obs_timestamp VARCHAR,
      raw_water_level_m DOUBLE,
      raw_discharge_cumecs DOUBLE,
      raw_warning_level_m DOUBLE,
      raw_danger_level_m DOUBLE,
      raw_datum VARCHAR,
      raw_quality_flag VARCHAR
    )`,

    // ==========================================
    // SILVER LAYER TABLES (Cleaned, Deduplicated, Validated)
    // ==========================================
    `CREATE TABLE IF NOT EXISTS silver_rainfall_grid_daily (
      record_key VARCHAR PRIMARY KEY,
      obs_date DATE NOT NULL,
      latitude DOUBLE NOT NULL,
      longitude DOUBLE NOT NULL,
      grid_resolution VARCHAR NOT NULL,
      district_name VARCHAR,
      basin_code VARCHAR,
      rainfall_mm DOUBLE,
      source_quality_flag VARCHAR,
      data_origin VARCHAR NOT NULL,
      ingestion_id VARCHAR NOT NULL,
      updated_at TIMESTAMP NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS silver_river_observations (
      record_key VARCHAR PRIMARY KEY,
      station_id VARCHAR NOT NULL,
      station_name VARCHAR NOT NULL,
      river_name VARCHAR NOT NULL,
      basin_code VARCHAR,
      state_name VARCHAR,
      latitude DOUBLE NOT NULL,
      longitude DOUBLE NOT NULL,
      obs_date DATE NOT NULL,
      obs_timestamp TIMESTAMP NOT NULL,
      water_level_m DOUBLE,
      discharge_cumecs DOUBLE,
      warning_level_m DOUBLE,
      danger_level_m DOUBLE,
      reference_datum VARCHAR,
      source_quality_flag VARCHAR,
      data_origin VARCHAR NOT NULL,
      ingestion_id VARCHAR NOT NULL,
      updated_at TIMESTAMP NOT NULL
    )`,

    // ==========================================
    // STAR SCHEMA DIMENSIONS
    // ==========================================
    `CREATE TABLE IF NOT EXISTS dim_date (
      date_key INTEGER PRIMARY KEY,
      full_date DATE UNIQUE NOT NULL,
      day INTEGER NOT NULL,
      month INTEGER NOT NULL,
      year INTEGER NOT NULL,
      season VARCHAR NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS dim_basin (
      basin_key INTEGER PRIMARY KEY,
      basin_code VARCHAR UNIQUE NOT NULL,
      basin_name VARCHAR NOT NULL,
      state VARCHAR NOT NULL,
      area_sq_km DOUBLE,
      primary_river VARCHAR,
      center_lat DOUBLE,
      center_lon DOUBLE
    )`,
    `CREATE TABLE IF NOT EXISTS dim_station (
      station_key INTEGER PRIMARY KEY,
      station_id VARCHAR UNIQUE NOT NULL,
      station_name VARCHAR NOT NULL,
      river_name VARCHAR NOT NULL,
      latitude DOUBLE NOT NULL,
      longitude DOUBLE NOT NULL,
      basin_key INTEGER NOT NULL,
      warning_level_m DOUBLE,
      danger_level_m DOUBLE,
      threshold_verified BOOLEAN DEFAULT FALSE,
      reference_datum VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS dim_grid (
      grid_key INTEGER PRIMARY KEY,
      latitude DOUBLE NOT NULL,
      longitude DOUBLE NOT NULL,
      grid_resolution VARCHAR NOT NULL,
      district_name VARCHAR,
      basin_key INTEGER NOT NULL,
      UNIQUE(latitude, longitude, grid_resolution)
    )`,

    // ==========================================
    // STAR SCHEMA FACT TABLES
    // ==========================================
    `CREATE TABLE IF NOT EXISTS fact_rainfall_grid_daily (
      date_key INTEGER NOT NULL,
      grid_key INTEGER NOT NULL,
      basin_key INTEGER NOT NULL,
      rainfall_mm DOUBLE,
      data_origin VARCHAR NOT NULL,
      source_quality_flag VARCHAR,
      PRIMARY KEY (date_key, grid_key)
    )`,
    `CREATE TABLE IF NOT EXISTS fact_river_daily (
      date_key INTEGER NOT NULL,
      station_key INTEGER NOT NULL,
      water_level DOUBLE,
      max_water_level DOUBLE,
      min_water_level DOUBLE,
      discharge DOUBLE,
      observation_count INTEGER NOT NULL,
      data_origin VARCHAR NOT NULL,
      source_quality_flag VARCHAR,
      PRIMARY KEY (date_key, station_key)
    )`,

    // ==========================================
    // GOLD ANALYTICAL TABLES
    // ==========================================
    `CREATE TABLE IF NOT EXISTS gold_daily_rainfall_grid (
      full_date DATE,
      year INTEGER,
      month INTEGER,
      season VARCHAR,
      grid_key INTEGER,
      latitude DOUBLE,
      longitude DOUBLE,
      district_name VARCHAR,
      basin_code VARCHAR,
      basin_name VARCHAR,
      rainfall_mm DOUBLE,
      data_origin VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS gold_daily_rainfall_basin (
      full_date DATE,
      basin_code VARCHAR,
      basin_name VARCHAR,
      state VARCHAR,
      grid_cells_reporting INTEGER,
      avg_rainfall_mm DOUBLE,
      max_rainfall_mm DOUBLE,
      total_grid_rainfall_mm DOUBLE,
      missing_cells INTEGER,
      data_origin VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS gold_daily_river_station (
      full_date DATE,
      station_id VARCHAR,
      station_name VARCHAR,
      river_name VARCHAR,
      basin_code VARCHAR,
      basin_name VARCHAR,
      water_level DOUBLE,
      max_water_level DOUBLE,
      min_water_level DOUBLE,
      discharge DOUBLE,
      observation_count INTEGER,
      warning_level_m DOUBLE,
      danger_level_m DOUBLE,
      threshold_verified BOOLEAN,
      alert_status VARCHAR,
      data_origin VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS gold_monthly_rainfall_summary (
      year INTEGER,
      month INTEGER,
      season VARCHAR,
      basin_code VARCHAR,
      basin_name VARCHAR,
      avg_daily_rainfall_mm DOUBLE,
      cumulative_basin_mean_mm DOUBLE,
      peak_grid_rainfall_mm DOUBLE,
      rainy_days INTEGER,
      missing_observations INTEGER
    )`,
    `CREATE TABLE IF NOT EXISTS gold_historical_river_summary (
      station_id VARCHAR,
      station_name VARCHAR,
      river_name VARCHAR,
      basin_code VARCHAR,
      basin_name VARCHAR,
      obs_days INTEGER,
      mean_water_level DOUBLE,
      max_water_level DOUBLE,
      min_water_level DOUBLE,
      mean_discharge DOUBLE,
      max_discharge DOUBLE,
      days_above_warning INTEGER,
      days_above_danger INTEGER
    )`,
    `CREATE TABLE IF NOT EXISTS gold_rainfall_river_comparison (
      full_date DATE,
      basin_code VARCHAR,
      basin_name VARCHAR,
      basin_avg_rainfall_mm DOUBLE,
      basin_max_rainfall_mm DOUBLE,
      rolling_3d_rainfall_mm DOUBLE,
      avg_station_water_level DOUBLE,
      peak_station_water_level DOUBLE,
      total_station_discharge DOUBLE
    )`,

    // ==========================================
    // OPERATIONAL METADATA TABLES
    // ==========================================
    `CREATE TABLE IF NOT EXISTS ingestion_runs (
      ingestion_id VARCHAR PRIMARY KEY,
      source_system VARCHAR NOT NULL,
      dataset_type VARCHAR NOT NULL,
      file_name VARCHAR NOT NULL,
      file_format VARCHAR NOT NULL,
      file_size_bytes BIGINT NOT NULL,
      data_origin VARCHAR NOT NULL,
      status VARCHAR NOT NULL,
      total_rows INTEGER NOT NULL,
      accepted_rows INTEGER NOT NULL,
      rejected_rows INTEGER NOT NULL,
      duplicate_rows INTEGER NOT NULL,
      missing_value_rows INTEGER NOT NULL,
      bronze_parquet_path VARCHAR,
      error_summary VARCHAR,
      started_at TIMESTAMP NOT NULL,
      completed_at TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS data_quality_reports (
      check_id VARCHAR PRIMARY KEY,
      run_timestamp TIMESTAMP NOT NULL,
      layer VARCHAR NOT NULL,
      dataset_name VARCHAR NOT NULL,
      check_category VARCHAR NOT NULL,
      check_name VARCHAR NOT NULL,
      severity VARCHAR NOT NULL,
      status VARCHAR NOT NULL,
      records_checked INTEGER NOT NULL,
      issues_found INTEGER NOT NULL,
      details VARCHAR NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS pipeline_runs (
      run_id VARCHAR PRIMARY KEY,
      dag_id VARCHAR NOT NULL,
      trigger_type VARCHAR NOT NULL,
      status VARCHAR NOT NULL,
      started_at TIMESTAMP NOT NULL,
      completed_at TIMESTAMP,
      duration_ms INTEGER,
      summary VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS pipeline_task_logs (
      log_id VARCHAR PRIMARY KEY,
      run_id VARCHAR NOT NULL,
      task_id VARCHAR NOT NULL,
      task_order INTEGER NOT NULL,
      status VARCHAR NOT NULL,
      attempt INTEGER NOT NULL,
      started_at TIMESTAMP NOT NULL,
      completed_at TIMESTAMP,
      duration_ms INTEGER,
      rows_processed INTEGER DEFAULT 0,
      message VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS hecras_exports (
      export_id VARCHAR PRIMARY KEY,
      created_at TIMESTAMP NOT NULL,
      basin_code VARCHAR NOT NULL,
      station_id VARCHAR,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      export_format VARCHAR NOT NULL,
      reference_datum VARCHAR NOT NULL,
      included_series VARCHAR NOT NULL,
      file_name VARCHAR NOT NULL,
      file_size_bytes BIGINT NOT NULL,
      validation_warnings VARCHAR
    )`,
    `CREATE TABLE IF NOT EXISTS admin_config (
      config_key VARCHAR PRIMARY KEY,
      config_value VARCHAR NOT NULL,
      updated_at TIMESTAMP NOT NULL
    )`
  ];

  for (const stmt of ddlStatements) {
    await conn.run(stmt);
  }

  schemaInitialized = true;
}

/**
 * Rebuilds all Gold analytical tables from the Star Schema fact & dimension tables,
 * and exports Bronze, Silver, and Gold Parquet files to disk in /lakehouse/*.
 */
export async function rebuildGoldAndParquet(): Promise<{ goldTablesBuilt: number; parquetFilesWritten: number }> {
  const conn = await getConnection();

  // 1. gold_daily_rainfall_grid
  await conn.run(`DELETE FROM gold_daily_rainfall_grid`);
  await conn.run(`
    INSERT INTO gold_daily_rainfall_grid
    SELECT
      d.full_date,
      d.year,
      d.month,
      d.season,
      g.grid_key,
      g.latitude,
      g.longitude,
      g.district_name,
      b.basin_code,
      b.basin_name,
      f.rainfall_mm,
      f.data_origin
    FROM fact_rainfall_grid_daily f
    JOIN dim_date d ON f.date_key = d.date_key
    JOIN dim_grid g ON f.grid_key = g.grid_key
    JOIN dim_basin b ON f.basin_key = b.basin_key
  `);

  // 2. gold_daily_rainfall_basin
  await conn.run(`DELETE FROM gold_daily_rainfall_basin`);
  await conn.run(`
    INSERT INTO gold_daily_rainfall_basin
    SELECT
      d.full_date,
      b.basin_code,
      b.basin_name,
      b.state,
      COUNT(f.rainfall_mm)::INTEGER AS grid_cells_reporting,
      ROUND(AVG(f.rainfall_mm), 2) AS avg_rainfall_mm,
      ROUND(MAX(f.rainfall_mm), 2) AS max_rainfall_mm,
      ROUND(SUM(f.rainfall_mm), 2) AS total_grid_rainfall_mm,
      SUM(CASE WHEN f.rainfall_mm IS NULL THEN 1 ELSE 0 END)::INTEGER AS missing_cells,
      MIN(f.data_origin) AS data_origin
    FROM fact_rainfall_grid_daily f
    JOIN dim_date d ON f.date_key = d.date_key
    JOIN dim_basin b ON f.basin_key = b.basin_key
    GROUP BY d.full_date, b.basin_code, b.basin_name, b.state
  `);

  // 3. gold_daily_river_station
  await conn.run(`DELETE FROM gold_daily_river_station`);
  await conn.run(`
    INSERT INTO gold_daily_river_station
    SELECT
      d.full_date,
      s.station_id,
      s.station_name,
      s.river_name,
      b.basin_code,
      b.basin_name,
      f.water_level,
      f.max_water_level,
      f.min_water_level,
      f.discharge,
      f.observation_count,
      s.warning_level_m,
      s.danger_level_m,
      s.threshold_verified,
      CASE
        WHEN f.water_level IS NULL THEN 'MISSING'
        WHEN s.danger_level_m IS NOT NULL AND f.water_level >= s.danger_level_m THEN 'DANGER'
        WHEN s.warning_level_m IS NOT NULL AND f.water_level >= s.warning_level_m THEN 'WARNING'
        ELSE 'NORMAL'
      END AS alert_status,
      f.data_origin
    FROM fact_river_daily f
    JOIN dim_date d ON f.date_key = d.date_key
    JOIN dim_station s ON f.station_key = s.station_key
    JOIN dim_basin b ON s.basin_key = b.basin_key
  `);

  // 4. gold_monthly_rainfall_summary
  await conn.run(`DELETE FROM gold_monthly_rainfall_summary`);
  await conn.run(`
    INSERT INTO gold_monthly_rainfall_summary
    WITH daily_basin AS (
      SELECT
        d.year,
        d.month,
        d.season,
        b.basin_code,
        b.basin_name,
        d.full_date,
        AVG(f.rainfall_mm) AS day_avg,
        MAX(f.rainfall_mm) AS day_max,
        SUM(CASE WHEN f.rainfall_mm IS NULL THEN 1 ELSE 0 END) AS day_missing
      FROM fact_rainfall_grid_daily f
      JOIN dim_date d ON f.date_key = d.date_key
      JOIN dim_basin b ON f.basin_key = b.basin_key
      GROUP BY d.year, d.month, d.season, b.basin_code, b.basin_name, d.full_date
    )
    SELECT
      year,
      month,
      season,
      basin_code,
      basin_name,
      ROUND(AVG(day_avg), 2) AS avg_daily_rainfall_mm,
      ROUND(SUM(day_avg), 2) AS cumulative_basin_mean_mm,
      ROUND(MAX(day_max), 2) AS peak_grid_rainfall_mm,
      SUM(CASE WHEN day_avg >= 2.5 THEN 1 ELSE 0 END)::INTEGER AS rainy_days,
      SUM(day_missing)::INTEGER AS missing_observations
    FROM daily_basin
    GROUP BY year, month, season, basin_code, basin_name
  `);

  // 5. gold_historical_river_summary
  await conn.run(`DELETE FROM gold_historical_river_summary`);
  await conn.run(`
    INSERT INTO gold_historical_river_summary
    SELECT
      station_id,
      station_name,
      river_name,
      basin_code,
      basin_name,
      COUNT(water_level)::INTEGER AS obs_days,
      ROUND(AVG(water_level), 2) AS mean_water_level,
      ROUND(MAX(max_water_level), 2) AS max_water_level,
      ROUND(MIN(min_water_level), 2) AS min_water_level,
      ROUND(AVG(discharge), 2) AS mean_discharge,
      ROUND(MAX(discharge), 2) AS max_discharge,
      SUM(CASE WHEN alert_status IN ('WARNING', 'DANGER') THEN 1 ELSE 0 END)::INTEGER AS days_above_warning,
      SUM(CASE WHEN alert_status = 'DANGER' THEN 1 ELSE 0 END)::INTEGER AS days_above_danger
    FROM gold_daily_river_station
    GROUP BY station_id, station_name, river_name, basin_code, basin_name
  `);

  // 6. gold_rainfall_river_comparison
  await conn.run(`DELETE FROM gold_rainfall_river_comparison`);
  await conn.run(`
    INSERT INTO gold_rainfall_river_comparison
    WITH rain AS (
      SELECT
        full_date,
        basin_code,
        basin_name,
        avg_rainfall_mm,
        max_rainfall_mm,
        CASE
          WHEN COUNT(avg_rainfall_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
          ) = 3
          THEN ROUND(SUM(avg_rainfall_mm) OVER (
            PARTITION BY basin_code
            ORDER BY full_date
            RANGE BETWEEN INTERVAL 2 DAY PRECEDING AND CURRENT ROW
          ), 2)
          ELSE NULL
        END AS rolling_3d_rainfall_mm
      FROM gold_daily_rainfall_basin
    ),
    river AS (
      SELECT
        full_date,
        basin_code,
        ROUND(AVG(water_level), 2) AS avg_station_water_level,
        ROUND(MAX(water_level), 2) AS peak_station_water_level,
        ROUND(SUM(discharge), 2) AS total_station_discharge
      FROM gold_daily_river_station
      GROUP BY full_date, basin_code
    )
    SELECT
      r.full_date,
      r.basin_code,
      r.basin_name,
      r.avg_rainfall_mm AS basin_avg_rainfall_mm,
      r.max_rainfall_mm AS basin_max_rainfall_mm,
      r.rolling_3d_rainfall_mm,
      rv.avg_station_water_level,
      rv.peak_station_water_level,
      rv.total_station_discharge
    FROM rain r
    LEFT JOIN river rv
      ON r.full_date = rv.full_date AND r.basin_code = rv.basin_code
  `);

  // Write Medallion Parquet files on disk via DuckDB native Parquet writer
  ensureLakehouseDirectories();
  const parquetExports: Array<{ table: string; filePath: string }> = [
    { table: 'bronze_imd_rainfall', filePath: `${PATHS.bronzeParquet}/bronze_imd_rainfall.parquet` },
    { table: 'bronze_cwc_river', filePath: `${PATHS.bronzeParquet}/bronze_cwc_river.parquet` },
    { table: 'silver_rainfall_grid_daily', filePath: `${PATHS.silverParquet}/silver_rainfall_grid_daily.parquet` },
    { table: 'silver_river_observations', filePath: `${PATHS.silverParquet}/silver_river_observations.parquet` },
    { table: 'gold_daily_rainfall_grid', filePath: `${PATHS.goldParquet}/gold_daily_rainfall_grid.parquet` },
    { table: 'gold_daily_rainfall_basin', filePath: `${PATHS.goldParquet}/gold_daily_rainfall_basin.parquet` },
    { table: 'gold_daily_river_station', filePath: `${PATHS.goldParquet}/gold_daily_river_station.parquet` },
    { table: 'gold_monthly_rainfall_summary', filePath: `${PATHS.goldParquet}/gold_monthly_rainfall_summary.parquet` },
    { table: 'gold_historical_river_summary', filePath: `${PATHS.goldParquet}/gold_historical_river_summary.parquet` },
    { table: 'gold_rainfall_river_comparison', filePath: `${PATHS.goldParquet}/gold_rainfall_river_comparison.parquet` },
  ];

  let written = 0;
  for (const exp of parquetExports) {
    await conn.run(`COPY ${exp.table} TO '${sqlEscapePath(exp.filePath)}' (FORMAT PARQUET)`);
    written++;
  }

  return { goldTablesBuilt: 6, parquetFilesWritten: written };
}
