import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { apiGet, apiUpload } from '../lib/api';
import { formatBytes, formatInt, StatusText } from '../components/SharedUI';

interface PreviewResponse {
  valid: boolean;
  fileName: string;
  fileFormat: string;
  fileSizeBytes: number;
  datasetType: 'RAINFALL_GRID' | 'RIVER_GAUGE';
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

interface IngestionRun {
  ingestion_id: string;
  source_system: string;
  dataset_type: string;
  file_name: string;
  file_format: string;
  file_size_bytes: number;
  data_origin: string;
  status: string;
  total_rows: number;
  accepted_rows: number;
  rejected_rows: number;
  duplicate_rows: number;
  missing_value_rows: number;
  started_at: string;
}

export function DataIngestionView({ onIngestionComplete }: { onIngestionComplete: () => void }) {
  const [datasetType, setDatasetType] = useState<'RAINFALL_GRID' | 'RIVER_GAUGE'>('RAINFALL_GRID');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [validating, setValidating] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<IngestionRun[]>([]);

  const loadHistory = useCallback(async () => {
    try {
      const res = await apiGet<{ runs: IngestionRun[] }>('/api/ingestion/history');
      setHistory(res.runs || []);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const handleValidatePreview = async () => {
    if (!selectedFile) return;
    setValidating(true);
    setError(null);
    setSuccessMsg(null);
    setPreview(null);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('datasetType', datasetType);
      const res = await apiUpload<PreviewResponse>('/api/ingestion/preview', fd);
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Validation failed.');
    } finally {
      setValidating(false);
    }
  };

  const handleExecuteIngestion = async () => {
    if (!selectedFile) return;
    setIngesting(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('datasetType', datasetType);
      const res = await apiUpload<{
        ingestionId: string;
        acceptedRows: number;
        rejectedRows: number;
        duplicateRows: number;
        missingValueRows: number;
      }>('/api/ingestion/execute', fd);
      setSuccessMsg(
        `Ingestion ${res.ingestionId} completed: ${res.acceptedRows} rows loaded idempotently across Bronze → Silver → Gold (${res.rejectedRows} rejected, ${res.duplicateRows} duplicates skipped, ${res.missingValueRows} missing values preserved as NULL).`
      );
      setSelectedFile(null);
      setPreview(null);
      await loadHistory();
      onIngestionComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ingestion execution failed.');
    } finally {
      setIngesting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Real Data Acquisition Notice */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          IMD & CWC / India-WRIS File-Based Ingestion Workflow
        </h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
          Official IMD gridded rainfall archives (<span className="font-mono">mausam.imd.gov.in</span> — NetCDF <span className="font-mono">.nc</span>, CSV, Parquet) and CWC / India-WRIS river gauge exports (<span className="font-mono">indiawris.gov.in</span> — CSV, Parquet) require authenticated portal download rather than unauthenticated open REST APIs. Upload downloaded files below to archive original raw files in Bronze, deduplicate & validate into Silver, and materialize Gold Parquet datasets idempotently.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
          <a
            href="/api/ingestion/template/RAINFALL_GRID"
            download
            className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-sky-700 dark:text-sky-400 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            Download IMD Rainfall CSV Template
          </a>
          <a
            href="/api/ingestion/template/RIVER_GAUGE"
            download
            className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-teal-700 dark:text-teal-400 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            Download CWC River Gauge CSV Template
          </a>
        </div>
      </div>

      {/* Upload & Validation Panel */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
            <button
              type="button"
              onClick={() => {
                setDatasetType('RAINFALL_GRID');
                setPreview(null);
              }}
              className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                datasetType === 'RAINFALL_GRID'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              IMD Gridded Rainfall (CSV / NetCDF / Parquet)
            </button>
            <button
              type="button"
              onClick={() => {
                setDatasetType('RIVER_GAUGE');
                setPreview(null);
              }}
              className={`px-3.5 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                datasetType === 'RIVER_GAUGE'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              CWC / India-WRIS River Gauge (CSV / Parquet)
            </button>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">Max file size: 25 MB</span>
        </div>

        <div className="border border-dashed border-slate-300 dark:border-slate-700 rounded-lg p-6 flex flex-col sm:flex-row items-center justify-between gap-4 bg-slate-50/60 dark:bg-slate-950/40">
          <div className="flex items-center gap-3 min-w-0">
            <FileSpreadsheet className="w-7 h-7 text-sky-700 dark:text-sky-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                {selectedFile ? selectedFile.name : 'Select an IMD or CWC dataset file'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {selectedFile
                  ? `${formatBytes(selectedFile.size)} · Ready for structure validation and dry-run preview`
                  : datasetType === 'RAINFALL_GRID'
                  ? 'Accepted: .csv, .nc (NetCDF v3 IMD grid), .parquet'
                  : 'Accepted: .csv, .parquet with station_id, station_name, river_name, latitude, longitude, timestamp, water_level_m'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <label className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap">
              Choose File
              <input
                type="file"
                accept={datasetType === 'RAINFALL_GRID' ? '.csv,.nc,.parquet' : '.csv,.parquet'}
                onChange={(e) => {
                  const file = e.target.files?.[0] || null;
                  setSelectedFile(file);
                  setPreview(null);
                  setError(null);
                  setSuccessMsg(null);
                }}
                className="hidden"
              />
            </label>
            <button
              type="button"
              disabled={!selectedFile || validating}
              onClick={handleValidatePreview}
              className="px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              {validating ? 'Validating...' : 'Validate & Preview'}
            </button>
          </div>
        </div>

        {error && (
          <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md p-3.5">
            {error}
          </div>
        )}

        {successMsg && (
          <div className="text-xs text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 rounded-md p-3.5 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Validation Preview */}
        {preview && (
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-5 py-4 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Pre-Ingestion Validation Summary — {preview.fileName} ({preview.fileFormat})
                </h3>
                <div className="mt-1 text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
                  Total: {formatInt(preview.totalRows)} · Valid: {formatInt(preview.validRows)} · Rejected: {formatInt(preview.rejectedRows)} · Duplicates: {formatInt(preview.duplicateRows)} · Missing (NULL): {formatInt(preview.missingValueRows)}
                </div>
              </div>
              <button
                type="button"
                disabled={!preview.valid || ingesting}
                onClick={handleExecuteIngestion}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                {ingesting ? 'Ingesting into Lakehouse...' : 'Execute Idempotent Ingestion'}
              </button>
            </div>

            {(preview.errors.length > 0 || preview.warnings.length > 0) && (
              <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 space-y-1.5 text-xs">
                {preview.errors.map((e, i) => (
                  <div key={i} className="text-red-700 dark:text-red-400">Error: {e}</div>
                ))}
                {preview.warnings.map((w, i) => (
                  <div key={i} className="text-amber-700 dark:text-amber-400">Notice: {w}</div>
                ))}
              </div>
            )}

            {preview.sampleRows.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-500">
                      {Object.keys(preview.sampleRows[0]).map((col) => (
                        <th key={col} className="py-2 px-4 font-mono font-medium">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {preview.sampleRows.map((row, idx) => (
                      <tr key={idx}>
                        {Object.values(row).map((val, cIdx) => (
                          <td key={cIdx} className="py-2 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {val === null ? <span className="text-slate-400 italic">NULL</span> : String(val)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Ingestion Run History */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Ingestion Execution History
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Full audit trail of Bronze raw archival, row counts, deduplication, and source origin
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-5">Ingestion ID</th>
                <th className="py-2.5 px-3">Source · Type</th>
                <th className="py-2.5 px-3">File Name</th>
                <th className="py-2.5 px-3">Origin</th>
                <th className="py-2.5 px-3 text-right">Accepted</th>
                <th className="py-2.5 px-3 text-right">Rejected</th>
                <th className="py-2.5 px-3 text-right">Dups</th>
                <th className="py-2.5 px-3 text-right">NULLs</th>
                <th className="py-2.5 px-5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {history.map((run) => (
                <tr key={run.ingestion_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-5 font-mono text-slate-900 dark:text-slate-100">{run.ingestion_id}</td>
                  <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                    {run.source_system} <span className="text-slate-400">·</span> {run.dataset_type}
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    {run.file_name} ({formatBytes(run.file_size_bytes)})
                  </td>
                  <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">{run.data_origin}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-teal-700 dark:text-teal-400">
                    {formatInt(run.accepted_rows)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-red-600 dark:text-red-400">
                    {formatInt(run.rejected_rows)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums">{formatInt(run.duplicate_rows)}</td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500">{formatInt(run.missing_value_rows)}</td>
                  <td className="py-2.5 px-5">
                    <StatusText status={run.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
