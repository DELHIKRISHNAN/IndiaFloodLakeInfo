import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import { ErrorPanel, formatInt, LoadingPanel, MetricTile, StatusText } from '../components/SharedUI';

interface QualityCheck {
  check_id: string;
  run_timestamp: string;
  layer: string;
  dataset_name: string;
  check_category: string;
  check_name: string;
  severity: string;
  status: string;
  records_checked: number;
  issues_found: number;
  details: string;
}

interface QualityResponse {
  checks: QualityCheck[];
  missingSamples: Array<{
    dataset: string;
    obs_date: string;
    location: string;
    basin_code: string;
    source_quality_flag: string;
    data_origin: string;
  }>;
  duplicateSamples: Array<{
    obs_date: string;
    latitude: number;
    longitude: number;
    district: string;
    basin: string;
    occurrences: number;
  }>;
  summary: {
    totalChecks: number;
    passed: number;
    warnings: number;
    failed: number;
    lastRun: string | null;
  };
}

export function DataQualityView() {
  const [data, setData] = useState<QualityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiGet<QualityResponse>('/api/quality/report'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load quality report.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunAudit = async () => {
    setRunning(true);
    try {
      await apiPost('/api/quality/run');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run quality checks.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Lakehouse Data Quality & Integrity Monitoring
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Automated checks for missing values (strictly preserved as SQL NULL, never replaced with 0), duplicates, geospatial bounds, dates, physical limits, stage jumps, and freshness.
          </p>
        </div>
        <button
          onClick={handleRunAudit}
          disabled={running}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${running ? 'animate-spin' : ''}`} />
          {running ? 'Running Checks...' : 'Run Quality Audit'}
        </button>
      </div>

      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadData} />}

      {!loading && !error && data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricTile label="Total Active Rules" value={formatInt(data.summary.totalChecks)} subtext={`Last audit: ${data.summary.lastRun || '—'}`} />
            <MetricTile label="Passed Checks" value={formatInt(data.summary.passed)} tone="teal" subtext="Within hydrological thresholds" />
            <MetricTile label="Warnings" value={formatInt(data.summary.warnings)} tone="amber" subtext="Review duplicates / unverified limits" />
            <MetricTile label="Critical Failures" value={formatInt(data.summary.failed)} tone={data.summary.failed > 0 ? 'red' : 'neutral'} subtext="Schema or coordinate violations" />
          </div>

          {/* Checks Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Validation Suite Results
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-5">Category & Rule</th>
                    <th className="py-2.5 px-3">Layer</th>
                    <th className="py-2.5 px-3 text-right">Checked</th>
                    <th className="py-2.5 px-3 text-right">Flagged</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-5">Diagnostic Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.checks.map((c) => (
                    <tr key={c.check_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-3 px-5">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{c.check_name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {c.check_category} · <span className="font-mono">{c.dataset_name}</span>
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap text-slate-600 dark:text-slate-300">{c.layer}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums">{formatInt(c.records_checked)}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums font-medium">{formatInt(c.issues_found)}</td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <StatusText status={c.status} />
                      </td>
                      <td className="py-3 px-5 text-slate-600 dark:text-slate-300 max-w-md">{c.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* NULL Preservation Audit + Bronze Duplicate Audit */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Preserved Missing Observations (SQL NULL Audit)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Recent Silver rainfall rows retained explicitly as NULL rather than zero-imputed
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                      <th className="py-2 px-4">Date</th>
                      <th className="py-2 px-3">District</th>
                      <th className="py-2 px-3">Basin</th>
                      <th className="py-2 px-4">Source Flag</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.missingSamples.map((m, idx) => (
                      <tr key={idx}>
                        <td className="py-2 px-4 font-mono tabular-nums">{m.obs_date}</td>
                        <td className="py-2 px-3">{m.location}</td>
                        <td className="py-2 px-3">{m.basin_code}</td>
                        <td className="py-2 px-4 font-mono text-[11px] text-slate-500">{m.source_quality_flag}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Bronze Deduplication Log
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Duplicate raw observations detected in Bronze and cleanly collapsed in Silver
                </p>
              </div>
              {data.duplicateSamples.length === 0 ? (
                <div className="p-6 text-xs text-slate-500">No duplicate records present in Bronze.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500">
                        <th className="py-2 px-4">Date</th>
                        <th className="py-2 px-3">Coords</th>
                        <th className="py-2 px-3">District</th>
                        <th className="py-2 px-4 text-right">Raw Copies</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {data.duplicateSamples.map((d, idx) => (
                        <tr key={idx}>
                          <td className="py-2 px-4 font-mono tabular-nums">{d.obs_date}</td>
                          <td className="py-2 px-3 font-mono tabular-nums">
                            {Number(d.latitude).toFixed(2)}°N, {Number(d.longitude).toFixed(2)}°E
                          </td>
                          <td className="py-2 px-3">{d.district}</td>
                          <td className="py-2 px-4 text-right font-mono tabular-nums font-medium text-amber-700 dark:text-amber-400">
                            {d.occurrences}×
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
