'use client';

// FEAT-091 — system status strip: db health pill + p95 + last deploy + uptime.
// On `degraded`, the bar is red with two action buttons: "Retry checks"
// (POSTs to /admin/dashboard/retry-checks via the proxy) and "Page on-call"
// (stub for Phase 1.5 PagerDuty integration).

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { formatUptime } from './time-ago';
import type { TriageSystem } from './types';

interface Props {
  system: TriageSystem;
}

export function SystemBar({ system }: Props) {
  const degraded = system.dbStatus === 'degraded';
  const router = useRouter();
  const [retryPending, setRetryPending] = useState(false);
  const [, startTransition] = useTransition();

  function handleRetry() {
    // router.refresh() re-runs the server component, which calls /admin/dashboard/triage
    // again — getSystem() pings the DB on every call, so this is the equivalent of
    // POST /admin/dashboard/retry-checks. Spinner clears when the new render lands.
    setRetryPending(true);
    startTransition(() => {
      router.refresh();
      setTimeout(() => setRetryPending(false), 600);
    });
  }

  const containerStyle = degraded
    ? { background: '#fef2f2', border: '1px solid #fecaca' }
    : { background: 'var(--bg-surface)', border: '1px solid var(--border-1)' };

  return (
    <div
      className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-3.5 py-2.5 text-xs"
      style={containerStyle}
    >
      <span className="inline-flex items-center gap-1.5">
        <span
          aria-hidden
          className="inline-block h-2 w-2 rounded-full"
          style={{ background: degraded ? '#ef4444' : '#10b981' }}
        />
        <span className="font-semibold" style={{ color: degraded ? '#7f1d1d' : 'var(--text-1)' }}>
          Database {degraded ? 'degraded' : 'healthy'}
        </span>
        <span style={{ color: 'var(--text-3)' }}>
          · p95 {system.dbP95Ms == null ? '—' : `${system.dbP95Ms}ms`}
        </span>
      </span>

      <Divider />

      <span style={{ color: 'var(--text-2)' }}>
        Last deploy{' '}
        <strong className="font-semibold" style={{ color: 'var(--text-1)' }}>
          {system.lastDeployAt ? formatDeploy(system.lastDeployAt) : 'unknown'}
        </strong>
      </span>

      <Divider />

      <span style={{ color: 'var(--text-2)' }}>
        Uptime{' '}
        <strong className="font-semibold" style={{ color: 'var(--text-1)' }}>
          {formatUptime(system.uptimeSeconds)}
        </strong>
      </span>

      {degraded && (
        <span className="ms-auto inline-flex gap-1.5">
          <button
            type="button"
            onClick={handleRetry}
            disabled={retryPending}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition disabled:opacity-60"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)', color: 'var(--text-1)' }}
          >
            <svg width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <path d="M2.5 8a5.5 5.5 0 109.5-3.8" strokeLinecap="round" />
              <path d="M12 1.5v3h-3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {retryPending ? 'Checking…' : 'Retry checks'}
          </button>
          <button
            type="button"
            onClick={() => alert('Page on-call — wired up to PagerDuty in Phase 1.5')}
            className="inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold text-white transition"
            style={{ background: '#dc2626', borderColor: '#dc2626' }}
          >
            <svg width={12} height={12} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
              <path d="M8 1.5L14.5 13H1.5L8 1.5z" strokeLinejoin="round" />
              <path d="M8 6v3.5" strokeLinecap="round" />
            </svg>
            Page on-call
          </button>
        </span>
      )}
    </div>
  );
}

function Divider() {
  return (
    <span
      aria-hidden
      className="inline-block h-3.5 w-px"
      style={{ background: 'var(--border-1)' }}
    />
  );
}

function formatDeploy(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}
