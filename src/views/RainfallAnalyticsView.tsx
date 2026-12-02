import React, { useCallback, useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiGet } from '../lib/api';
import { BasinOption } from '../types';
import { ErrorPanel, formatInt, formatNumber, LoadingPanel } from '../components/SharedUI';

interface RainfallResponse {
  filters: { basin: string; startDate: string; endDate: string };
  daily: Array<{ full_date: string; avg_rainfall_mm: number; max_rainfall_mm: number; missing_cells: number }>;
  weekly: Array<{ week_start: string; weekly_rainfall_mm: number; daily_avg_mm: number; peak_day_mm: number }>;
  monthly: Array<{
    year: number;
    month: number;
    year_month: string;
    season: string;
    cumulative_rainfall_mm: number;
    avg_daily_mm: number;
    peak_grid_mm: number;
    rainy_days: number;
    missing_observations: number;
  }>;
  districtComparison: Array<{
    district_name: string;
    basin_code: string;
    basin_name: string;
    latitude: number;
    longitude: number;
    total_rainfall_mm: number;
    avg_daily_mm: number;
    max_day_mm: number;
    valid_days: number;
    missing_days: number;
  }>;
}

export function RainfallAnalyticsView({ basins }: { basins: BasinOption[] }) {
  const [basin, setBasin] = useState('CAUVERY');
  const [startDate, setStartDate] = useState('2024-06-01');
  const [endDate, setEndDate] = useState('2025-12-31');
  const [chartTab, setChartTab] = useState<'daily' | 'weekly' | 'monthly'>('monthly');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<RainfallResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<RainfallResponse>('/api/analytics/rainfall', {
        basin,
        startDate,
        endDate,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load rainfall analytics.');
    } finally {
      setLoading(false);
    }
  }, [basin, startDate, endDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filteredDistricts = (data?.districtComparison || []).filter(
    (d) =>
      d.district_name.toLowerCase().includes(search.toLowerCase()) ||
      d.basin_name.toLowerCase().includes(search.toLowerCase())
  );

  const maxDistrictRain = Math.max(...filteredDistricts.map((d) => Number(d.total_rainfall_mm) || 0), 1);

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Basin Scope</label>
            <select
              value={basin}
              onChange={(e) => setBasin(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            >
              <option value="ALL">All Basins</option>
              {basins.map((b) => (
                <option key={b.basin_code} value={b.basin_code}>
                  {b.basin_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">From</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">To</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
        </div>

        {/* Interactive Granularity Segmented Control */}
        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
          {(['daily', 'weekly', 'monthly'] as const).map((tab) => (
            <button
              key={tab}
              onClick={() => setChartTab(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors capitalize whitespace-nowrap cursor-pointer ${
                chartTab === tab
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadData} />}

      {!loading && !error && data && (
        <>
          {/* Time Series Chart */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
            <div className="mb-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {chartTab === 'daily'
                  ? 'Daily Basin Rainfall Distribution'
                  : chartTab === 'weekly'
                  ? 'Weekly Cumulative Rainfall Trend'
                  : 'Monthly & Seasonal Rainfall Comparison'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                IMD 0.25° gridded rainfall aggregated from Gold analytical layer · Missing grid readings preserved as NULL
              </p>
            </div>

            <div className="h-[340px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                {chartTab === 'daily' ? (
                  <AreaChart data={data.daily} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                    <XAxis dataKey="full_date" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={28} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit=" mm" />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '12px', color: '#f8fafc' }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Area type="monotone" dataKey="max_rainfall_mm" name="Peak Grid Cell (mm)" stroke="#0d9488" fill="#0d9488" fillOpacity={0.14} strokeWidth={1.5} />
                    <Area type="monotone" dataKey="avg_rainfall_mm" name="Basin Mean (mm)" stroke="#0284c7" fill="#0284c7" fillOpacity={0.28} strokeWidth={2} />
                  </AreaChart>
                ) : chartTab === 'weekly' ? (
                  <BarChart data={data.weekly} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                    <XAxis dataKey="week_start" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={20} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit=" mm" />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '12px', color: '#f8fafc' }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="weekly_rainfall_mm" name="Weekly Cumulative (mm)" fill="#0284c7" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="peak_day_mm" name="Peak Single-Day Cell (mm)" fill="#0d9488" radius={[2, 2, 0, 0]} />
                  </BarChart>
                ) : (
                  <BarChart data={data.monthly} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                    <XAxis dataKey="year_month" tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} unit=" mm" />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '12px', color: '#f8fafc' }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar dataKey="cumulative_rainfall_mm" name="Monthly Basin Cumulative (mm)" fill="#0284c7" radius={[2, 2, 0, 0]} />
                    <Bar dataKey="peak_grid_mm" name="Max Daily Intensity (mm)" fill="#0d9488" radius={[2, 2, 0, 0]} />
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          </div>

          {/* Grid Heatmap Matrix + District Comparison */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Spatial Intensity Heatmap Grid */}
            <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Geographical Grid Rainfall Heatmap
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-4">
                Relative cumulative intensity across monitored 0.25° IMD grid cells
              </p>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {filteredDistricts.map((cell) => {
                  const ratio = (Number(cell.total_rainfall_mm) || 0) / maxDistrictRain;
                  const bgClass =
                    ratio > 0.78
                      ? 'bg-sky-900 text-white border-sky-800'
                      : ratio > 0.55
                      ? 'bg-sky-700 text-white border-sky-600'
                      : ratio > 0.35
                      ? 'bg-sky-200 dark:bg-sky-900/60 text-slate-900 dark:text-sky-100 border-sky-300 dark:border-sky-800'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700';

                  return (
                    <div key={`${cell.latitude}-${cell.longitude}`} className={`border rounded-md p-3 ${bgClass}`}>
                      <div className="text-xs font-semibold truncate">{cell.district_name}</div>
                      <div className="text-[11px] font-mono opacity-80 mt-0.5">
                        {Number(cell.latitude).toFixed(2)}°N, {Number(cell.longitude).toFixed(2)}°E
                      </div>
                      <div className="mt-2 font-mono tabular-nums text-sm font-semibold">
                        {formatNumber(cell.total_rainfall_mm, 0)} mm
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* District Comparison Table */}
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    District & Grid Cell Comparison
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Total, daily average, peak single-day rainfall, and missing-day audit
                  </p>
                </div>
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter district or basin..."
                  className="px-3 py-1.5 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md w-52"
                />
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-5">District / Grid</th>
                      <th className="py-2.5 px-3">Basin</th>
                      <th className="py-2.5 px-3 text-right">Total (mm)</th>
                      <th className="py-2.5 px-3 text-right">Mean (mm/d)</th>
                      <th className="py-2.5 px-3 text-right">Max Day (mm)</th>
                      <th className="py-2.5 px-5 text-right">Missing (NULL)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {filteredDistricts.map((row) => (
                      <tr key={`${row.district_name}-${row.latitude}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-slate-100">
                          {row.district_name}
                          <div className="text-[11px] font-mono text-slate-400">
                            {Number(row.latitude).toFixed(2)}°N · {Number(row.longitude).toFixed(2)}°E
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{row.basin_code}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-sky-700 dark:text-sky-400">
                          {formatNumber(row.total_rainfall_mm, 1)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatNumber(row.avg_daily_mm, 2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatNumber(row.max_day_mm, 1)}
                        </td>
                        <td className="py-2.5 px-5 text-right font-mono tabular-nums text-slate-500">
                          {formatInt(row.missing_days)} d
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
