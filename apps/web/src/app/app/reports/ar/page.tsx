import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { ArReport } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { PrintButton } from '@/components/print-button';
import { reportLoadFailure } from '../report-load-failure';

interface Props {
  searchParams: Promise<Record<string, string>>;
}

export default async function ArReportPage({ searchParams }: Props) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const params = await searchParams;
  const { companyName = '' } = params;

  const qs = new URLSearchParams();
  if (companyName) qs.set('companyName', companyName);

  let report: ArReport;
  try {
    report = await apiFetch<ArReport>(`/reports/ar?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    return reportLoadFailure(error, 'ar', `/app/reports/ar?${qs.toString()}`);
  }

  const exportHref = `/api/reports/ar/export?${qs.toString()}`;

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
            <h1 className="text-3xl font-semibold tracking-[-0.03em]">Receivables (AR)</h1>
          </div>
          <div className="flex items-center gap-3">
            <PrintButton />
            <Link href="/app/reports" className="rounded-full border border-slate-200 px-4 py-2 text-sm font-medium transition hover:border-slate-950">Reports</Link>
          </div>
        </header>

        {/* Summary */}
        <div className="flex flex-wrap gap-4">
          <div className="rounded-lg border border-slate-200 bg-white px-5 py-3">
            <p className="font-mono text-[10px] uppercase tracking-widest text-slate-500">Total owed</p>
            <p className="mt-1 text-xl font-semibold">{report.totalOwed}</p>
          </div>
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-5 py-3">
            <p className="font-mono text-[10px] uppercase tracking-widest text-rose-600">Total overdue</p>
            <p className="mt-1 text-xl font-semibold text-rose-700">{report.totalOverdue}</p>
          </div>
        </div>

        {/* Filter */}
        <form method="get" className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-5">
          <div className="flex flex-col gap-1">
            <label className="font-mono text-[10px] uppercase tracking-widest text-slate-500">Company</label>
            <input type="text" name="companyName" defaultValue={companyName} placeholder="Name contains…" className="rounded-lg border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-950" />
          </div>
          <button type="submit" className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">Apply</button>
          <a href={exportHref} className="rounded-full border border-slate-200 px-4 py-2 text-sm font-medium transition hover:border-slate-950">Export Excel</a>
        </form>

        {/* Table */}
        <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100">
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Company</th>
                <th className="px-4 py-3 text-end font-mono text-[10px] uppercase tracking-widest text-slate-500">Total owed</th>
                <th className="px-4 py-3 text-end font-mono text-[10px] uppercase tracking-widest text-slate-500">Overdue</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Oldest due</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">CCY</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Owner</th>
              </tr>
            </thead>
            <tbody>
              {report.lines.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">No data</td>
                </tr>
              ) : (
                report.lines.map((line, i) => {
                  const isOverdue = parseFloat(line.overdueAmount) > 0;
                  return (
                    <tr key={i} className={`border-b border-slate-50 ${isOverdue ? 'bg-rose-50/40' : 'hover:bg-slate-50'}`}>
                      <td className="px-4 py-3 font-medium">{line.companyName}</td>
                      <td className="px-4 py-3 text-end font-mono">{line.totalOwed}</td>
                      <td className={`px-4 py-3 text-end font-mono ${isOverdue ? 'text-rose-700 font-semibold' : ''}`}>{line.overdueAmount}</td>
                      <td className="px-4 py-3 text-slate-600">{line.oldestDueDate ? new Date(line.oldestDueDate).toLocaleDateString('en-GB') : '—'}</td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500">{line.currencyCode}</td>
                      <td className="px-4 py-3 text-slate-600">{line.followUpOwner ?? '—'}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
    </>
  );
}
