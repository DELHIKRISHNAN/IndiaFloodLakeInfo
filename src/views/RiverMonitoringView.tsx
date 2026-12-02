import React, { useCallback, useEffect, useState } from 'react';
import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { apiGet } from '../lib/api';
import { BasinOption } from '../types';
import { ErrorPanel, formatInt, formatNumber, LoadingPanel, StatusText } from '../components/SharedUI';

interface RiverStationRow {
  station_id: string;
  station_name: string;
  river_name: string;
  basin_code: string;
  basin_name: string;
  latest_water_level_m: number | null;
  latest_discharge_cumecs: number | null;
  latest_date: string | null;
  alert_status: string;
  avg_water_level_m: number | null;
  max_water_level_m: number | null;
  min_water_level_m: number | null;
  avg_discharge_cumecs: number | null;
  max_discharge_cumecs: number | null;
  warning_level_m: number | null;
  danger_level_m: number | null;
  threshold_verified: boolean;
  missing_days: number;
  data_origin: string;
}

interface RiverResponse {
  filters: { basin: string; stationId: string | null; startDate: string; endDate: string };
  stations: RiverStationRow[];
  stationSeries: Array<{
    full_date: string;
    water_level: number | null;
    max_water_level: number | null;
    min_water_level: number | null;
    discharge: number | null;
    warning_level_m: number | null;
    danger_level_m: number | null;
    observation_count: number;
    alert_status: string;
  }>;
}

