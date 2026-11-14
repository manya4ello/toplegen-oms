import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { AuditEventItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';

interface AuditEventsResponse {
  items: AuditEventItem[];
}

function renderDetail(detail: Record<string, unknown> | null) {
  if (!detail) {
    return 'No detail';
  }

  return Object.entries(detail)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(', ') : String(value)}`)
    .join(' | ');
}

export default async function AuditPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  let events: AuditEventsResponse;

  try {
    events = await apiFetch<AuditEventsResponse>('/audit-events', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/app');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-6xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Audit feed</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">Authentication and access events</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">Login activity and user-management changes recorded in the persistent audit trail.</p>
          </div>
        </header>

        <section className="grid gap-4">
          {events.items.map((event) => (
            <div key={event.id} className="overflow-hidden rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{event.action}</p>
                  <h2 className="mt-2 text-xl font-semibold tracking-[-0.03em] text-slate-950">{event.entityLabel ?? event.entityType}</h2>
                  <p className="mt-2 text-sm text-slate-600">Actor: {event.actorLogin ?? 'system'}</p>
                </div>
                <p className="text-sm text-slate-500">{new Date(event.createdAt).toLocaleString('en-GB')}</p>
              </div>
              <p className="mt-4 text-sm leading-6 text-slate-700">{renderDetail(event.detail)}</p>
            </div>
          ))}
        </section>
      </section>
    </main>
  );
}
