import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { ErasureJobsList } from './erasure-jobs-list';

import { getServerLocale } from '@/lib/server-locale';
import { ERASURE_JOBS_COPY, type ErasureStatus, type ErasureScope } from './erasure-jobs-copy';


interface ErasureJobDto {
  id: string;
  tenantId: string;
  dsarId?: string;
  targetUserId?: string;
  targetEmail: string;
  status: ErasureStatus;
  erasureScope: ErasureScope[];
  completedAt?: string;
  errorJson?: unknown;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
}

interface ErasureJobsResponse {
  items: ErasureJobDto[];
}

const LOAD_COPY = {
  en: { denied: 'Access to erasure jobs is restricted.', failed: 'Could not load erasure jobs. This does not mean there are no jobs.', retry: 'Retry loading' },
  ru: { denied: 'Нет доступа к заданиям на удаление.', failed: 'Не удалось загрузить задания на удаление. Это не означает, что заданий нет.', retry: 'Повторить загрузку' },
  he: { denied: 'אין גישה למשימות המחיקה.', failed: 'לא ניתן לטעון את משימות המחיקה. אין פירוש הדבר שאין משימות.', retry: 'ניסיון טעינה נוסף' },
};

export default async function ErasurePage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { locale } = await getServerLocale();
  const copy = ERASURE_JOBS_COPY[locale];

  let items: ErasureJobsResponse['items'] = [];
  const { user } = await apiFetch<{ user: { id: string } }>('/users/me/workspace', { headers: { Authorization: `Bearer ${token}` } });

  try {
    const jobs = await apiFetch<ErasureJobsResponse>('/pii-erasure/jobs', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!Array.isArray(jobs.items)) throw new Error('Invalid jobs response');
    items = jobs.items;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect('/login');
    const loadCopy = LOAD_COPY[locale];
    return <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-h-screen bg-[var(--bg-canvas)] px-6 py-8 text-[var(--text-1)]">
      <section className="mx-auto max-w-6xl space-y-4">
        <h1 className="text-2xl font-semibold">{copy.title}</h1>
        <div role="alert" className="space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-4">
          <p>{error instanceof ApiError && error.status === 403 ? loadCopy.denied : loadCopy.failed}</p>
          <a href="/app/compliance/erasure" className="inline-flex min-h-10 items-center rounded-lg border border-[var(--border-1)] px-3 py-2 text-sm font-medium focus-visible:outline focus-visible:outline-2">{loadCopy.retry}</a>
        </div>
      </section>
    </main>;
  }
  const counts = {
    pending: items.filter((j) => j.status === 'pending').length,
    in_progress: items.filter((j) => j.status === 'in_progress').length,
    completed: items.filter((j) => j.status === 'completed').length,
    failed: items.filter((j) => j.status === 'failed').length,
  };

  return (
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="page-bg min-w-0 min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid min-w-0 max-w-6xl grid-cols-1 gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{copy.eyebrow}</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">{copy.title}</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
              {copy.description}
            </p>
          </div>
        </header>

        <section className="grid gap-4 md:grid-cols-4">
          <article className="rounded-lg border border-slate-200 bg-slate-50 p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{copy.status.pending}</p>
            <p className="mt-3 text-3xl font-semibold text-slate-950">{counts.pending}</p>
          </article>
          <article className="rounded-lg border border-blue-200 bg-blue-50 p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-blue-900">{copy.status.in_progress}</p>
            <p className="mt-3 text-3xl font-semibold text-blue-950">{counts.in_progress}</p>
          </article>
          <article className="rounded-lg border border-emerald-200 bg-emerald-50 p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-emerald-900">{copy.status.completed}</p>
            <p className="mt-3 text-3xl font-semibold text-emerald-950">{counts.completed}</p>
          </article>
          <article className="rounded-lg border border-amber-200 bg-amber-50 p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-amber-900">{copy.status.failed}</p>
            <p className="mt-3 text-3xl font-semibold text-amber-950">{counts.failed}</p>
          </article>
        </section>

        <ErasureJobsList items={items} actorId={user.id} />
      </section>
    </main>
  );
}
