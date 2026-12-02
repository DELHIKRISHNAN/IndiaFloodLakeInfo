import React, { useState } from 'react';
import { Lock, ShieldCheck, X } from 'lucide-react';
import { apiPost, setAdminToken } from '../lib/api';
import { AuthStatus } from '../types';

export function AdminAuthModal({
  open,
  authStatus,
  onClose,
  onAuthenticated,
}: {
  open: boolean;
  authStatus: AuthStatus;
  onClose: () => void;
  onAuthenticated: () => void;
}) {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const isSetup = authStatus.setupRequired;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isSetup) {
      if (passcode.trim().length < 8) {
        setError('Administrator passcode must be at least 8 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = isSetup ? '/api/auth/setup' : '/api/auth/login';
      const res = await apiPost<{ token: string; expiresAt: number }>(endpoint, { passcode });
      setAdminToken(res.token);
      setPasscode('');
      setConfirmPasscode('');
      onAuthenticated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg max-w-md w-full p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            {isSetup ? (
              <ShieldCheck className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" />
            ) : (
              <Lock className="w-5 h-5 text-sky-700 dark:text-sky-400 shrink-0" />
            )}
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {isSetup ? 'First-Run Admin Setup' : 'Administrator Sign In'}
            </h3>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          {isSetup
            ? 'Set an administrator passcode to unlock read-only DuckDB SQL execution, pipeline orchestration triggers, and dataset administration. Your passcode is salted and hashed with scrypt on the server.'
            : 'Authenticate to execute read-only DuckDB SQL queries, trigger medallion pipeline runs, or administer warehouse datasets. Session tokens are stored strictly in memory.'}
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              {isSetup ? 'New Administrator Passcode (min 8 chars)' : 'Administrator Passcode'}
            </label>
            <input
              type="password"
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              autoFocus
              required
              placeholder="Enter passcode"
              className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
            />
          </div>

          {isSetup && (
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Confirm Passcode
              </label>
              <input
                type="password"
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                required
                placeholder="Re-enter passcode"
                className="w-full px-3 py-2 text-sm bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
              />
            </div>
          )}

          {error && (
            <div className="text-xs text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-md px-3 py-2">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 disabled:opacity-50 rounded-md transition-colors cursor-pointer whitespace-nowrap"
            >
              {submitting ? 'Verifying...' : isSetup ? 'Save Admin Passcode' : 'Sign In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
