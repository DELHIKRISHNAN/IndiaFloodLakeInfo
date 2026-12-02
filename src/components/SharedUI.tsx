import React from 'react';
import { AlertCircle, Database, RefreshCw } from 'lucide-react';

export function formatNumber(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return Number(val).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function formatInt(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return Math.round(Number(val)).toLocaleString('en-IN');
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let n = bytes;
  while (n >= 1024 && idx < units.length - 1) {
    n /= 1024;
    idx++;
  }
  return `${n.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export function MetricTile({
  label,
  value,
  unit,
  subtext,
  tone = 'neutral',
}: {
  label: string;
  value: string;
  unit?: string;
  subtext?: string;
  tone?: 'neutral' | 'blue' | 'teal' | 'amber' | 'red';
}) {
  const valueTone =
    tone === 'blue'
      ? 'text-sky-700 dark:text-sky-400'
      : tone === 'teal'
      ? 'text-teal-700 dark:text-teal-400'
      : tone === 'amber'
      ? 'text-amber-700 dark:text-amber-400'
      : tone === 'red'
      ? 'text-red-700 dark:text-red-400'
      : 'text-slate-900 dark:text-slate-100';

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5">
      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className={`text-2xl font-semibold font-mono tabular-nums tracking-tight ${valueTone}`}>
          {value}
        </span>
        {unit && <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{unit}</span>}
      </div>
      {subtext && (
        <div className="mt-2 text-xs text-slate-500 dark:text-slate-400 truncate" title={subtext}>
          {subtext}
        </div>
      )}
    </div>
  );
}

export function DataOriginBanner({
  mode,
  realBatches,
  onGoToIngestion,
}: {
  mode?: string;
  realBatches?: number;
  onGoToIngestion?: () => void;
}) {
  const isSampleOnly = mode === 'SAMPLE_SEED_ONLY' || !realBatches;
  return (
    <div className="bg-slate-100/80 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex items-center gap-2.5 text-slate-700 dark:text-slate-300">
        <Database className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" />
        <span>
          {isSampleOnly ? (
            <>
              <strong className="font-semibold text-slate-900 dark:text-slate-100">Dataset Origin: Sample Seed (SAMPLE_SEED)</strong>
              <span className="mx-1.5 text-slate-400">·</span>
              Clearly-labelled sample Tamil Nadu & Indian river basin dataset for testing. Upload official IMD (.csv / .nc / .parquet) or India-WRIS / CWC CSV exports to replace or append real observations.
            </>
          ) : (
            <>
              <strong className="font-semibold text-teal-700 dark:text-teal-400">Dataset Origin: Verified User Uploads Active ({realBatches} batch{realBatches === 1 ? '' : 'es'})</strong>
              <span className="mx-1.5 text-slate-400">·</span>
              Real uploaded IMD / CWC datasets are merged with baseline warehouse records and tagged by origin in every table.
            </>
          )}
        </span>
      </div>
      {onGoToIngestion && (
        <button
          onClick={onGoToIngestion}
          className="text-sky-700 dark:text-sky-400 font-medium hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Open Data Ingestion
        </button>
      )}
    </div>
  );
}

export function StatusText({ status }: { status: string | null | undefined }) {
  const normalized = (status || 'UNKNOWN').toUpperCase();
  if (normalized === 'DANGER' || normalized === 'FAIL' || normalized === 'FAILED') {
    return <span className="font-medium text-red-700 dark:text-red-400">Danger / Failed</span>;
  }
  if (normalized === 'WARNING' || normalized === 'WARN') {
    return <span className="font-medium text-amber-700 dark:text-amber-400">Warning</span>;
  }
  if (normalized === 'NORMAL' || normalized === 'PASS' || normalized === 'SUCCESS' || normalized === 'COMPLETED') {
    return <span className="font-medium text-teal-700 dark:text-teal-400">{normalized === 'PASS' ? 'Pass' : normalized === 'NORMAL' ? 'Normal' : 'Completed'}</span>;
  }
  if (normalized === 'MISSING') {
    return <span className="font-medium text-slate-500 dark:text-slate-400">Missing (NULL)</span>;
  }
  return <span className="font-medium text-slate-600 dark:text-slate-300">{status}</span>;
}

export function LoadingPanel({ message = 'Querying DuckDB lakehouse...' }: { message?: string }) {
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-10 flex flex-col items-center justify-center gap-3 text-slate-500 dark:text-slate-400">
      <RefreshCw className="w-5 h-5 animate-spin text-sky-600 dark:text-sky-400" />
      <p className="text-sm">{message}</p>
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="bg-red-50/70 dark:bg-red-950/30 border border-red-200 dark:border-red-900/60 rounded-lg p-5 flex items-start justify-between gap-4">
      <div className="flex items-start gap-3">
        <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
        <div>
          <h4 className="text-sm font-semibold text-red-900 dark:text-red-200">Unable to load analytical view</h4>
          <p className="text-xs text-red-700 dark:text-red-300 mt-1">{message}</p>
        </div>
      </div>
      {onRetry && (
        <button
          onClick={onRetry}
          className="px-3 py-1.5 text-xs font-medium bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 rounded-md hover:bg-red-50 dark:hover:bg-red-950/50 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function EmptyPanel({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-10 text-center">
      <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h4>
      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 max-w-md mx-auto">{description}</p>
      {actionLabel && onAction && (
        <button
          onClick={onAction}
          className="mt-4 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-md transition-colors cursor-pointer whitespace-nowrap"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
