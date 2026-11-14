import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { TrialCaseWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { TRIAL_CASE_STATUS_LABEL } from '@/lib/labels';

const STATUS_COLOR: Record<string, string> = {
  open: 'bg-blue-50 text-blue-700 border-blue-100',
  awaiting_report: 'bg-amber-50 text-amber-700 border-amber-100',
  successful: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  unsuccessful: 'bg-red-50 text-red-700 border-red-100',
  inconclusive: 'bg-slate-100 text-slate-600 border-slate-200',
  converted: 'bg-purple-50 text-purple-700 border-purple-100',
  returned: 'bg-slate-100 text-slate-500 border-slate-200',
};

export default async function TrialCasePage({
  params,
}: {
  params: Promise<{ caseId: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { t } = await getServerLocale();
  const p = t.pages.trialDetail;

  const { caseId } = await params;

  let workspace: TrialCaseWorkspace;

  try {
    workspace = await apiFetch<TrialCaseWorkspace>(`/trials/${caseId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const { trialCase, items, timeline } = workspace;
  const statusStyle = STATUS_COLOR[trialCase.status] ?? 'bg-slate-100 text-slate-600 border-slate-200';

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">

        {/* Header */}
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-start md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.eyebrow}</p>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-4xl font-semibold tracking-[-0.04em]">{trialCase.caseNo}</h1>
              {trialCase.isOverdue && (
                <span className="rounded-full bg-red-100 px-3 py-1 text-sm font-medium text-red-700">
                  {p.overdue}
                </span>
              )}
              <span className={`rounded-full border px-3 py-1 text-sm font-medium ${statusStyle}`}>
                {TRIAL_CASE_STATUS_LABEL[trialCase.status] ?? trialCase.status}
              </span>
            </div>
            <p className="text-sm text-slate-600">{trialCase.clientCompanyName}</p>
          </div>
          <Link
            href="/app/trials"
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
          >
            {p.backToList}
          </Link>
        </header>

        {/* Next action banner */}
        <div className={`rounded-lg border px-5 py-4 ${trialCase.isOverdue ? 'border-red-200 bg-red-50' : 'border-amber-100 bg-amber-50'}`}>
          <p className={`font-mono text-xs uppercase tracking-[0.2em] ${trialCase.isOverdue ? 'text-red-500' : 'text-amber-600'}`}>
            {p.nextAction}
          </p>
          <p className={`mt-1 text-sm font-medium ${trialCase.isOverdue ? 'text-red-800' : 'text-amber-900'}`}>
            {trialCase.nextAction}
          </p>
        </div>

        <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
          <div className="grid gap-6">

            {/* Case details */}
            <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.caseDetails}</p>
              <div className="mt-4 grid gap-3 text-sm md:grid-cols-2">
                <div>
                  <p className="text-slate-500">{p.client}</p>
                  <p className="mt-0.5 font-medium text-slate-950">{trialCase.clientCompanyName}</p>
                </div>
                <div>
                  <p className="text-slate-500">{p.contact}</p>
                  <p className="mt-0.5 font-medium text-slate-950">{trialCase.clientContactName ?? '—'}</p>
                </div>
                <div>
                  <p className="text-slate-500">{p.responsibleManager}</p>
                  <p className="mt-0.5 font-medium text-slate-950">{trialCase.responsibleUser}</p>
                </div>
                <div>
                  <p className="text-slate-500">{p.issued}</p>
                  <p className="mt-0.5 font-medium text-slate-950">
                    {new Date(trialCase.issuedAt).toLocaleDateString('en-GB')}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">{p.dueDate}</p>
                  <p className={`mt-0.5 font-medium ${trialCase.isOverdue ? 'text-red-700' : 'text-slate-950'}`}>
                    {trialCase.dueAt
                      ? new Date(trialCase.dueAt).toLocaleDateString('en-GB')
                      : '—'}
                  </p>
                </div>
                {trialCase.convertedToOrderNo && (
                  <div>
                    <p className="text-slate-500">{p.convertedToOrder}</p>
                    <p className="mt-0.5 font-medium text-purple-700">{trialCase.convertedToOrderNo}</p>
                  </div>
                )}
                {trialCase.notes && (
                  <div className="col-span-2">
                    <p className="text-slate-500">{p.notes}</p>
                    <p className="mt-0.5 text-slate-700">{trialCase.notes}</p>
                  </div>
                )}
              </div>
            </section>

            {/* Trial items */}
            <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.trialItems}</p>
              <div className="mt-4 grid gap-3">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="grid gap-3 rounded-lg border border-slate-100 bg-slate-50 px-4 py-4 md:grid-cols-[2fr_1fr_1fr]"
                  >
                    <div>
                      <p className="font-medium text-slate-950">{item.productName}</p>
                      {item.notes && (
                        <p className="mt-1 text-xs text-slate-500">{item.notes}</p>
                      )}
                    </div>
                    <div className="text-sm text-slate-600">
                      <p>{p.qty}: {item.quantity} {item.uomCode}</p>
                    </div>
                    <div className="text-sm text-slate-600">
                      {item.unitPrice ? (
                        <p>{p.unitPrice}: {item.unitPrice} {item.currencyCode ?? ''}</p>
                      ) : (
                        <p className="text-slate-400">{p.noPriceSet}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Trial report */}
            {(trialCase.reportText || trialCase.outcomeNote) && (
              <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.trialReport}</p>
                {trialCase.reportText && (
                  <div className="mt-4">
                    <p className="text-xs text-slate-500">
                      {p.submitted}: {trialCase.reportSubmittedAt
                        ? new Date(trialCase.reportSubmittedAt).toLocaleDateString('en-GB')
                        : '—'}
                    </p>
                    <p className="mt-2 text-sm text-slate-700">{trialCase.reportText}</p>
                  </div>
                )}
                {trialCase.outcomeNote && (
                  <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50 px-4 py-3">
                    <p className="text-xs text-slate-500">{p.outcomeNote}</p>
                    <p className="mt-1 text-sm text-slate-700">{trialCase.outcomeNote}</p>
                  </div>
                )}
              </section>
            )}
          </div>

          {/* Timeline */}
          <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.timeline}</p>
            <div className="mt-4 grid gap-4">
              {timeline.map((entry, idx) => (
                <div key={idx} className="flex gap-3">
                  <div className="mt-1 flex h-2 w-2 shrink-0 items-center justify-center">
                    <div className="h-2 w-2 rounded-full bg-slate-300" />
                  </div>
                  <div>
                    <p className="text-sm text-slate-700">{entry.label}</p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {new Date(entry.at).toLocaleString('en-GB')} · {entry.actor}
                    </p>
                  </div>
                </div>
              ))}
              {timeline.length === 0 && (
                <p className="text-sm text-slate-500">{p.noTimeline}</p>
              )}
            </div>
          </section>
        </div>
      </section>
    </main>
  );
}
