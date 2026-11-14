'use client';

import { useState, useEffect, useCallback } from 'react';

interface AdminHealth {
  status: 'ok';
  timestamp: string;
  tenantCount: number;
  activeUserCount: number;
  recentAuditCount: number;
  dbStatus: 'ok' | 'degraded';
}

interface Props {
  initialHealth: AdminHealth | null;
  initialError: string | null;
}

async function fetchHealth(): Promise<AdminHealth> {
  const res = await fetch('/api/internal-proxy/admin/health', { cache: 'no-store' });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<AdminHealth>;
}

function DbBadge({ status }: { status: 'ok' | 'degraded' }) {
  return status === 'ok' ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-green-100 px-3 py-1 text-sm font-medium text-green-800">
      <span className="h-2 w-2 rounded-full bg-green-500" />
      OK
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-red-100 px-3 py-1 text-sm font-medium text-red-800">
      <span className="h-2 w-2 rounded-full bg-red-500" />
      Degraded
    </span>
  );
}

export function HealthDisplay({ initialHealth, initialError }: Props) {
  const [health, setHealth] = useState<AdminHealth | null>(initialHealth);
  const [error, setError] = useState<string | null>(initialError);
  const [lastChecked, setLastChecked] = useState<Date>(() => new Date());
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const data = await fetchHealth();
      setHealth(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch health data');
    } finally {
      setRefreshing(false);
      setLastChecked(new Date());
    }
  }, []);

  // Auto-refresh every 30 seconds
  useEffect(() => {
    const id = setInterval(() => {
      void refresh();
    }, 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  if (error && !health) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6">
        <p className="text-sm font-medium text-red-700">{error}</p>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="mt-4 rounded-full border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:opacity-50"
        >
          {refreshing ? 'Retrying…' : 'Retry'}
        </button>
      </div>
    );
  }

  return (
    <div className="grid gap-6">
      {/* Status bar */}
      <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-6 py-4 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ${
              health?.status === 'ok'
                ? 'bg-green-100 text-green-800'
                : 'bg-red-100 text-red-800'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                health?.status === 'ok' ? 'bg-green-500' : 'bg-red-500'
              }`}
            />
            {health?.status === 'ok' ? 'All Systems Operational' : 'System Issue Detected'}
          </span>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-400">
          <span>
            Last checked:{' '}
            <span className="font-medium text-slate-600">
              {lastChecked.toLocaleTimeString('en-GB')}
            </span>
          </span>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={refreshing}
            className="rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-400 hover:text-slate-900 disabled:opacity-50"
          >
            {refreshing ? 'Refreshing…' : 'Refresh now'}
          </button>
        </div>
      </div>

      {/* Metric cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: 'Database',
            value: health ? <DbBadge status={health.dbStatus} /> : '—',
          },
          {
            label: 'Active Tenants',
            value: health?.tenantCount ?? '—',
          },
          {
            label: 'Active Users',
            value: health?.activeUserCount ?? '—',
          },
          {
            label: 'Audit Events (24h)',
            value: health?.recentAuditCount ?? '—',
          },
        ].map(({ label, value }) => (
          <div
            key={label}
            className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]"
          >
            <p className="mb-3 text-sm font-medium text-slate-500">{label}</p>
            <div className="text-2xl font-semibold text-slate-950">{value}</div>
          </div>
        ))}
      </div>

      {/* Timestamp */}
      {health && (
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <p className="mb-3 font-mono text-[10px] uppercase tracking-[0.22em] text-slate-400">
            Server Timestamp
          </p>
          <p className="font-mono text-sm text-slate-700">
            {new Date(health.timestamp).toLocaleString('en-GB', {
              weekday: 'short',
              year: 'numeric',
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
              timeZoneName: 'short',
            })}
          </p>
        </div>
      )}

      {/* Error banner when data is stale */}
      {error && health && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-800">
          Last refresh failed: {error}. Showing cached data.
        </div>
      )}
    </div>
  );
}
