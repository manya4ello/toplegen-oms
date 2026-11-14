'use client';

import { useEffect, useState } from 'react';

interface StorageUsage {
  usedBytes: number;
  quotaBytes: number;
  usedPercent: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function barColor(percent: number): string {
  if (percent >= 95) return 'bg-red-500';
  if (percent >= 80) return 'bg-amber-500';
  return 'bg-emerald-500';
}

function textColor(percent: number): string {
  if (percent >= 95) return 'text-red-600 dark:text-red-400';
  if (percent >= 80) return 'text-amber-600 dark:text-amber-400';
  return 'text-emerald-600 dark:text-emerald-400';
}

export default function StorageSettingsPage() {
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    fetch('/api/proxy/storage/usage', { credentials: 'include' })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load storage usage');
        return res.json() as Promise<StorageUsage>;
      })
      .then(setUsage)
      .catch(() => setLoadFailed(true));
  }, []);

  if (!usage) {
    return (
      <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
        <section className="mx-auto grid max-w-xl gap-6">
          <header className="rounded-lg card-surface border p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Storage</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Storage Usage</h1>
          </header>
          {loadFailed ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-8 text-center dark:border-amber-800 dark:bg-amber-950/30">
              <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                Failed to load storage usage data.
              </p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-4 rounded-full border border-amber-300 bg-white px-5 py-2 text-sm font-medium text-amber-700 transition hover:bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/50"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="mx-auto pt-10 text-center text-sm text-text-3">Loading...</div>
          )}
        </section>
      </main>
    );
  }

  const percent = usage.usedPercent;
  const clampedPercent = Math.min(percent, 100);
  const isBlocked = percent >= 100;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-xl gap-6">

        {/* Header */}
        <header className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Storage</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Storage Usage</h1>
          <p className="mt-1 text-sm text-text-3">
            Monitor your file storage consumption across attachments, wiki documents, and uploaded images.
          </p>
        </header>

        {/* Usage card */}
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Usage</p>

          <div className="mt-4 flex items-baseline justify-between">
            <p className={`text-2xl font-semibold tabular-nums ${textColor(percent)}`}>
              {formatBytes(usage.usedBytes)}
            </p>
            <p className="text-sm text-text-3">
              of {formatBytes(usage.quotaBytes)}
            </p>
          </div>

          {/* Progress bar */}
          <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className={`h-full rounded-full transition-all duration-500 ${barColor(percent)}`}
              style={{ width: `${clampedPercent}%` }}
            />
          </div>

          <p className={`mt-2 text-sm font-medium tabular-nums ${textColor(percent)}`}>
            {percent.toFixed(1)}% used
          </p>
        </article>

        {/* Blocked warning */}
        {isBlocked && (
          <article className="rounded-lg border border-red-200 bg-red-50 p-6 dark:border-red-800 dark:bg-red-950/30">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-red-500">Limit Reached</p>
            <p className="mt-2 text-sm font-medium text-red-700 dark:text-red-300">
              External file uploads are blocked. Delete unused files to free up space, or contact support to increase your storage quota.
            </p>
          </article>
        )}

        {/* Info card */}
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">How it works</p>
          <ul className="mt-3 grid gap-2 text-sm text-slate-600 dark:text-slate-400">
            <li>File uploads (attachments, wiki docs, images) count toward your quota.</li>
            <li>System-generated documents (PDFs, invoices) do not count.</li>
            <li>At 90% usage a warning alert is sent to your admin.</li>
            <li>At 100% external file uploads are blocked until space is freed.</li>
          </ul>
        </article>

      </section>
    </main>
  );
}
