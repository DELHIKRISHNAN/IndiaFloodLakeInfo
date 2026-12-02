import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Play } from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import { AuthStatus } from '../types';
import { ErrorPanel, formatBytes, formatInt, LoadingPanel } from '../components/SharedUI';

interface DatasetEntry {
  tableName: string;
  layer: 'Bronze' | 'Silver' | 'Gold' | 'Star Schema';
  description: string;
  recordCount: number;
  fileSizeBytes: number;
  parquetPath: string | null;
  lastModified: string | null;
  columns: Array<{ name: string; type: string; nullable: boolean }>;
}

interface InventoryResponse {
  datasets: DatasetEntry[];
  rawFiles: Array<{ fileName: string; sizeBytes: number; modifiedAt: string }>;
  warehouseSizeBytes: number;
  transformationHistory: Array<{
    run_id: string;
    dag_id: string;
    trigger_type: string;
    status: string;
    started_at: string;
    duration_ms: number;
    summary: string;
  }>;
}

const PRESET_QUERIES = [
  {
    label: 'Cauvery Monthly Rainfall',
    sql: `SELECT year, month, season, cumulative_basin_mean_mm, peak_grid_rainfall_mm, rainy_days, missing_observations\nFROM gold_monthly_rainfall_summary\nWHERE basin_code = 'CAUVERY'\nORDER BY year DESC, month DESC\nLIMIT 12`,
  },
  {
    label: 'Historical River Extrema',
    sql: `SELECT station_id, station_name, river_name, basin_code, mean_water_level, max_water_level, days_above_warning, days_above_danger\nFROM gold_historical_river_summary\nORDER BY days_above_warning DESC, max_water_level DESC`,
  },
  {
    label: 'Star Schema Fact Grain Check',
    sql: `SELECT b.basin_name, COUNT(*) AS grid_day_rows, SUM(CASE WHEN f.rainfall_mm IS NULL THEN 1 ELSE 0 END) AS null_rows, ROUND(MAX(f.rainfall_mm), 1) AS max_mm\nFROM fact_rainfall_grid_daily f\nJOIN dim_basin b ON f.basin_key = b.basin_key\nGROUP BY b.basin_name\nORDER BY grid_day_rows DESC`,
  },
];

