import React, { useState } from 'react';
import { Lock, RotateCcw, ShieldCheck } from 'lucide-react';
import { apiPost } from '../lib/api';
import { AuthStatus } from '../types';

export function SettingsView({
  authStatus,
  onRequestAuth,
  onSignOut,
  onResetComplete,
}: {
  authStatus: AuthStatus;
  onRequestAuth: () => void;
  onSignOut: () => void;
  onResetComplete: () => void;
}) {
  const [resetting, setResetting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleResetSample = async () => {
    if (!authStatus.authenticated) {
      onRequestAuth();
      return;
    }
    setResetting(true);
    setMessage(null);
    setError(null);
    try {
      const res = await apiPost<{ rainfallRows: number; riverRows: number }>('/api/admin/reset-sample');
      setMessage(
        `Lakehouse reset to clean baseline SAMPLE_SEED dataset (${res.rainfallRows.toLocaleString()} rainfall rows, ${res.riverRows.toLocaleString()} river gauge rows) and Gold Parquet layers rebuilt.`
      );
      onResetComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed.');
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Administrator Access Control */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Administrator Access & Security Controls
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              Privileged actions (DuckDB read-only SQL execution, medallion DAG triggers, and dataset reset) require an authenticated administrator session token stored strictly in memory.
            </p>
          </div>
          <ShieldCheck className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Passcode Source</div>
            <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
              {authStatus.envConfigured
                ? 'Server Environment (ADMIN_PASSCODE)'
                : authStatus.adminClaimed
                ? 'First-Run Admin Claim (scrypt hash)'
                : 'Unclaimed — Setup Required'}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Current Session</div>
            <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
              {authStatus.authenticated ? 'Authenticated Administrator' : 'Read-Only Analyst'}
            </div>
          </div>
          <div className="flex items-center sm:justify-end">
            {authStatus.authenticated ? (
              <button
                onClick={onSignOut}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                Sign Out
              </button>
            ) : (
              <button
                onClick={onRequestAuth}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-md cursor-pointer whitespace-nowrap"
              >
                <Lock className="w-3.5 h-3.5" />
                {authStatus.setupRequired ? 'Complete Admin Setup' : 'Sign In as Admin'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Real Official Data Acquisition Guide */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-4">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Replacing Sample Seed Data with Genuine IMD & CWC / India-WRIS Datasets
        </h3>
        <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          <p>
            <strong className="text-slate-900 dark:text-slate-100">1. IMD Gridded Daily Rainfall (mausam.imd.gov.in):</strong>{' '}
            Download official 0.25° × 0.25° daily gridded rainfall files from IMD Pune Climate Data Service Portal (<span className="font-mono">imdpune.gov.in</span> / <span className="font-mono">mausam.imd.gov.in</span>) in NetCDF (<span className="font-mono">.nc</span>) or converted CSV / Parquet format. Upload directly in the <em>Data Ingestion</em> tab. Records are tagged <span className="font-mono">USER_UPLOADED_IMD</span>.
          </p>
          <p>
            <strong className="text-slate-900 dark:text-slate-100">2. CWC / India-WRIS River Gauges (indiawris.gov.in):</strong>{' '}
            Export daily or hourly river water-level and discharge station tables from the India-WRIS Hydrological Observation portal or CWC Flood Forecasting portal (<span className="font-mono">ffs.india-water.gov.in</span>) as CSV. Map columns to the downloadable CWC template and ingest idempotently; records are tagged <span className="font-mono">USER_UPLOADED_CWC</span>.
          </p>
          <p>
            <strong className="text-slate-900 dark:text-slate-100">3. Python / FastAPI / dbt / Apache Airflow Stack:</strong>{' '}
            This repository also ships complete production modules under <span className="font-mono">backend/python/</span>, <span className="font-mono">dbt/</span>, <span className="font-mono">airflow/dags/</span>, <span className="font-mono">Dockerfile</span>, and <span className="font-mono">docker-compose.yml</span> for standalone Docker & Airflow deployment.
          </p>
        </div>
      </div>

      {/* Dataset Administration */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Reset Lakehouse to Clean Sample Baseline
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Clears all Bronze, Silver, Gold, and Star Schema tables and re-seeds the clearly-labelled Tamil Nadu & Indian river basin <span className="font-mono">SAMPLE_SEED</span> dataset.
            </p>
          </div>
          <button
            onClick={handleResetSample}
            disabled={resetting}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-red-700 dark:text-red-300 border border-red-300 dark:border-red-800 rounded-md hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${resetting ? 'animate-spin' : ''}`} />
            {resetting ? 'Resetting...' : 'Reset Sample Dataset'}
          </button>
        </div>

        {message && (
          <div className="text-xs text-teal-800 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/40 border border-teal-200 dark:border-teal-900 rounded-md p-3">
            {message}
          </div>
        )}
        {error && (
          <div className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md p-3">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
