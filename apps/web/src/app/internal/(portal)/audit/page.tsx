// FEAT-095 — Audit log page (Brief 6).
// Server fetch; client `AuditLog` handles filtering, preset views, JSON viewer.

import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { AuditLog, type AuditEvent } from './audit-log';

export async function generateMetadata() {
  return { title: 'Audit Log | Toplegen Internal' };
}

export default async function InternalAuditPage() {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  const authHeader = { Authorization: `Bearer ${token}` };

  let events: AuditEvent[] = [];
  let currentLogin: string | null = null;
  try {
    const [eventsRes, meRes] = await Promise.all([
      apiFetch<{ items: AuditEvent[] }>('/audit-events?limit=200', { headers: authHeader }),
      apiFetch<{ user: { login: string } }>('/internal-auth/me', { headers: authHeader }).catch(() => null),
    ]);
    events = eventsRes.items;
    currentLogin = meRes?.user?.login ?? null;
  } catch {
    // Render empty list on error
  }

  return <AuditLog events={events} currentLogin={currentLogin} />;
}
