import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { ClaimReceiptOptions, ClaimWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { CLAIM_STATUS_LABEL } from '@/lib/labels';
import { TasksSection } from '@/components/tasks-section';
import { DocumentChain, type DocumentChainNode } from '@/components/document-chain';
import { ClaimItemsGrid } from './claim-items-grid';
import { ClaimStatusActions } from './claim-status-actions';
import { ClaimReturnEvidence, ClaimReturnReceipt } from './claim-return-receipt';
import { warehouseReturnCopy } from '@/lib/warehouse-return-copy';
import { ComposeEmailButton } from '@/components/compose-email-button';

const STATUS_COLOR: Record<string, string> = {
  open: 'bg-blue-50 text-blue-700 border-blue-100',
  under_review: 'bg-amber-50 text-amber-700 border-amber-100',
  accepted: 'bg-emerald-50 text-emerald-700 border-emerald-100',
  rejected: 'bg-red-50 text-red-700 border-red-100',
  resolved: 'bg-slate-100 text-slate-500 border-slate-200',
};

const CLAIM_TYPE_LABEL: Record<string, string> = {
  from_customer: 'From customer',
  to_supplier: 'To supplier',
};

const CAUSE_LABEL: Record<string, string> = {
  defect: 'Defect',
  short_delivery: 'Short delivery',
  wrong_item: 'Wrong item',
  quality: 'Quality issue',
  delay: 'Delay',
  other: 'Other',
};

const RESOLUTION_LABEL: Record<string, string> = {
  credit_note: 'Credit note',
  replacement: 'Replacement',
  full_refund: 'Full refund',
  partial_credit: 'Partial credit',
  rejection: 'Rejection',
};

export default async function ClaimDetailPage({
  params,
}: {
  params: Promise<{ claimId: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { locale, t } = await getServerLocale();
  const p = t.pages.claimDetail;

  const { claimId } = await params;

  let workspace: ClaimWorkspace;

  try {
    workspace = await apiFetch<ClaimWorkspace>(`/claims/${claimId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const { claim, items, timeline } = workspace;
  let canWriteClaim = false;
  let canCompose = false;
  let warehouseActor: string | null = null;
  let canReadStock = false;
  try {
    const me = await apiFetch<{ user: { id: string; tenantId: string; permissions: string[] } }>('/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    canWriteClaim = me.user.permissions.includes('claim.write') || me.user.permissions.includes('*');
    canReadStock = me.user.permissions.includes('inventory.read');
    if (claim.claimType === 'from_customer' && me.user.tenantId && me.user.id &&
      ['claim.write', 'inventory.write'].every(permission => me.user.permissions.includes(permission))) {
      warehouseActor = me.user.tenantId + ':' + me.user.id;
    }
    canCompose = ['inbox.write', 'communication.send'].every(permission => me.user.permissions.includes(permission));
  } catch {
    // If permission lookup fails, keep the detail readable and actions hidden.
  }

  const statusStyle = STATUS_COLOR[claim.status] ?? 'bg-slate-100 text-slate-600 border-slate-200';
  let historyUnverified = false;
  const receiptOptions = warehouseActor ? await apiFetch<ClaimReceiptOptions>(
    `/claims/${encodeURIComponent(claim.id)}/receipt-options`,
    { headers: { Authorization: `Bearer ${token}` } },
  ).catch((error: unknown) => {
    historyUnverified = error instanceof ApiError && error.payload.code === 'CLAIM_RETURN_HISTORY_UNVERIFIED';
    return null;
  }) : null;

  // FEAT-074 — DocumentChain. Claim trails Order/Shipment with a reversal arrow
  // since it represents a corrective action (return, refund, replacement).
  const claimChainNodes: DocumentChainNode[] = [];
  if (claim.linkedOrderId && claim.linkedOrderNo) {
    claimChainNodes.push({
      type: 'sales_order',
      id: claim.linkedOrderId,
      no: claim.linkedOrderNo,
      href: `/app/sales-orders/${claim.linkedOrderId}`,
      state: 'completed',
    });
  }
  if (claim.linkedShipmentId && claim.linkedShipmentNo) {
    claimChainNodes.push({
      type: 'shipment',
      id: claim.linkedShipmentId,
      no: claim.linkedShipmentNo,
      href: `/app/shipments/${claim.linkedShipmentId}`,
      state: 'completed',
    });
  }
  claimChainNodes.push({
    type: 'claim',
    id: claim.id,
    no: claim.claimNo,
    status: claim.status,
    state: 'reversal',
  });

  return (
    <main className="page-bg min-h-screen min-w-0 px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid min-w-0 max-w-7xl grid-cols-1 gap-6">

        {/* Header */}
        <header className={`flex flex-col gap-4 rounded-lg border bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between ${claim.isOverdue ? 'border-red-200' : 'border-white/70'}`}>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.eyebrow}</p>
              <span className={`rounded-full border px-3 py-1 text-xs font-medium ${statusStyle}`}>
                {CLAIM_STATUS_LABEL[claim.status] ?? claim.status}
              </span>
              {claim.isOverdue && (
                <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700">
                  {p.overdue}
                </span>
              )}
            </div>
            <h1 className="text-4xl font-semibold tracking-[-0.04em]">{claim.claimNo}</h1>
            <p className="text-sm text-slate-600">
              {CLAIM_TYPE_LABEL[claim.claimType] ?? claim.claimType} ·{' '}
              {CAUSE_LABEL[claim.causeType] ?? claim.causeType} ·{' '}
              {claim.clientCompanyName}
            </p>
          </div>
          <Link
            href="/app/claims"
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
          >
            {p.backToList}
          </Link>
        </header>

        <DocumentChain nodes={claimChainNodes} dir={locale === 'he' ? 'rtl' : 'ltr'} ariaLabel={t.pages.quotationDetail.documentChainLabel} />

        {/* Next action hint */}
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-5 py-4">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">{p.nextAction}</p>
          <p className="mt-1 text-sm font-medium text-slate-800">{claim.nextAction}</p>
        </div>

        {canCompose ? <ComposeEmailButton entityType="claim" entityId={claim.id} entityRef={claim.claimNo} /> : null}
        <ClaimStatusActions key={claim.updatedAt} claim={claim} locale={locale} canWrite={canWriteClaim} />
        {warehouseActor && <ClaimReturnReceipt key={warehouseActor + claim.id} workspace={workspace} options={receiptOptions}
          actorScope={warehouseActor} locale={locale} canReadStock={canReadStock} historyUnverified={historyUnverified} />}

        <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
          <div className="grid gap-6">

            {/* Claim details */}
            <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.claimDetails}</p>
              <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <p className="text-slate-500">{p.direction}</p>
                  <p className="font-medium text-slate-800">{CLAIM_TYPE_LABEL[claim.claimType] ?? claim.claimType}</p>
                </div>
                <div>
                  <p className="text-slate-500">{p.cause}</p>
                  <p className="font-medium text-slate-800">{CAUSE_LABEL[claim.causeType] ?? claim.causeType}</p>
                </div>
                <div>
                  <p className="text-slate-500">{p.counterparty}</p>
                  <p className="font-medium text-slate-800">{claim.clientCompanyName}</p>
                </div>
                <div>
                  <p className="text-slate-500">{p.responsible}</p>
                  <p className="font-medium text-slate-800">{claim.responsibleUser}</p>
                </div>
                {claim.linkedOrderNo && (
                  <div>
                    <p className="text-slate-500">{p.linkedOrder}</p>
                    <p className="font-medium text-slate-800">{claim.linkedOrderNo}</p>
                  </div>
                )}
                {claim.linkedShipmentNo && (
                  <div>
                    <p className="text-slate-500">{p.linkedShipment}</p>
                    <p className="font-medium text-slate-800">{claim.linkedShipmentNo}</p>
                  </div>
                )}
                {claim.claimAmount && (
                  <div>
                    <p className="text-slate-500">{p.claimAmount}</p>
                    <p className="font-medium text-slate-800">
                      {claim.claimAmount} {claim.currencyCode}
                    </p>
                  </div>
                )}
                <div>
                  <p className="text-slate-500">{p.opened}</p>
                  <p className="font-medium text-slate-800">
                    {new Date(claim.createdAt).toLocaleDateString('en-GB')}
                  </p>
                </div>
                {claim.dueAt && (
                  <div>
                    <p className="text-slate-500">{p.dueDate}</p>
                    <p className={`font-medium ${claim.isOverdue ? 'text-red-600' : 'text-slate-800'}`}>
                      {new Date(claim.dueAt).toLocaleDateString('en-GB')}
                    </p>
                  </div>
                )}
              </div>
              {claim.notes && (
                <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50 p-4">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{p.notes}</p>
                  <p className="mt-1 text-sm text-slate-700">{claim.notes}</p>
                </div>
              )}
            </section>

            {/* Resolution details — shown when accepted/rejected/resolved */}
            {(claim.status === 'accepted' || claim.status === 'rejected' || claim.status === 'resolved') && (
              <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.resolution}</p>
                <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                  {claim.resolutionType && (
                    <div>
                      <p className="text-slate-500">{p.resolutionType}</p>
                      <p className="font-medium text-slate-800">
                        {RESOLUTION_LABEL[claim.resolutionType] ?? claim.resolutionType}
                      </p>
                    </div>
                  )}
                  {claim.resolvedAt && (
                    <div>
                      <p className="text-slate-500">{p.resolvedAt}</p>
                      <p className="font-medium text-slate-800">
                        {new Date(claim.resolvedAt).toLocaleDateString('en-GB')}
                      </p>
                    </div>
                  )}
                  {claim.replacementShipmentNo && (
                    <div>
                      <p className="text-slate-500">{p.replacementShipment}</p>
                      <p className="font-medium text-slate-800">{claim.replacementShipmentNo}</p>
                    </div>
                  )}
                  {claim.compensationNote && (
                    <div className="sm:col-span-2">
                      <p className="text-slate-500">{p.compensationNote}</p>
                      <p className="font-medium text-slate-800">{claim.compensationNote}</p>
                    </div>
                  )}
                  {claim.resolutionNote && (
                    <div className="sm:col-span-2">
                      <p className="text-slate-500">{p.resolutionNote}</p>
                      <p className="font-medium text-slate-800">{claim.resolutionNote}</p>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Claim items */}
            <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
                {p.claimedItems} — {items.length}
              </p>
              <div className="mt-4">
                <ClaimItemsGrid items={Array.isArray(items) ? items : []} currencyCode={claim.currencyCode} locale={locale} />
              </div>
              <div className="mt-6 grid gap-3">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="grid gap-3 rounded-lg border border-slate-100 bg-slate-50 p-4 sm:grid-cols-[1fr_auto]"
                  >
                    <div>
                      <p className="font-medium text-slate-800">{item.productName}</p>
                      <p className="mt-0.5 text-sm text-slate-500">
                        {item.quantity} {item.uomCode}
                        {item.unitPrice ? ` · ${item.unitPrice} ${item.currencyCode ?? ''}` : ''}
                      </p>
                      {item.notes && (
                        <p className="mt-1 text-xs text-slate-500">{item.notes}</p>
                      )}
                    </div>
                    <div className="text-end text-sm text-slate-500">
                      <p>{p.line} {item.lineNo}</p>
                    </div>
                  </div>
                ))}
                {items.length === 0 && (
                  <p className="text-sm text-slate-500">{p.noItems}</p>
                )}
              </div>
            </section>
          </div>

          <TasksSection
            entityParam="claimId"
            entityId={claim.id}
            prefill={{ claimId: claim.id, claimNo: claim.claimNo }}
          />
          {/* Timeline */}
          <section className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_8px_30px_rgba(15,23,42,0.05)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.timeline}</p>
            <div className="mt-4 grid gap-4">
              {timeline.map((event, idx) => (
                <div key={idx} className="grid gap-1 border-l-2 border-slate-200 ps-4">
                  <p className="text-sm font-medium text-slate-800">{event.label}</p>
                  {event.inventoryReturn
                    ? <ClaimReturnEvidence receipt={event.inventoryReturn} items={items} locale={locale} canReadStock={canReadStock} />
                    : /claim (accepted|rejected)/i.test(event.label) && (
                      <p className="text-sm text-text-2">{warehouseReturnCopy[locale].receiptUnknown}</p>
                    )}
                  <p className="text-xs text-slate-500">
                    {new Date(event.at).toLocaleDateString('en-GB')}{' '}
                    {new Date(event.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                    {' · '}{event.actor}
                  </p>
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