export function RiverMonitoringView({ basins }: { basins: BasinOption[] }) {
  const [basin, setBasin] = useState('CAUVERY');
  const [stationId, setStationId] = useState<string>('');
  const [startDate, setStartDate] = useState('2025-09-01');
  const [endDate, setEndDate] = useState('2025-12-31');
  const [data, setData] = useState<RiverResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<RiverResponse>('/api/analytics/rivers', {
        basin,
        stationId: stationId || undefined,
        startDate,
        endDate,
      });
      setData(res);
      if (!stationId && res.filters.stationId) {
        setStationId(res.filters.stationId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load river monitoring data.');
    } finally {
      setLoading(false);
    }
  }, [basin, stationId, startDate, endDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const activeStation = data?.stations.find((s) => s.station_id === (data.filters.stationId || stationId)) || data?.stations[0];

  return (
    <div className="space-y-6">
      {/* Controls */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-wrap items-end gap-4">
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">River Basin</label>
          <select
            value={basin}
            onChange={(e) => {
              setBasin(e.target.value);
              setStationId('');
            }}
            className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
          >
            <option value="ALL">All Monitored Basins</option>
            {basins.map((b) => (
              <option key={b.basin_code} value={b.basin_code}>
                {b.basin_name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">Gauge Station</label>
          <select
            value={activeStation?.station_id || ''}
            onChange={(e) => setStationId(e.target.value)}
            className="px-3 py-2 text-xs font-medium bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md min-w-[220px]"
          >
            {(data?.stations || []).map((s) => (
              <option key={s.station_id} value={s.station_id}>
                {s.station_name} — {s.river_name} ({s.station_id})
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

      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadData} />}

      {!loading && !error && data && (
        <>
          {/* Station Hydrograph Chart */}
          {activeStation && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
              <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                    {activeStation.station_name} ({activeStation.river_name} River)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Station ID: <span className="font-mono">{activeStation.station_id}</span>
                    <span className="mx-1.5">·</span>
                    Basin: {activeStation.basin_name}
                    <span className="mx-1.5">·</span>
                    Thresholds: {activeStation.threshold_verified ? 'Verified CWC Official' : 'Sample Illustrative (Unverified)'}
                    <span className="mx-1.5">·</span>
                    Origin: {activeStation.data_origin}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-5 text-xs font-mono tabular-nums">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Max: </span>
                    <strong className="text-slate-900 dark:text-slate-100">{formatNumber(activeStation.max_water_level_m, 2)} m</strong>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Min: </span>
                    <strong className="text-slate-900 dark:text-slate-100">{formatNumber(activeStation.min_water_level_m, 2)} m</strong>
                  </div>
                  <div>
                    <span className="text-amber-600 dark:text-amber-400">Warn: </span>
                    <strong>{formatNumber(activeStation.warning_level_m, 2)} m</strong>
                  </div>
                  <div>
                    <span className="text-red-600 dark:text-red-400">Danger: </span>
                    <strong>{formatNumber(activeStation.danger_level_m, 2)} m</strong>
                  </div>
                </div>
              </div>

              <div className="h-[340px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={data.stationSeries} margin={{ top: 10, right: 20, left: 4, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                    <XAxis dataKey="full_date" tick={{ fontSize: 11, fill: '#64748b' }} minTickGap={22} />
                    <YAxis
                      yAxisId="stage"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      label={{ value: 'Water Level (m)', angle: -90, position: 'insideLeft', style: { fontSize: 11, fill: '#0284c7' } }}
                    />
                    <YAxis
                      yAxisId="flow"
                      orientation="right"
                      domain={['auto', 'auto']}
                      tick={{ fontSize: 11, fill: '#64748b' }}
                      label={{ value: 'Discharge (m³/s)', angle: 90, position: 'insideRight', style: { fontSize: 11, fill: '#0d9488' } }}
                    />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', borderRadius: '6px', fontSize: '12px', color: '#f8fafc' }}
                    />
                    <Legend wrapperStyle={{ fontSize: '12px' }} />
                    {activeStation.warning_level_m !== null && (
                      <ReferenceLine
                        yAxisId="stage"
                        y={activeStation.warning_level_m}
                        stroke="#d97706"
                        strokeDasharray="5 4"
                        label={{ value: `Warning (${activeStation.warning_level_m} m)`, position: 'insideTopRight', fill: '#d97706', fontSize: 11 }}
                      />
                    )}
                    {activeStation.danger_level_m !== null && (
                      <ReferenceLine
                        yAxisId="stage"
                        y={activeStation.danger_level_m}
                        stroke="#dc2626"
                        strokeDasharray="4 4"
                        label={{ value: `Danger (${activeStation.danger_level_m} m)`, position: 'insideBottomRight', fill: '#dc2626', fontSize: 11 }}
                      />
                    )}
                    <Line
                      yAxisId="stage"
                      type="monotone"
                      dataKey="water_level"
                      name="Daily Water Level (m)"
                      stroke="#0284c7"
                      strokeWidth={2.2}
                      dot={false}
                      connectNulls={false}
                    />
                    <Line
                      yAxisId="flow"
                      type="monotone"
                      dataKey="discharge"
                      name="Observed Discharge (m³/s)"
                      stroke="#0d9488"
                      strokeWidth={1.6}
                      strokeDasharray="3 2"
                      dot={false}
                      connectNulls={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-3">
                Gaps in lines correspond to missing gauge observations preserved as SQL NULL (never zero-filled). Discharge is plotted strictly when observed separately from stage.
              </p>
            </div>
          )}

          {/* Station Summary Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                CWC / India-WRIS Monitored River Gauge Stations
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Select any station row to inspect its stage & discharge hydrograph above
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-5">Station</th>
                    <th className="py-3 px-3">River · Basin</th>
                    <th className="py-3 px-3 text-right">Latest (m)</th>
                    <th className="py-3 px-3 text-right">Max / Min (m)</th>
                    <th className="py-3 px-3 text-right">Warning / Danger (m)</th>
                    <th className="py-3 px-3 text-right">Max Flow (m³/s)</th>
                    <th className="py-3 px-3 text-right">Missing</th>
                    <th className="py-3 px-5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {data.stations.map((s) => (
                    <tr
                      key={s.station_id}
                      onClick={() => setStationId(s.station_id)}
                      className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 cursor-pointer ${
                        activeStation?.station_id === s.station_id ? 'bg-sky-50/70 dark:bg-sky-950/30' : ''
                      }`}
                    >
                      <td className="py-3 px-5 font-medium text-slate-900 dark:text-slate-100">
                        {s.station_name}
                        <div className="text-[11px] font-mono text-slate-400">{s.station_id}</div>
                      </td>
                      <td className="py-3 px-3 text-slate-600 dark:text-slate-300">
                        {s.river_name} <span className="text-slate-400">·</span> {s.basin_code}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-400">
                        {formatNumber(s.latest_water_level_m, 2)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNumber(s.max_water_level_m, 2)} / {formatNumber(s.min_water_level_m, 2)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {formatNumber(s.warning_level_m, 1)} / {formatNumber(s.danger_level_m, 1)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-teal-700 dark:text-teal-400">
                        {formatNumber(s.max_discharge_cumecs, 1)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-500">
                        {formatInt(s.missing_days)} d
                      </td>
                      <td className="py-3 px-5 whitespace-nowrap">
                        <StatusText status={s.alert_status} />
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