export function LakehouseExplorerView({
  authStatus,
  onRequestAuth,
}: {
  authStatus: AuthStatus;
  onRequestAuth: () => void;
}) {
  const [inventory, setInventory] = useState<InventoryResponse | null>(null);
  const [layerFilter, setLayerFilter] = useState<'ALL' | 'Bronze' | 'Silver' | 'Gold' | 'Star Schema'>('ALL');
  const [selectedTable, setSelectedTable] = useState<string>('gold_daily_rainfall_basin');
  const [sqlInput, setSqlInput] = useState<string>(PRESET_QUERIES[0].sql);
  const [sqlResult, setSqlResult] = useState<{
    columns: string[];
    rows: Array<Record<string, unknown>>;
    rowCount: number;
    executionMs: number;
  } | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [runningSql, setRunningSql] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadInventory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<InventoryResponse>('/api/lakehouse/inventory');
      setInventory(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load lakehouse catalog.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInventory();
  }, [loadInventory]);

  const executeSql = async () => {
    if (!authStatus.authenticated) {
      onRequestAuth();
      return;
    }
    setRunningSql(true);
    setSqlError(null);
    try {
      const res = await apiPost<{
        columns: string[];
        rows: Array<Record<string, unknown>>;
        rowCount: number;
        executionMs: number;
      }>('/api/lakehouse/query', { sql: sqlInput });
      setSqlResult(res);
    } catch (err) {
      setSqlError(err instanceof Error ? err.message : 'SQL execution failed.');
      setSqlResult(null);
    } finally {
      setRunningSql(false);
    }
  };

  const filteredTables = (inventory?.datasets || []).filter(
    (d) => layerFilter === 'ALL' || d.layer === layerFilter
  );
  const activeDataset = inventory?.datasets.find((d) => d.tableName === selectedTable) || filteredTables[0];

  return (
    <div className="space-y-6">
      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadInventory} />}

      {!loading && !error && inventory && (
        <>
          {/* Layer Filter + Warehouse Footprint */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md overflow-x-auto">
              {(['ALL', 'Bronze', 'Silver', 'Gold', 'Star Schema'] as const).map((layer) => (
                <button
                  key={layer}
                  onClick={() => setLayerFilter(layer)}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    layerFilter === layer
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {layer}
                </button>
              ))}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              DuckDB Warehouse: {formatBytes(inventory.warehouseSizeBytes)} · {inventory.datasets.length} Tables · {inventory.rawFiles.length} Archived Raw Files
            </div>
          </div>

          {/* Catalog Table + Schema Inspector */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Medallion Lakehouse & Star Schema Catalog
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-4">Dataset / Table</th>
                      <th className="py-2.5 px-3">Layer</th>
                      <th className="py-2.5 px-3 text-right">Rows</th>
                      <th className="py-2.5 px-4 text-right">Parquet Size</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredTables.map((d) => (
                      <tr
                        key={d.tableName}
                        onClick={() => setSelectedTable(d.tableName)}
                        className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer ${
                          activeDataset?.tableName === d.tableName ? 'bg-sky-50/70 dark:bg-sky-950/30' : ''
                        }`}
                      >
                        <td className="py-2.5 px-4">
                          <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{d.tableName}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{d.description}</div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">{d.layer}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400">
                          {formatInt(d.recordCount)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {d.fileSizeBytes > 0 ? formatBytes(d.fileSizeBytes) : 'DuckDB'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Schema & Metadata Inspector */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              {activeDataset && (
                <>
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {activeDataset.tableName}
                      </h3>
                      <button
                        onClick={() => setSqlInput(`SELECT * FROM ${activeDataset.tableName} LIMIT 25`)}
                        className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline whitespace-nowrap cursor-pointer"
                      >
                        Load in SQL Console
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Layer: {activeDataset.layer} · Rows: {formatInt(activeDataset.recordCount)}
                      {activeDataset.parquetPath && ` · File: ${activeDataset.parquetPath}`}
                    </p>
                  </div>
                  <div className="overflow-y-auto max-h-[380px]">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                          <th className="py-2 px-4">Column</th>
                          <th className="py-2 px-3">DuckDB Type</th>
                          <th className="py-2 px-4 text-right">Nullable</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activeDataset.columns.map((c) => (
                          <tr key={c.name}>
                            <td className="py-2 px-4 font-mono text-slate-900 dark:text-slate-100">{c.name}</td>
                            <td className="py-2 px-3 font-mono text-sky-700 dark:text-sky-400">{c.type}</td>
                            <td className="py-2 px-4 text-right text-slate-500">{c.nullable ? 'YES' : 'NO'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Read-Only DuckDB SQL Query Console */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Read-Only DuckDB SQL Query Workbench
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Authorized administrators can run safe <span className="font-mono">SELECT / WITH / DESCRIBE</span> analytical queries (capped at 500 rows; DDL/DML/filesystem functions blocked).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {PRESET_QUERIES.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => setSqlInput(p.sql)}
                    className="px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              value={sqlInput}
              onChange={(e) => setSqlInput(e.target.value)}
              rows={5}
              spellCheck={false}
              className="w-full font-mono text-xs p-3.5 bg-slate-950 text-slate-100 border border-slate-700 rounded-md focus:outline-none focus:ring-2 focus:ring-sky-600"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {!authStatus.authenticated
                  ? 'Administrator sign-in is required to execute SQL queries.'
                  : sqlResult
                  ? `Returned ${sqlResult.rowCount} rows in ${sqlResult.executionMs} ms`
                  : 'Ready to query DuckDB warehouse'}
              </div>
              <button
                onClick={executeSql}
                disabled={runningSql}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                {authStatus.authenticated ? <Play className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                {runningSql ? 'Executing...' : authStatus.authenticated ? 'Execute Read-Only SQL' : 'Sign In to Execute SQL'}
              </button>
            </div>

            {sqlError && (
              <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md p-3">
                {sqlError}
              </div>
            )}

            {sqlResult && sqlResult.rows.length > 0 && (
              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-md max-h-[360px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      {sqlResult.columns.map((col) => (
                        <th key={col} className="py-2 px-3.5 font-mono font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {sqlResult.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        {sqlResult.columns.map((col) => {
                          const val = row[col];
                          return (
                            <td key={col} className="py-2 px-3.5 font-mono tabular-nums text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {val === null || val === undefined ? (
                                <span className="text-slate-400 italic">NULL</span>
                              ) : (
                                String(val)
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
