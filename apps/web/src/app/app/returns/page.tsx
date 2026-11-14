import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { ReturnListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusBadge } from '@/components/status-badge';

const STATUS_LABEL: Record<string, string> = {
  requested: 'Requested',
  approved: 'Approved',
  in_transit: 'In Transit',
  received: 'Received',
  credited: 'Credited',
  rejected: 'Rejected',
};

export const metadata = { title: 'Returns / RMA | Toplegen' };

export default async function ReturnsListPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  let items: ReturnListItem[] = [];
  try {
    const res = await apiFetch<{ items: ReturnListItem[] }>('/returns', {
      headers: { Authorization: `Bearer ${token}` },
    });
    items = res.items;
  } catch {
    // empty
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Sales</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em]">Returns / RMA</h1>
          <p className="mt-1 text-sm text-slate-600">Product returns and credit notes.</p>
        </header>

        <div className="grid gap-4">
          {items.length === 0 ? (
            <p className="rounded-lg border border-slate-200 bg-white px-6 py-8 text-center text-sm text-slate-500">No return requests yet.</p>
          ) : (
            items.map((item) => (
              <Link
                key={item.id}
                href={`/app/returns/${item.id}`}
                className="overflow-hidden rounded-lg border border-slate-200 bg-white px-6 py-5 transition hover:border-slate-400"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-lg font-semibold">{item.returnNo}</p>
                    <p className="text-sm text-slate-600">{item.customerCompanyName} | {item.linkedOrderNo}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <StatusBadge value={item.status} labelMap={STATUS_LABEL} />
                    {item.totalAmount && (
                      <span className="text-sm font-medium text-slate-700">{item.totalAmount}</span>
                    )}
                  </div>
                </div>
              </Link>
            ))
          )}
        </div>
      </section>
    </main>
  );
}
