// FEAT-091 — Internal Operations dashboard (triage layout).
// Server component: pulls one aggregator payload from the API and dispatches
// to focused client components. Auto-refreshes every 30s.

import { redirect } from 'next/navigation';
import { getInternalSessionToken } from '@/lib/session';
import { apiFetch } from '@/lib/api';
import { ActionStrip } from './dashboard/action-strip';
import { SystemBar } from './dashboard/system-bar';
import { KpiGrid } from './dashboard/kpi-grid';
import { LifecyclePulse } from './dashboard/lifecycle-pulse';
import { RecentAudit } from './dashboard/recent-audit';
import { AutoRefresh } from './dashboard/auto-refresh';
import type { TriageResponse } from './dashboard/types';

export async function generateMetadata() {
  return { title: 'Operations dashboard | Toplegen Internal' };
}

const FALLBACK: TriageResponse = {
  actions: { pendingApplications: 0, unassignedUrgentTickets: 0, trialExpiringIn7d: 0 },
  system: { dbStatus: 'degraded', dbP95Ms: null, lastDeployAt: null, uptimeSeconds: 0 },
  kpis: {
    tenants: { value: 0, delta: 0, deltaPct: null },
    activeUsers: { value: 0, delta: 0, deltaPct: null },
    audit24h: { value: 0, delta: 0, deltaPct: null },
    newApplications24h: { value: 0, delta: 0, deltaPct: null },
    openTickets: { value: 0, delta: 0, deltaPct: null },
  },
  storage: null,
  lifecyclePulse: [],
  recentAudit: [],
};

export default async function InternalDashboardPage() {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  let triage: TriageResponse = FALLBACK;
  try {
    triage = await apiFetch<TriageResponse>('/admin/dashboard/triage', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
  } catch {
    // Keep fallback (degraded). The SystemBar will render red and offer retry.
  }

  const calm =
    triage.actions.pendingApplications === 0 &&
    triage.actions.unassignedUrgentTickets === 0 &&
    triage.actions.trialExpiringIn7d === 0 &&
    triage.system.dbStatus === 'ok';

  const today = new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <main className="min-h-full px-7 py-6" style={{ background: 'var(--bg-canvas)' }}>
      <AutoRefresh />

      <header className="mb-5 flex items-end justify-between gap-4">
        <div>
          <p
            className="mb-1 font-mono text-[10px] uppercase"
            style={{ color: 'var(--text-3)', letterSpacing: '0.22em' }}
          >
            Toplegen HQ · Dashboard
          </p>
          <h1 className="text-[22px] font-semibold" style={{ letterSpacing: '-0.02em' }}>
            Operations dashboard
          </h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
            {calm ? 'All clear — nothing requires action.' : 'Snapshot of platform health and operator queues.'}{' '}
            <span className="font-mono text-xs" style={{ color: 'var(--text-4)' }}>
              {today}
            </span>
          </p>
        </div>
      </header>

      <ActionStrip actions={triage.actions} />
      <SystemBar system={triage.system} />
      <KpiGrid kpis={triage.kpis} storage={triage.storage} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[3fr_2fr]">
        <LifecyclePulse items={triage.lifecyclePulse} />
        <RecentAudit items={triage.recentAudit} />
      </div>
    </main>
  );
}
