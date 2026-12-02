import React, { useCallback, useEffect, useState } from 'react';
import {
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
import { apiGet } from '../lib/api';
import { BasinOption } from '../types';
import { EmptyPanel, ErrorPanel, formatInt, formatNumber, LoadingPanel, MetricTile } from '../components/SharedUI';

interface HistoricalResponse {
  filters: { basin: string; startDate: string; endDate: string };
  comparison: Array<{
    full_date: string;
    basin_code: string;
    basin_name: string;
    basin_avg_rainfall_mm: number | null;
    basin_max_rainfall_mm: number | null;
    rolling_3d_rainfall_mm: number | null;
    avg_station_water_level: number | null;
    peak_station_water_level: number | null;
    total_station_discharge: number | null;
  }>;
  detectedEvents: Array<{
    event_start: string;
    event_end: string;
    duration_days: number;
    total_event_rainfall_mm: number;
    peak_3d_rainfall_mm: number;
    peak_river_level_m: number;
    peak_discharge_cumecs: number;
  }>;
  lagAnalysis: {
    lag_0d_corr: number | null;
    lag_1d_corr: number | null;
    lag_2d_corr: number | null;
    lag_3d_corr: number | null;
  };
}

export function HistoricalAnalysisView({ basins }: { basins: BasinOption[] }) {
  const [basin, setBasin] = useState('CAUVERY');
  const [startDate, setStartDate] = useState('2024-11-15');
  const [endDate, setEndDate] = useState('2024-12-20');
  const [data, setData] = useState<HistoricalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<HistoricalResponse>('/api/analytics/historical', {
        basin,
        startDate,
        endDate,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load historical flood analysis.');
    } finally {
      setLoading(false);
    }
  }, [basin, startDate, endDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const selectEventWindow = (eventStart: string, eventEnd: string) => {
    const s = new Date(`${eventStart}T00:00:00Z`);
    const e = new Date(`${eventEnd}T00:00:00Z`);
    s.setUTCDate(s.getUTCDate() - 7);
    e.setUTCDate(e.getUTCDate() + 10);
    setStartDate(s.toISOString().slice(0, 10));
    setEndDate(e.toISOString().slice(0, 10));
  };

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">River Basin</label>
            <select
              value={basin}
              onChange={(e) => setBasin(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            >
              {basins.map((b) => (
                <option key={b.basin_code} value={b.basin_code}>
                  {b.basin_name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Event Window Start</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Event Window End</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              setBasin('CAUVERY');
              setStartDate('2024-07-08');
              setEndDate('2024-08-05');
            }}
            className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            Jul 2024 SW Surge
          </button>
          <button
            onClick={() => {
              setBasin('CAUVERY');
              setStartDate('2024-11-20');
              setEndDate('2024-12-16');
            }}
            className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            Dec 2024 NE Pulse
          </button>
          <button
            onClick={() => {
              setBasin('CAUVERY');
              setStartDate('2025-11-01');
              setEndDate('2025-11-30');
            }}
            className="px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
          >
            Nov 2025 Monsoon
          </button>
        </div>
      </div>

      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadData} />}

      {!loading && !error && data && (
        <>
          {/* Antecedent Rainfall-Runoff Lag Correlation Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricTile
              label="Same-Day Correlation (Lag 0d)"
              value={formatNumber(data.lagAnalysis.lag_0d_corr, 3)}
              unit="r"
              subtext="Basin rainfall(t) vs peak stage(t)"
            />
            <MetricTile
              label="1-Day Antecedent Correlation (Lag 1d)"
              value={formatNumber(data.lagAnalysis.lag_1d_corr, 3)}
              unit="r"
              subtext="Rainfall(t-1) preceding stage rise"
              tone="blue"
            />
            <MetricTile
              label="2-Day Antecedent Correlation (Lag 2d)"
              value={formatNumber(data.lagAnalysis.lag_2d_corr, 3)}
              unit="r"
              subtext="Rainfall(t-2) catchment routing lag"
              tone="teal"
            />
            <MetricTile
              label="3-Day Antecedent Correlation (Lag 3d)"
              value={formatNumber(data.lagAnalysis.lag_3d_corr, 3)}
              unit="r"
              subtext="Rainfall(t-3) downstream propagation"
            />
          </div>

          {/* Dual-Axis Hydrological Comparison Chart */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
            <div className="mb-4">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Antecedent Rainfall vs River Stage Response — {basin}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Compares daily mean rainfall, 3-day rolling antecedent accumulation, and peak observed gauge water level
              </p>
            </div>

            {data.comparison.length === 0 ? (
              <EmptyPanel
                title="No historical comparison rows in this range"
                description="Adjust the start/end dates or choose one of the detected flood events below."
              />
            ) : (
              <div className="h-[360px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.comparison} margin={{ top: 8, right: 20, left: 0, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                    <XAxis dataKey="full_date" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={16} />
                    <YAxis
                      yAxisId="rain"
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      label={{ value: 'Rainfall (mm)', angle: -90, position: 'insideLeft', style: { fontSize: 11, fill: '#0284c7' } }}
                    />
                    <YAxis
                      yAxisId="stage"
                      orientation="right"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      label={{ value: 'Peak Stage (m)', angle: 90, position: 'insideRight', style: { fontSize: 11, fill: '#0d9488' } }}
                    />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '12px', color: '#f8fafc' }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    <Bar yAxisId="rain" dataKey="basin_avg_rainfall_mm" name="Daily Basin Mean Rain (mm)" fill="#0284c7" opacity={0.75} radius={[2, 2, 0, 0]} />
                    <Line yAxisId="rain" type="monotone" dataKey="rolling_3d_rainfall_mm" name="3-Day Rolling Antecedent Rain (mm)" stroke="#0369a1" strokeDasharray="4 3" strokeWidth={1.8} dot={false} />
                    <Line yAxisId="stage" type="monotone" dataKey="peak_station_water_level" name="Peak River Level (m)" stroke="#0d9488" strokeWidth={2.5} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Detected Historical Flood Surge Windows */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Detected High-Rainfall Flood Event Windows ({basin})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Periods where 3-day rolling basin rainfall reached ≥ 90 mm · Click any event to zoom the hydrograph window
              </p>
            </div>
            {data.detectedEvents.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No multi-day surge windows exceeding 90 mm rolling 3-day rainfall detected for {basin}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-5">Event Window</th>
                      <th className="py-2.5 px-3 text-right">Duration</th>
                      <th className="py-2.5 px-3 text-right">Cumulative Rain (mm)</th>
                      <th className="py-2.5 px-3 text-right">Peak 3-Day Rain (mm)</th>
                      <th className="py-2.5 px-3 text-right">Peak River Stage (m)</th>
                      <th className="py-2.5 px-3 text-right">Peak Discharge (m³/s)</th>
                      <th className="py-2.5 px-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.detectedEvents.map((ev) => (
                      <tr key={`${ev.event_start}-${ev.event_end}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-5 font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                          {ev.event_start} to {ev.event_end}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatInt(ev.duration_days)} d</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-sky-700 dark:text-sky-400 font-medium">
                          {formatNumber(ev.total_event_rainfall_mm, 1)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatNumber(ev.peak_3d_rainfall_mm, 1)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-teal-700 dark:text-teal-400 font-medium">
                          {formatNumber(ev.peak_river_level_m, 2)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatNumber(ev.peak_discharge_cumecs, 1)}
                        </td>
                        <td className="py-2.5 px-5 text-right">
                          <button
                            onClick={() => selectEventWindow(ev.event_start, ev.event_end)}
                            className="text-sky-700 dark:text-sky-400 font-medium hover:underline cursor-pointer whitespace-nowrap"
                          >
                            Inspect Window
                          </button>
                        </td>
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
