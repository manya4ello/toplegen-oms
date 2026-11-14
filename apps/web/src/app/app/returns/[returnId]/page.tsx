import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { ReturnWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { StatusBadge } from '@/components/status-badge';
import { ReturnStatusActions } from './return-status-actions';

const STATUS_LABEL: Record<string, string> = {
  requested: 'Requested',
  approved: 'Approved',
  in_transit: 'In Transit',
  received: 'Received',
  credited: 'Credited',
  rejected: 'Rejected',
};

const REASON_LABEL: Record<string, string> = {
  defect: 'Defect',
  wrong_item: 'Wrong item',
  quality: 'Quality issue',
  customer_change_of_mind: 'Change of mind',
  overshipment: 'Over-shipment',
  other: 'Other',
};

export async function generateMetadata({ params }: { params: Promise<{ returnId: string }> }) {
  const { returnId } = await params;
  return { title: `Return ${returnId} | Toplegen` };
}

export default async function ReturnDetailPage({
  params,
}: {
  params: Promise<{ returnId: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { returnId } = await params;

  let workspace: ReturnWorkspace;
  try {
    workspace = await apiFetch<ReturnWorkspace>(`/returns/${returnId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="card-surface flex flex-col gap-4 rounded-lg border p-6 md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Returns / RMA</p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em] text-text-1">{workspace.returnRequest.returnNo}</h1>
            <p className="text-sm text-text-2">{workspace.returnRequest.customerCompanyName} | SO: {workspace.returnRequest.linkedOrderNo}</p>
          </div>
          <div className="flex gap-2">
            <Link href="/app/returns" className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1">Back to list</Link>
            <Link href={`/app/sales-orders/${workspace.returnRequest.linkedOrderId}`} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">Open sales order</Link>
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <article className="card-surface rounded-lg border p-6">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Status</p>
                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  <StatusBadge value={workspace.returnRequest.status} labelMap={STATUS_LABEL} />
                  <p>Responsible: {workspace.returnRequest.responsibleUser}</p>
                  {workspace.returnRequest.totalAmount && (
                    <p>Total: {workspace.returnRequest.totalAmount}</p>
                  )}
                  <p>Created: {new Date(workspace.returnRequest.createdAt).toLocaleDateString('en-GB')}</p>
                  <div className="mt-2">
                    <ReturnStatusActions
                      returnId={workspace.returnRequest.id}
                      status={workspace.returnRequest.status}
                    />
                  </div>
                </div>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Credit note</p>
                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  {workspace.creditNote.issued ? (
                    <>
                      <p className="font-medium text-emerald-700">Issued: {workspace.creditNote.amount}</p>
                      <p>Date: {workspace.creditNote.issuedAt ? new Date(workspace.creditNote.issuedAt).toLocaleDateString('en-GB') : '—'}</p>
                    </>
                  ) : (
                    <p className="text-text-3">Not yet issued</p>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-8">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Return lines</p>
              <div className="mt-4 grid gap-4">
                {workspace.lines.map((line) => (
                  <div key={line.id} className="rounded-lg border border-border-1 bg-surface-2 px-5 py-5">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-lg font-semibold">{line.productName}</p>
                      <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-amber-950">{line.quantity} {line.uom}</span>
                    </div>
                    <div className="mt-3 grid gap-2 text-sm text-text-2 md:grid-cols-2">
                      <p>Reason: {REASON_LABEL[line.reason] ?? line.reason}</p>
                      {line.unitPrice && <p>Unit price: {line.unitPrice}</p>}
                      {line.notes && <p className="text-text-3">{line.notes}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </article>

          <aside className="grid gap-6">
            <article className="card-surface rounded-lg border p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Timeline</p>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {workspace.timeline.map((item) => (
                  <div key={`${item.at}-${item.label}`} className="rounded-lg border border-border-1 bg-surface-2 px-4 py-3">
                    <p className="font-medium text-text-1">{item.label}</p>
                    <p>{item.actor}</p>
                    <p>{new Date(item.at).toLocaleString('en-GB')}</p>
                  </div>
                ))}
              </div>
            </article>
          </aside>
        </section>
      </section>
    </main>
  );
}
