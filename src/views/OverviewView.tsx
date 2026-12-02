import React, { useCallback, useEffect, useState } from 'react';
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { RefreshCw } from 'lucide-react';
import { apiGet } from '../lib/api';
import { BasinOption, NavSection } from '../types';
import {
  DataOriginBanner,
  EmptyPanel,
  ErrorPanel,
  formatInt,
  formatNumber,
  LoadingPanel,
  MetricTile,
} from '../components/SharedUI';

interface OverviewResponse {
  filters: { basin: string; startDate: string; endDate: string };
  kpis: {
    total_rainfall_mm: number;
    avg_daily_rainfall_mm: number;
    max_rainfall_mm: number;
    missing_obs: number;
    latest_rain_date: string | null;
    monitored_stations: number;
    highest_water_level: number | null;
    highest_station_name: string | null;
    stations_in_warning: number;
    stations_in_danger: number;
    latest_river_date: string | null;
    last_ingested_at: string | null;
    real_batches: number;
    sample_batches: number;
    dataOriginMode: string;
  };
  trend: Array<{
    full_date: string;
    avg_rainfall_mm: number;
    max_rainfall_mm: number;
    avg_water_level_m: number;
    peak_water_level_m: number;
    total_discharge_cumecs: number;
  }>;
  basinSummary: Array<{
    basin_code: string;
    basin_name: string;
    state: string;
    cumulative_rainfall_mm: number;
    avg_daily_rainfall_mm: number;
    peak_rainfall_mm: number;
    stations_count: number;
    peak_river_level_m: number | null;
  }>;
}

