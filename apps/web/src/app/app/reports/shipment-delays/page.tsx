import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { ShipmentDelayReport } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { SHIPMENT_STATUS_LABEL } from '@/lib/labels';
import { PrintButton } from '@/components/print-button';
import { reportLoadFailure } from '../report-load-failure';

export default async function ShipmentDelaysReportPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  let report: ShipmentDelayReport;
  try {
    report = await apiFetch<ShipmentDelayReport>('/reports/shipment-delays', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    return reportLoadFailure(error, 'shipment-delays', '/app/reports/shipment-delays');
  }

  const exportHref = `/api/reports/shipment-delays/export`;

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
            <h1 className="text-3xl font-semibold tracking-[-0.03em]">Shipment delays</h1>
            <p className="text-sm text-slate-500">Open orders past promised date, sorted by days overdue.</p>
          </div>
          <div className="flex items-center gap-3">
            <PrintButton />
            <a href={exportHref} className="rounded-full border border-slate-200 px-4 py-2 text-sm font-medium transition hover:border-slate-950">Export Excel</a>
            <Link href="/app/reports" className="rounded-full border border-slate-200 px-4 py-2 text-sm font-medium transition hover:border-slate-950">Reports</Link>
          </div>
        </header>

        <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100">
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Order No</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Customer</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Manager</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Promised</th>
                <th className="px-4 py-3 text-end font-mono text-[10px] uppercase tracking-widest text-slate-500">Days overdue</th>
                <th className="px-4 py-3 text-start font-mono text-[10px] uppercase tracking-widest text-slate-500">Status</th>
              </tr>
            </thead>
            <tbody>
              {report.lines.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">No overdue shipments</td>
                </tr>
              ) : (
                report.lines.map((line) => (
                  <tr key={line.orderNo} className="border-b border-slate-50 hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-xs">{line.orderNo}</td>
                    <td className="px-4 py-3">{line.customerName}</td>
                    <td className="px-4 py-3">{line.managerName}</td>
                    <td className="px-4 py-3 text-slate-600">{line.promisedDate ? new Date(line.promisedDate).toLocaleDateString('en-GB') : '—'}</td>
                    <td className="px-4 py-3 text-end font-semibold text-rose-700">{line.daysOverdue}</td>
                    <td className="px-4 py-3 text-slate-600">{SHIPMENT_STATUS_LABEL[line.shipmentStatus] ?? line.shipmentStatus}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </main>
    </>
  );
}
