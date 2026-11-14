import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken, type SessionUser } from '@/lib/session';
import { ComplianceTabLink } from './compliance-tab-link';

export const metadata: Metadata = { title: 'Compliance | Toplegen' };

const TABS = [
  { href: '/app/compliance/dsar',      label: 'Data Requests' },
  { href: '/app/compliance/erasure',   label: 'PII Erasure' },
  { href: '/app/compliance/incidents', label: 'Incidents' },
  { href: '/app/compliance/retention', label: 'Retention Policy' },
];

export default async function ComplianceLayout({ children }: { children: React.ReactNode }) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  try {
    const data = await apiFetch<{ user: SessionUser }>('/users/me/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!data.user.permissions.includes('compliance.manage')) {
      redirect('/app');
    }
  } catch {
    redirect('/app');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <div className="space-y-1">
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-slate-500">
              Cabinet
            </p>
            <h1 className="text-3xl font-semibold tracking-[-0.04em]">Compliance</h1>
          </div>

          <nav className="flex flex-wrap gap-1 border-t border-slate-100 pt-4 dark:border-slate-800">
            {TABS.map((tab) => (
              <ComplianceTabLink key={tab.href} href={tab.href} label={tab.label} />
            ))}
          </nav>
        </header>

        {children}
      </section>
    </main>
  );
}
