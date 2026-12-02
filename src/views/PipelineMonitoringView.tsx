import React, { useCallback, useEffect, useState } from 'react';
import { Lock, Play } from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import { AuthStatus } from '../types';
import { ErrorPanel, formatInt, LoadingPanel, StatusText } from '../components/SharedUI';

interface DagSpec {
  taskId: string;
  label: string;
  order: number;
  description: string;
}

interface PipelineRun {
  run_id: string;
  dag_id: string;
  trigger_type: string;
  status: string;
  started_at: string;
  completed_at: string | null;
  duration_ms: number;
  summary: string;
}

interface TaskLog {
  log_id: string;
  run_id: string;
  task_id: string;
  task_order: number;
  status: string;
  attempt: number;
  started_at: string;
  completed_at: string | null;
  duration_ms: number;
  rows_processed: number;
  message: string;
}

interface PipelineStatusResponse {
  dagSpec: DagSpec[];
  runs: PipelineRun[];
  latestTasks: TaskLog[];
}

export function PipelineMonitoringView({
  authStatus,
  onRequestAuth,
  onPipelineComplete,
}: {
  authStatus: AuthStatus;
  onRequestAuth: () => void;
  onPipelineComplete: () => void;
}) {
  const [data, setData] = useState<PipelineStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiGet<PipelineStatusResponse>('/api/pipeline/status'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load pipeline status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleTriggerRun = async () => {
    if (!authStatus.authenticated) {
      onRequestAuth();
      return;
    }
    setTriggering(true);
    setError(null);
    try {
      await apiPost('/api/pipeline/trigger');
      await loadData();
      onPipelineComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to trigger medallion pipeline.');
    } finally {
      setTriggering(false);
    }
  };

  const taskLogById = new Map((data?.latestTasks || []).map((t) => [t.task_id, t]));

  return (
    <div className="space-y-6">
      {/* Header Action Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Medallion Workflow Orchestration (<span className="font-mono text-sm">indiafloodlake_medallion_dag</span>)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Executes the 8-stage Airflow-aligned DAG: IMD & CWC verification → Bronze validation → Silver cleaning → Data Quality → Gold Parquet materialization → Warehouse & Dashboard refresh. Automated external scraping is disabled until official IMD/CWC credentials are configured.
          </p>
        </div>
        <button
          onClick={handleTriggerRun}
          disabled={triggering}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap cursor-pointer"
        >
          {authStatus.authenticated ? <Play className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
          {triggering ? 'Executing DAG...' : authStatus.authenticated ? 'Trigger Pipeline Run' : 'Sign In to Trigger DAG'}
        </button>
      </div>

      {loading && <LoadingPanel />}
      {!loading && error && <ErrorPanel message={error} onRetry={loadData} />}

      {!loading && !error && data && (
        <>
          {/* 8-Stage DAG Step Grid */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-5">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Latest DAG Execution Graph
              </h3>
              {data.runs[0] && (
                <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  Run {data.runs[0].run_id} · {data.runs[0].duration_ms} ms
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              {data.dagSpec.map((stage) => {
                const log = taskLogById.get(stage.taskId);
                return (
                  <div
                    key={stage.taskId}
                    className="border border-slate-200 dark:border-slate-800 rounded-md p-4 bg-slate-50/50 dark:bg-slate-950/50"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-slate-500">0{stage.order}</span>
                      <StatusText status={log?.status || 'PENDING'} />
                    </div>
                    <div className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {stage.label}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {log?.message || stage.description}
                    </p>
                    {log && (
                      <div className="mt-2.5 pt-2 border-t border-slate-200/70 dark:border-slate-800 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                        <span>{log.duration_ms} ms</span>
                        <span>{formatInt(log.rows_processed)} items</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Pipeline Run History Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Pipeline Execution History
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-5">Run ID</th>
                    <th className="py-2.5 px-3">Trigger</th>
                    <th className="py-2.5 px-3">Started At</th>
                    <th className="py-2.5 px-3 text-right">Duration</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-5">Execution Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.runs.map((r) => (
                    <tr key={r.run_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-5 font-mono font-medium text-slate-900 dark:text-slate-100">{r.run_id}</td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{r.trigger_type}</td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-400">{r.started_at}</td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">{r.duration_ms} ms</td>
                      <td className="py-2.5 px-3">
                        <StatusText status={r.status} />
                      </td>
                      <td className="py-2.5 px-5 text-slate-600 dark:text-slate-300">{r.summary}</td>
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
