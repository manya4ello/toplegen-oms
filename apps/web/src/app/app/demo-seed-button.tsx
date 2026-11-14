'use client';

import { useState, useEffect } from 'react';

interface DemoStatus {
  hasDemoData: boolean;
  hasRealData: boolean;
}

type Action = 'load' | 'clear';
type OpState = 'idle' | 'loading' | 'done' | 'error';

export function DemoSeedButton() {
  const [status, setStatus] = useState<DemoStatus | null>(null);
  const [opState, setOpState] = useState<OpState>('idle');
  const [action, setAction] = useState<Action>('load');

  useEffect(() => {
    fetch('/api/admin/seed', { credentials: 'include' })
      .then((r) => r.json() as Promise<DemoStatus>)
      .then(setStatus)
      .catch(() => setStatus({ hasDemoData: false, hasRealData: false }));
  }, []);

  async function handle(a: Action) {
    setAction(a);
    setOpState('loading');
    try {
      const res = await fetch('/api/admin/seed', {
        method: a === 'load' ? 'POST' : 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) throw new Error();
      setOpState('done');
      setTimeout(() => window.location.reload(), 800);
    } catch {
      setOpState('error');
      setTimeout(() => setOpState('idle'), 3000);
    }
  }

  // Still loading status — render nothing to avoid layout shift
  if (status === null) return null;

  // Demo removed and real data exists → hide permanently
  if (!status.hasDemoData && status.hasRealData) return null;

  if (opState === 'loading') {
    return (
      <span className="rounded-full border border-slate-200 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-400">
        {action === 'load' ? 'Loading demo data…' : 'Removing demo data…'}
      </span>
    );
  }

  if (opState === 'done') {
    return (
      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-medium text-emerald-700">
        Done — reloading…
      </span>
    );
  }

  if (opState === 'error') {
    return (
      <span className="rounded-full border border-rose-200 bg-rose-50 px-4 py-2 text-sm font-medium text-rose-700">
        Failed — try again
      </span>
    );
  }

  // Both demo and real data exist → show suggestion to clean up
  const showSuggestion = status.hasDemoData && status.hasRealData;

  return (
    <div className="flex flex-col items-end gap-2">
      {showSuggestion && (
        <p className="text-xs text-amber-600 font-medium">
          You have real data — ready to remove demo data?
        </p>
      )}
      <div className="flex items-center gap-2">
        {!status.hasDemoData && (
          <button
            onClick={() => handle('load')}
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
          >
            Load demo data
          </button>
        )}
        {status.hasDemoData && (
          <button
            onClick={() => {
              if (confirm('Remove all demo data? This cannot be undone.')) {
                void handle('clear');
              }
            }}
            className={`rounded-full border px-4 py-2 text-sm font-medium transition ${
              showSuggestion
                ? 'border-amber-400 bg-amber-50 text-amber-700 hover:border-amber-600 hover:bg-amber-100'
                : 'border-rose-200 bg-white text-rose-600 hover:border-rose-500 hover:bg-rose-50 hover:text-rose-700'
            }`}
          >
            {showSuggestion ? '✓ Remove demo data' : 'Remove demo data'}
          </button>
        )}
      </div>
    </div>
  );
}
