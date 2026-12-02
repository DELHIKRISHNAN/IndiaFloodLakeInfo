import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download } from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import { BasinOption, StationOption } from '../types';
import { formatBytes, formatInt } from '../components/SharedUI';

interface HecRasExportRecord {
  export_id: string;
  created_at: string;
  basin_code: string;
  station_id: string;
  start_date: string;
  end_date: string;
  export_format: string;
  reference_datum: string;
  included_series: string;
  file_name: string;
  file_size_bytes: number;
  validation_warnings: string;
}

export function HecRasExportView({
  basins,
  stations,
}: {
  basins: BasinOption[];
  stations: StationOption[];
}) {
  const [basinCode, setBasinCode] = useState('CAUVERY');
  const basinStations = stations.filter((s) => s.basin_code === basinCode);
  const [stationId, setStationId] = useState(basinStations[0]?.station_id || stations[0]?.station_id || '');
  const [startDate, setStartDate] = useState('2024-11-20');
  const [endDate, setEndDate] = useState('2024-12-15');
  const [includeWaterLevel, setIncludeWaterLevel] = useState(true);
  const [includeDischarge, setIncludeDischarge] = useState(true);
  const [includeRainfall, setIncludeRainfall] = useState(true);
  const [referenceDatum, setReferenceDatum] = useState('MSL (m)');
  const [exportFormat, setExportFormat] = useState<'HECRAS_DSS_CSV' | 'HECRAS_UNSTEADY_TEXT' | 'HECRAS_METADATA_JSON'>('HECRAS_DSS_CSV');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    exportId: string;
    fileName: string;
    fileSizeBytes: number;
    recordCount: number;
    warnings: string[];
    previewText: string;
  } | null>(null);
  const [history, setHistory] = useState<HecRasExportRecord[]>([]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiGet<{ exports: HecRasExportRecord[] }>('/api/hecras/exports');
      setHistory(res.exports || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    const first = stations.find((s) => s.basin_code === basinCode);
    if (first && !stations.some((s) => s.basin_code === basinCode && s.station_id === stationId)) {
      setStationId(first.station_id);
    }
  }, [basinCode, stations, stationId]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const res = await apiPost<{
        exportId: string;
        fileName: string;
        fileSizeBytes: number;
        recordCount: number;
        warnings: string[];
        previewText: string;
      }>('/api/hecras/export', {
        basinCode,
        stationId,
        startDate,
        endDate,
        includeWaterLevel,
        includeDischarge,
        includeRainfall,
        referenceDatum,
        exportFormat,
      });
      setResult(res);
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'HEC-RAS export generation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Hydraulic Boundary Guardrail Notice */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          HEC-RAS Hydraulic Model Export Module
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
          Prepares validated SI-unit boundary condition time series for HEC-RAS (v6.x) unsteady flow and 2D rain-on-grid studies. IndiaFloodLake strictly distinguishes gauge water levels (<span className="font-mono">Stage Hydrograph, m</span>) from measured river discharge (<span className="font-mono">Flow Hydrograph, m³/s</span>), verifies vertical reference datums, and flags meteorological rainfall hyetographs so they are never misapplied as direct 1D channel inflow boundaries.
        </p>
      </div>

      {/* Export Configurator Form */}
      <form
        onSubmit={handleGenerate}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">River Basin</label>
            <select
              value={basinCode}
              onChange={(e) => setBasinCode(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            >
              {basins.map((b) => (
                <option key={b.basin_code} value={b.basin_code}>
                  {b.basin_name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Gauge Station</label>
            <select
              value={stationId}
              onChange={(e) => setStationId(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            >
              {basinStations.map((s) => (
                <option key={s.station_id} value={s.station_id}>
                  {s.station_name} ({s.station_id})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">Start Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              required
              className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">End Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              required
              className="w-full px-3 py-2 text-xs font-mono tabular-nums bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
              Hydrological Time Series to Export
            </label>
            <div className="space-y-2 text-xs text-slate-700 dark:text-slate-300">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={includeWaterLevel} onChange={(e) => setIncludeWaterLevel(e.target.checked)} className="accent-sky-700" />
                <span>Water-Level Stage Hydrograph (m) — Downstream or Internal Stage Boundary</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={includeDischarge} onChange={(e) => setIncludeDischarge(e.target.checked)} className="accent-sky-700" />
                <span>Verified Discharge Flow Hydrograph (m³/s) — Only exported where separately observed</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={includeRainfall} onChange={(e) => setIncludeRainfall(e.target.checked)} className="accent-teal-600" />
                <span>Basin Rainfall Hyetograph (mm/day) — For 2D Rain-on-Grid or HEC-HMS routing only</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Vertical Reference Datum
              </label>
              <select
                value={referenceDatum}
                onChange={(e) => setReferenceDatum(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
              >
                <option value="MSL (m)">Mean Sea Level — MSL (m)</option>
                <option value="GTS India (m)">Great Trigonometrical Survey — GTS (m)</option>
                <option value="Local Gauge Zero (m)">Local Gauge Zero (m)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                HEC-RAS Output Format
              </label>
              <select
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as 'HECRAS_DSS_CSV' | 'HECRAS_UNSTEADY_TEXT' | 'HECRAS_METADATA_JSON')}
                className="w-full px-3 py-2 text-xs bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md"
              >
                <option value="HECRAS_DSS_CSV">HEC-DSSVue Import CSV (.csv)</option>
                <option value="HECRAS_UNSTEADY_TEXT">HEC-RAS Unsteady Flow Boundary (.u01.txt)</option>
                <option value="HECRAS_METADATA_JSON">Validated Hydraulic Package (.json)</option>
              </select>
            </div>
          </div>
        </div>

        {error && (
          <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md p-3.5">
            {error}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {submitting ? 'Validating & Generating...' : 'Validate & Generate HEC-RAS Export'}
          </button>
        </div>
      </form>

      {/* Generated Export Result + Warnings + Preview */}
      {result && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Export Ready — <span className="font-mono">{result.fileName}</span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono tabular-nums">
                {formatInt(result.recordCount)} daily time steps · {formatBytes(result.fileSizeBytes)}
              </p>
            </div>
            <a
              href={`/api/hecras/download/${encodeURIComponent(result.fileName)}`}
              download
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Download Export File
            </a>
          </div>

          {result.warnings.length > 0 && (
            <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-md p-4 space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                Hydraulic Engineering Validation Notices
              </div>
              {result.warnings.map((w, idx) => (
                <p key={idx} className="text-xs text-amber-800 dark:text-amber-200/90">
                  {w}
                </p>
              ))}
            </div>
          )}

          <div>
            <div className="text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">File Preview (First 28 Lines)</div>
            <pre className="p-4 bg-slate-950 text-slate-200 text-[11px] font-mono rounded-md overflow-x-auto max-h-72">
              {result.previewText}
            </pre>
          </div>
        </div>
      )}

      {/* Export History */}
      {history.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-6 py-3.5 border-b border-slate-200 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Generated HEC-RAS Export Archive</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                  <th className="py-2.5 px-5">Export ID</th>
                  <th className="py-2.5 px-3">Basin · Station</th>
                  <th className="py-2.5 px-3">Window</th>
                  <th className="py-2.5 px-3">Format · Datum</th>
                  <th className="py-2.5 px-3 text-right">Size</th>
                  <th className="py-2.5 px-5 text-right">File</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {history.map((ex) => (
                  <tr key={ex.export_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 px-5 font-mono">{ex.export_id}</td>
                    <td className="py-2.5 px-3">{ex.basin_code} · <span className="font-mono">{ex.station_id}</span></td>
                    <td className="py-2.5 px-3 font-mono tabular-nums">{ex.start_date} → {ex.end_date}</td>
                    <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400">{ex.export_format} · {ex.reference_datum}</td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatBytes(ex.file_size_bytes)}</td>
                    <td className="py-2.5 px-5 text-right">
                      <a
                        href={`/api/hecras/download/${encodeURIComponent(ex.file_name)}`}
                        download
                        className="text-sky-700 dark:text-sky-400 font-medium hover:underline whitespace-nowrap"
                      >
                        Download
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