export function OverviewView({
  basins,
  onNavigate,
}: {
  basins: BasinOption[];
  onNavigate: (s: NavSection) => void;
}) {
  const [basin, setBasin] = useState('CAUVERY');
  const [startDate, setStartDate] = useState('2025-10-01');
  const [endDate, setEndDate] = useState('2025-12-31');
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<OverviewResponse>('/api/analytics/overview', {
        basin,
        startDate,
        endDate,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load overview metrics.');
    } finally {
      setLoading(false);
    }
  }, [basin, startDate, endDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  return (
    <div className="space-y-6">
      {/* Global Filter Toolbar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              River Basin
            </label>
            <select
              value={basin}
              onChange={(e) => setBasin(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
            >
              <option value="ALL">All Indian Basins ({basins.length})</option>
              {basins.map((b) => (
                <option key={b.basin_code} value={b.basin_code}>
                  {b.basin_name} ({b.state})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Start Date
            </label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              End Date
            </label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              setBasin('CAUVERY');
              setStartDate('2024-11-15');
              setEndDate('2024-12-15');
            }}
            className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            2024 NE Monsoon Window
          </button>
          <button
            onClick={loadData}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-md transition-colors whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {data && (
        <DataOriginBanner
          mode={data.kpis.dataOriginMode}
          realBatches={data.kpis.real_batches}
          onGoToIngestion={() => onNavigate('ingestion')}
        />
      )}

      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadData} />}

      {!loading && !error && data && (
        <>
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
            <MetricTile
              label="Cumulative Basin Mean Rainfall"
              value={formatNumber(data.kpis.total_rainfall_mm, 1)}
              unit="mm"
              subtext={`${startDate} to ${endDate}`}
              tone="blue"
            />
            <MetricTile
              label="Average Daily Rainfall"
              value={formatNumber(data.kpis.avg_daily_rainfall_mm, 2)}
              unit="mm/day"
              subtext={`${formatInt(data.kpis.missing_obs)} missing grid cells (NULL)`}
            />
            <MetricTile
              label="Maximum Grid Rainfall"
              value={formatNumber(data.kpis.max_rainfall_mm, 1)}
              unit="mm/day"
              subtext="Peak 0.25° cell intensity"
              tone="teal"
            />
            <MetricTile
              label="Monitored River Stations"
              value={formatInt(data.kpis.monitored_stations)}
              unit="gauges"
              subtext={`${data.kpis.stations_in_warning} Warning · ${data.kpis.stations_in_danger} Danger`}
            />
            <MetricTile
              label="Highest Observed River Level"
              value={formatNumber(data.kpis.highest_water_level, 2)}
              unit="m"
              subtext={data.kpis.highest_station_name || 'No station readings'}
              tone={data.kpis.stations_in_danger > 0 ? 'red' : data.kpis.stations_in_warning > 0 ? 'amber' : 'neutral'}
            />
            <MetricTile
              label="Data Freshness"
              value={data.kpis.latest_rain_date || '—'}
              subtext={`Ingested ${data.kpis.last_ingested_at ? data.kpis.last_ingested_at.slice(0, 16) : 'N/A'}`}
            />
          </div>

          {/* Primary Chart: Rainfall vs Peak River Level */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Daily Basin Rainfall vs Peak River Stage
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Synchronized Gold-layer comparison from <span className="font-mono">gold_rainfall_river_comparison</span> · Basin: {basin}
                </p>
              </div>
              <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <button
                  onClick={() => onNavigate('historical')}
                  className="text-sky-700 dark:text-sky-400 font-medium hover:underline cursor-pointer whitespace-nowrap"
                >
                  Open Historical Lag Analysis
                </button>
              </div>
            </div>

            {data.trend.length === 0 ? (
              <EmptyPanel
                title="No observations in selected window"
                description="Expand the date range or switch to All Indian Basins to inspect available records."
              />
            ) : (
              <div className="h-[340px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.trend} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                    <XAxis
                      dataKey="full_date"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      minTickGap={24}
                    />
                    <YAxis
                      yAxisId="rain"
                      orientation="left"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      label={{ value: 'Rainfall (mm)', angle: -90, position: 'insideLeft', style: { fontSize: 11, fill: '#0284c7' } }}
                    />
                    <YAxis
                      yAxisId="level"
                      orientation="right"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      label={{ value: 'Peak Stage (m)', angle: 90, position: 'insideRight', style: { fontSize: 11, fill: '#0d9488' } }}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '6px',
                        fontSize: '12px',
                        color: '#f8fafc',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar
                      yAxisId="rain"
                      dataKey="avg_rainfall_mm"
                      name="Basin Mean Rainfall (mm)"
                      fill="#0284c7"
                      opacity={0.78}
                      radius={[2, 2, 0, 0]}
                    />
                    <Area
                      yAxisId="rain"
                      type="monotone"
                      dataKey="max_rainfall_mm"
                      name="Peak Grid Cell (mm)"
                      fill="#38bdf8"
                      stroke="#0369a1"
                      fillOpacity={0.12}
                      strokeWidth={1.5}
                    />
                    <Line
                      yAxisId="level"
                      type="monotone"
                      dataKey="peak_water_level_m"
                      name="Peak River Stage (m)"
                      stroke="#0d9488"
                      strokeWidth={2.2}
                      dot={false}
                      connectNulls={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* All-Basin Comparative Summary Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Basin-Wide Hydrological Summary
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Aggregated across {startDate} to {endDate} · Click any basin row to filter the overview
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-6">Basin</th>
                    <th className="py-3 px-4">States Covered</th>
                    <th className="py-3 px-4 text-right">Cumulative Mean (mm)</th>
                    <th className="py-3 px-4 text-right">Avg Daily (mm)</th>
                    <th className="py-3 px-4 text-right">Peak Grid Cell (mm)</th>
                    <th className="py-3 px-4 text-right">Gauges</th>
                    <th className="py-3 px-6 text-right">Peak River Stage (m)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {data.basinSummary.map((row) => (
                    <tr
                      key={row.basin_code}
                      onClick={() => setBasin(row.basin_code)}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer ${
                        basin === row.basin_code ? 'bg-sky-50/60 dark:bg-sky-950/30' : ''
                      }`}
                    >
                      <td className="py-3 px-6 font-medium text-slate-900 dark:text-slate-100">
                        {row.basin_name}
                        <span className="ml-2 font-mono text-[11px] text-slate-400">{row.basin_code}</span>
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">{row.state}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400">
                        {formatNumber(row.cumulative_rainfall_mm, 1)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNumber(row.avg_daily_rainfall_mm, 2)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNumber(row.peak_rainfall_mm, 1)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatInt(row.stations_count)}
                      </td>
                      <td className="py-3 px-6 text-right font-mono tabular-nums font-medium text-teal-700 dark:text-teal-400">
                        {formatNumber(row.peak_river_level_m, 2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
