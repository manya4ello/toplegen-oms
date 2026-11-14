import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import type { SecurityIncidentDto } from './types';
import { IncidentsList } from './incidents-list';
import { IncidentCreateForm } from './incident-create-form';

export const metadata = { title: 'Security Incidents | Toplegen' };

export default async function SecurityIncidentsPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  let items: SecurityIncidentDto[] = [];
  try {
    const data = await apiFetch<{ items: SecurityIncidentDto[] }>(
      '/security/incidents',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    items = data.items ?? [];
  } catch {
    // Render empty state on fetch failure
  }

  const open = items.filter((i) => i.status === 'open').length;
  const critical = items.filter((i) => i.severity === 'critical' && i.status === 'open').length;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">
        {/* Header */}
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div className="space-y-2">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
              Compliance · Security
            </p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em]">
              Security Incidents
            </h1>
            <p className="text-sm leading-6 text-slate-600">
              Track, contain and report security incidents. GDPR Art. 33 requires
              notifying the supervisory authority within 72 hours of detection.
            </p>
          </div>
          <div className="flex flex-col items-end gap-3">
            <div className="flex gap-2">
              {critical > 0 && (
                <span className="rounded-full bg-rose-100 px-3 py-1.5 text-sm font-semibold text-rose-700">
                  {critical} critical
                </span>
              )}
              {open > 0 && (
                <span className="rounded-full bg-blue-100 px-3 py-1.5 text-sm font-semibold text-blue-700">
                  {open} open
                </span>
              )}
              {open === 0 && (
                <span className="rounded-full bg-emerald-100 px-3 py-1.5 text-sm font-medium text-emerald-700">
                  All clear
                </span>
              )}
            </div>
          </div>
        </header>

        {/* Create form */}
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <p className="mb-4 font-mono text-xs uppercase tracking-[0.22em] text-slate-400">
            New Incident
          </p>
          <IncidentCreateForm />
        </div>

        {/* List */}
        <IncidentsList items={items} />
      </section>
    </main>
  );
}
