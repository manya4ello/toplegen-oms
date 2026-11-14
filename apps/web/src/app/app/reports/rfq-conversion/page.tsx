import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { RfqConversionReport } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { PrintButton } from '@/components/print-button';
import { reportLoadFailure } from '../report-load-failure';

interface Props {
  searchParams: Promise<Record<string, string>>;
}

export default async function RfqConversionReportPage({ searchParams }: Props) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const params = await searchParams;
  const { dateFrom = '', dateTo = '' } = params;

  const qs = new URLSearchParams();
  if (dateFrom) qs.set('dateFrom', dateFrom);
  if (dateTo) qs.set('dateTo', dateTo);

  let report: RfqConversionReport;
  try {
    report = await apiFetch<RfqConversionReport>(`/reports/rfq-conversion?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    return reportLoadFailure(error, 'rfq-conversion', `/app/reports/rfq-conversion?${qs.toString()}`);
  }

  const metrics = [
    { label: 'Total RFQs', value: report.total },
    { label: 'In progress', value: report.inProgress },
    { label: 'Won', value: report.won },
    { label: 'Lost', value: report.lost },
    { label: 'Conversion rate', value: report.conversionRate },
    { label: 'Avg response (h)', value: report.averageResponseHours },
  ];

  return (
    <>
      <style>{`
        @media print {
          nav, header > div:last-child { display: none !important; }
          .page-bg { background: white !important; }
          main { padding: 0 !important; }
          section { max-width: 100% !important; }
          a { color: inherit !important; text-decoration: none !important; }
        }
      `}</style>
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between">
          <div className="space-y-1">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Reports</p>
            <h1 className="text-3xl font-semibold tracking-[-0.03em]">RFQ conversion</h1>
            <p className="text-sm text-slate-500">Win/loss funnel with conversion rate and avg response time.</p>
          </div>
          <div className="flex items-center gap-3">
            <PrintButton />
            <Link href="/app/reports" className="rounded-full border border-slate-200 px-4 py-2 text-sm font-medium transition hover:border-slate-950">Reports</Link>
          </div>
        </header>

        {/* Period filter */}
        <form method="get" className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[10px] uppercase tracking-widest text-slate-500">From</label>
            <input type="date" name="dateFrom" defaultValue={dateFrom} className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950" />
          </div>
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[10px] uppercase tracking-widest text-slate-500">To</label>
            <input type="date" name="dateTo" defaultValue={dateTo} className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950" />
          </div>
          <button type="submit" className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">Apply</button>
        </form>

        {/* Metrics grid */}
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {metrics.map((m) => (
            <div key={m.label} className="rounded-lg border border-slate-200 bg-white p-5">
              <p className="font-mono text-[10px] uppercase tracking-widest text-slate-500">{m.label}</p>
              <p className="mt-2 text-3xl font-semibold">{m.value}</p>
            </div>
          ))}
        </div>
      </section>
    </main>
    </>
  );
}
