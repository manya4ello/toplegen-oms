import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import type { DsarDto } from '@/lib/domain';
import { DsarTable } from './dsar-table';
import { DsarCreateToggle } from './dsar-create-toggle';

export const metadata = { title: 'Data Subject Requests | Toplegen' };

interface DsarListResponse {
  items: DsarDto[];
}

export default async function DsarPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  let items: DsarDto[] = [];

  try {
    const data = await apiFetch<DsarListResponse>('/privacy/dsar', {
      headers: { Authorization: `Bearer ${token}` },
    });
    items = data.items ?? [];
  } catch {
    items = [];
  }

  const pending = items.filter((i) => i.status === 'pending').length;
  const inProgress = items.filter((i) => i.status === 'in_progress').length;
  const now = new Date();
  const overdue = items.filter(
    (i) => i.dueAt && new Date(i.dueAt) < now && i.status !== 'completed' && i.status !== 'rejected',
  ).length;
  const completed = items.filter((i) => i.status === 'completed').length;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-6xl gap-6">

        {/* Header */}
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Compliance</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">
              Data Subject Requests
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
              Manage GDPR data subject access requests. All requests must be fulfilled within 30 days of receipt.
            </p>
          </div>
        </header>

        {/* Summary tiles */}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-slate-500">Total</p>
            <p className="mt-2 text-3xl font-semibold text-slate-950">{items.length}</p>
          </div>
          <div className="rounded-lg border border-amber-100 bg-amber-50 p-5">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-amber-600">Pending</p>
            <p className="mt-2 text-3xl font-semibold text-amber-700">{pending}</p>
          </div>
          <div className="rounded-lg border border-blue-100 bg-blue-50 p-5">
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-blue-600">In Progress</p>
            <p className="mt-2 text-3xl font-semibold text-blue-700">{inProgress}</p>
          </div>
          <div className={`rounded-lg border p-5 ${overdue > 0 ? 'border-red-200 bg-red-50' : 'border-emerald-100 bg-emerald-50'}`}>
            <p className={`font-mono text-xs uppercase tracking-[0.2em] ${overdue > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
              {overdue > 0 ? 'Overdue' : 'Completed'}
            </p>
            <p className={`mt-2 text-3xl font-semibold ${overdue > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
              {overdue > 0 ? overdue : completed}
            </p>
          </div>
        </div>

        {/* Main card */}
        <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">All requests</p>
              <h2 className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-slate-950">
                {items.length} {items.length === 1 ? 'request' : 'requests'}
              </h2>
            </div>
            <DsarCreateToggle />
          </div>

          <div className="mt-6">
            <DsarTable items={items} />
          </div>
        </section>

      </section>
    </main>
  );
}
