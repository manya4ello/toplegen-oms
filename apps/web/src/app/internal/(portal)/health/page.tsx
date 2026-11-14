import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { HealthDisplay } from './health-display';

export async function generateMetadata() {
  return { title: 'System Health | Toplegen Internal' };
}

interface AdminHealth {
  status: 'ok';
  timestamp: string;
  tenantCount: number;
  activeUserCount: number;
  recentAuditCount: number;
  dbStatus: 'ok' | 'degraded';
}

export default async function InternalHealthPage() {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  let health: AdminHealth | null = null;
  let fetchError: string | null = null;
  try {
    health = await apiFetch<AdminHealth>('/admin/health', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (err) {
    fetchError = err instanceof Error ? err.message : 'Failed to fetch health data';
  }

  return (
    <main className="p-8">
      {/* Page header */}
      <div className="mb-8">
        <p className="mb-1 font-mono text-[10px] uppercase tracking-[0.22em] text-slate-400">
          System
        </p>
        <h1 className="text-2xl font-semibold text-slate-950 dark:text-slate-50">
          System Health
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Live platform status — refreshes every 30 seconds
        </p>
      </div>

      <HealthDisplay initialHealth={health} initialError={fetchError} />
    </main>
  );
}
