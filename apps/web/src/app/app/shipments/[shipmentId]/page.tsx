import { ExternalHistoryDetail, ExternalSourceEvidence } from '@/components/external-history-detail';
import { isExternalHistory } from '@/lib/external-intake';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { GeneratedDocumentSummary, InventoryMovementListItem, ShipmentWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { StatusBadge } from '@/components/status-badge';
import { DocumentChain, type DocumentChainNode } from '@/components/document-chain';
import { CUSTOMS_STATE_LABEL, EXECUTION_STATE_LABEL, humanize, label, LOAD_ALLOCATION_PRIORITY_LABEL, LOAD_ATTENTION_LEVEL_LABEL, LOAD_OPERATOR_BUCKET_LABEL, LOAD_OPERATOR_PRIORITY_LABEL, LOAD_STATUS_LABEL, SALES_ORDER_STATUS_LABEL, SHIPMENT_MODE_LABEL, SHIPMENT_STATUS_LABEL } from '@/lib/labels';
import { LandedCostSection } from '@/app/app/landed-cost-section';
import { TasksSection } from '@/components/tasks-section';
import { LoadBucketActions } from './load-bucket-actions';
import { LoadHoldActions } from './load-hold-actions';
import { ShipmentQualityPanel } from '@/components/delivery-quality-panels';
import { LoadPriorityActions } from './load-priority-actions';
import { ShipmentDocumentsPanel } from './shipment-documents-panel';
import { ShipmentExecutionForm } from './shipment-execution-form';
import { ShipmentLoadsGrid } from './shipment-loads-grid';
import { ShipmentScanReceiptForm } from './shipment-scan-receipt-form';
import { ShipmentStatusForm } from './shipment-status-form';
import { ShipmentDiscrepancyPanel } from './shipment-discrepancy-panel';
import { NotifyCustomerButton } from './notify-customer-button';

interface GeneratedDocumentsResponse {
  items: GeneratedDocumentSummary[];
}

export async function generateMetadata({ params }: { params: Promise<{ shipmentId: string }> }) {
  const { shipmentId } = await params;
  return { title: `Shipment ${shipmentId} | Toplegen` };
}

interface InventoryMovementsResponse {
  items: InventoryMovementListItem[];
}

function allocationTone(priority: ShipmentWorkspace['loads'][number]['allocationPriority']) {
  if (priority === 'blocked') {
    return 'bg-red-100 text-red-700';
  }

  if (priority === 'ready_now') {
    return 'bg-emerald-100 text-emerald-800';
  }

  return 'bg-amber-100 text-amber-900';
}

function attentionTone(level: ShipmentWorkspace['loads'][number]['attentionLevel']) {
  if (level === 'critical') {
    return 'bg-red-100 text-red-700';
  }

  if (level === 'attention') {
    return 'bg-amber-100 text-amber-900';
  }

  return 'bg-slate-100 text-slate-600';
}

function operatorPriorityTone(
  priority: ShipmentWorkspace['loads'][number]['operatorPriority'],
) {
  if (priority === 'expedite') {
    return 'bg-rose-100 text-rose-700';
  }

  if (priority === 'defer') {
    return 'bg-slate-200 text-slate-700';
  }

  return 'bg-slate-100 text-slate-600';
}

function operatorBucketTone(
  bucket: ShipmentWorkspace['loads'][number]['operatorBucket'],
) {
  if (bucket === 'customer_priority') {
    return 'bg-cyan-100 text-cyan-900';
  }

  if (bucket === 'exception') {
    return 'bg-orange-100 text-orange-800';
  }

  if (bucket === 'deferred') {
    return 'bg-slate-200 text-slate-700';
  }

  return 'bg-slate-100 text-slate-600';
}

export default async function ShipmentDetailPage({
  params,
}: {
  params: Promise<{ shipmentId: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { locale, t } = await getServerLocale();
  const p = t.pages.shipmentDetail;

  const { shipmentId } = await params;

  let workspace: ShipmentWorkspace;
  try {
    workspace = await apiFetch<ShipmentWorkspace>(`/shipments/${shipmentId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  if (isExternalHistory(workspace.shipment)) {
    return <ExternalHistoryDetail kind="shipment" id={shipmentId} number={workspace.shipment.shipmentNo} source={workspace.shipment.externalSource?.snapshot ?? {}} locale={locale} parent={workspace.linkedPurchaseOrder} />;
  }

  const [relatedMovements, generatedDocuments] = await Promise.all([
    apiFetch<InventoryMovementsResponse>(
      `/inventory-movements?q=${encodeURIComponent(workspace.shipment.shipmentNo)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    ),
    apiFetch<GeneratedDocumentsResponse>(
      `/document-generation/entity/shipment/${shipmentId}`,
      { headers: { Authorization: `Bearer ${token}` } },
    ),
  ]);

  const normalized =
    workspace.shipment.direction === 'incoming' ||
    workspace.shipment.direction === 'outgoing';

  // FEAT-074 — DocumentChain. Shipments sit between PO/Order and downstream invoice.
  // For an outgoing shipment (linked to SO): Order → Shipment (current) → Invoice
  // For an incoming shipment (linked to PO): PO → Shipment (current) → Order? (no — incoming shipments terminate on warehouse receipt; downstream is the customer outflow which is a separate shipment).
  const chainNodes: DocumentChainNode[] = [];
  if (workspace.linkedPurchaseOrder) {
    chainNodes.push({
      type: 'purchase_order',
      id: workspace.linkedPurchaseOrder.id,
      no: workspace.linkedPurchaseOrder.poNo,
      status: workspace.linkedPurchaseOrder.status,
      href: `/app/purchase-orders/${workspace.linkedPurchaseOrder.id}`,
      state: 'completed',
    });
  }
  if (workspace.linkedSalesOrder) {
    chainNodes.push({
      type: 'sales_order',
      id: workspace.linkedSalesOrder.id,
      no: workspace.linkedSalesOrder.orderNo,
      status: workspace.linkedSalesOrder.status,
      href: `/app/sales-orders/${workspace.linkedSalesOrder.id}`,
      state: 'completed',
    });
  }
  chainNodes.push({
    type: 'shipment',
    id: workspace.shipment.id,
    no: workspace.shipment.shipmentNo,
    status: workspace.shipment.status,
    state: 'current',
  });
  if (workspace.linkedSalesOrder) {
    // Outgoing flow → next is Invoice
    chainNodes.push({ type: 'invoice', state: 'planned' });
  }

  // Fix 6: derive canManage from actual session permissions
  let canManage = false;
  try {
    const me = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    canManage = me.user.permissions.includes('landed_cost.manage');
  } catch {
    // read-only fallback
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="card-surface flex flex-col gap-4 rounded-lg border p-6 md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
              {p.eyebrow}
            </p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em] text-balance text-text-1">
              {workspace.shipment.shipmentNo}
            </h1>
            <p className="max-w-2xl text-sm leading-6 text-text-2">
              {workspace.shipment.routeLabel} | {workspace.shipment.completionSummary}
            </p>
            <DocumentChain nodes={chainNodes} />
          </div>
          <div className="flex gap-2">
            <Link href="/app/shipments" className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1">
              {p.backToList}
            </Link>
            <Link href="/app/inventory-movements" className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1">
              {p.openLedger}
            </Link>
            {workspace.linkedPurchaseOrder ? (
              <Link href={`/app/purchase-orders/${workspace.linkedPurchaseOrder.id}`} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">
                {p.openPurchaseOrder}
              </Link>
            ) : null}
            {workspace.linkedSalesOrder ? (
              <NotifyCustomerButton
                shipmentId={shipmentId}
                defaultMessage={
                  `Отгрузка ${workspace.shipment.shipmentNo} по заказу ${workspace.linkedSalesOrder.orderNo}\n` +
                  `Статус: ${workspace.shipment.status}` +
                  (workspace.shipment.etaDate ? `\nETA: ${workspace.shipment.etaDate}` : '') +
                  (workspace.shipment.trackingRef ? `\nТрекинг: ${workspace.shipment.trackingRef}` : '')
                }
              />
            ) : null}
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <article className="card-surface rounded-lg border p-6">
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.transportSummary}</p>
                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  <StatusBadge value={workspace.shipment.status} labelMap={SHIPMENT_STATUS_LABEL} />
                  <StatusBadge value={workspace.shipment.mode} labelMap={SHIPMENT_MODE_LABEL} />
                  <p>{p.carrier}: {workspace.shipment.carrierName}</p>
                  <p>{p.owner}: {workspace.shipment.logisticsOwner}</p>
                  <p>{p.eta}: {workspace.shipment.etaDate ?? '—'}</p>
                  <p>{p.tracking}: {workspace.shipment.trackingRef}</p>
                </div>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.locationsCustoms}</p>
                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  <p>{p.from}: {workspace.shipment.fromLocation}</p>
                  <p>{p.to}: {workspace.shipment.toLocation}</p>
                  <StatusBadge value={workspace.shipment.customsState} labelMap={CUSTOMS_STATE_LABEL} />
                </div>
                <div className="mt-4 rounded-lg border border-cyan-200 bg-cyan-50 px-4 py-4 text-sm leading-6 text-cyan-950 dark:border-cyan-900/40 dark:bg-cyan-950/30 dark:text-cyan-300">
                  {workspace.shipment.nextAction}
                </div>
              </div>
            </div>

            <div className="mt-8">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.shipmentLoads}</p>
                <div className="flex flex-wrap gap-2 text-xs uppercase tracking-[0.16em] text-text-3">
                  <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-700">
                    {p.awaitingDispatch} {workspace.summary.loadsAwaitingDispatch}
                  </span>
                  <span className="rounded-full bg-cyan-100 px-3 py-1 text-cyan-900">
                    {p.awaitingReceipt} {workspace.summary.loadsAwaitingReceipt}
                  </span>
                  <span className="rounded-full bg-emerald-100 px-3 py-1 text-emerald-900">
                    {p.readyForDelivery} {workspace.summary.loadsReadyForDelivery}
                  </span>
                  <span className="rounded-full bg-red-100 px-3 py-1 text-red-700">
                    {p.blocked} {workspace.summary.blockedLoads}
                  </span>
                  <span className="rounded-full bg-orange-100 px-3 py-1 text-orange-800">
                    {p.attention} {workspace.summary.loadsRequiringAttention}
                  </span>
                  <span className="rounded-full bg-rose-100 px-3 py-1 text-rose-700">
                    {p.expedite} {workspace.summary.expeditedLoads}
                  </span>
                  <span className="rounded-full bg-slate-200 px-3 py-1 text-slate-700">
                    {p.deferred} {workspace.summary.deferredLoads}
                  </span>
                  <span className="rounded-full bg-cyan-100 px-3 py-1 text-cyan-900">
                    {p.customerBucket} {workspace.summary.customerPriorityLoads}
                  </span>
                  <span className="rounded-full bg-orange-100 px-3 py-1 text-orange-800">
                    {p.exceptionBucket} {workspace.summary.exceptionLoads}
                  </span>
                </div>
              </div>
              <div className="mt-4">
                <ShipmentLoadsGrid loads={Array.isArray(workspace.loads) ? workspace.loads : []} />
              </div>
              <div className="mt-6 grid gap-4">
                {workspace.loads.map((load) => (
                  <div key={load.id} className="rounded-lg border border-border-1 bg-surface-2 px-5 py-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-lg font-semibold text-text-1">{load.description}</p>
                      <div className="flex flex-wrap gap-2">
                        <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-amber-950">
                          {load.quantity} {load.uom}
                        </span>
                        <span className={`rounded-full px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] ${allocationTone(load.allocationPriority)}`}>
                          {label(LOAD_ALLOCATION_PRIORITY_LABEL, load.allocationPriority)}
                        </span>
                        <span className={`rounded-full px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] ${operatorBucketTone(load.operatorBucket)}`}>
                          {label(LOAD_OPERATOR_BUCKET_LABEL, load.operatorBucket)}
                        </span>
                        <span className={`rounded-full px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] ${operatorPriorityTone(load.operatorPriority)}`}>
                          {label(LOAD_OPERATOR_PRIORITY_LABEL, load.operatorPriority)}
                        </span>
                        <span className={`rounded-full px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] ${attentionTone(load.attentionLevel)}`}>
                          {label(EXECUTION_STATE_LABEL, load.executionState)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-4 grid gap-2 text-sm text-text-2 md:grid-cols-2">
                      <p>{p.loadRef}: {load.loadRef}</p>
                      <StatusBadge value={load.status} labelMap={LOAD_STATUS_LABEL} />
                      <p>{p.dispatchReady}: {load.availableToDispatch} / {load.quantity}</p>
                      <p>{p.receiptReady}: {load.availableToReceive} / {load.dispatchedQty}</p>
                      <p>{p.deliveryReady}: {load.availableToDeliver} / {load.receivedQty}</p>
                      <p>{p.remaining}: {load.remainingQty} / {load.quantity}</p>
                      <p>{p.bucket}: {label(LOAD_OPERATOR_BUCKET_LABEL, load.operatorBucket)}</p>
                      <p>{p.priority}: {label(LOAD_OPERATOR_PRIORITY_LABEL, load.operatorPriority)}</p>
                      <p>{p.attentionLabel}: {label(LOAD_ATTENTION_LEVEL_LABEL, load.attentionLevel)}</p>
                      <p>{p.poLine}: {load.linkedPurchaseOrderLineId ?? '—'}</p>
                      <p>{p.soLine}: {load.linkedSalesOrderLineId ?? '—'}</p>
                    </div>
                    <div className="mt-4 rounded-lg border border-border-1 bg-surface-2 px-4 py-4 text-sm text-text-2">
                      <p className="font-medium text-text-1">{p.recommendedAction}</p>
                      <p className="mt-1">{load.recommendedAction}</p>
                      {load.attentionReason ? (
                        <p className="mt-2 text-amber-700">{p.attentionReason}: {load.attentionReason}</p>
                      ) : null}
                      {load.blockingReason ? (
                        <p className="mt-2 text-red-600">{p.blockingReason}: {load.blockingReason}</p>
                      ) : null}
                    </div>
                    <LoadHoldActions
                      shipmentId={workspace.shipment.id}
                      loadId={load.id}
                      loadRef={load.loadRef}
                      operatorHoldReason={load.operatorHoldReason}
                      expectedRevision={workspace.shipment.revision}
                    />
                    {!normalized ? (
                      <>
                        <LoadPriorityActions
                          shipmentId={workspace.shipment.id}
                          loadId={load.id}
                          loadRef={load.loadRef}
                          operatorPriority={load.operatorPriority}
                        />
                        <LoadBucketActions
                          shipmentId={workspace.shipment.id}
                          loadId={load.id}
                          loadRef={load.loadRef}
                          operatorBucket={load.operatorBucket}
                        />
                      </>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </article>

          <aside className="grid gap-6">
            <article className="rounded-lg border border-cyan-200/70 bg-cyan-50/80 p-6 dark:border-cyan-900/40 dark:bg-cyan-950/30">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900 dark:text-cyan-300">{p.executionSummary}</p>
              <div className="mt-4 grid gap-2 text-sm text-text-2">
                <p>{p.dispatched}: {workspace.summary.dispatchedQty}</p>
                <p>{p.inTransit}: {workspace.summary.inTransitQty}</p>
                <p>{p.received}: {workspace.summary.receivedQty}</p>
                <p>{p.delivered}: {workspace.summary.deliveredQty}</p>
              </div>
              <div className="mt-4 grid gap-2 rounded-lg bg-white/80 px-4 py-4 text-sm text-text-2 dark:bg-white/5">
                <p>{p.loadsAwaitingDispatch}: {workspace.summary.loadsAwaitingDispatch}</p>
                <p>{p.loadsAwaitingReceipt}: {workspace.summary.loadsAwaitingReceipt}</p>
                <p>{p.loadsReadyForDelivery}: {workspace.summary.loadsReadyForDelivery}</p>
                <p>{p.blockedLoads}: {workspace.summary.blockedLoads}</p>
                <p>{p.loadsOnHold}: {workspace.summary.loadsOnHold}</p>
                <p>{p.loadsRequiringAttention}: {workspace.summary.loadsRequiringAttention}</p>
                <p>{p.completedLoads}: {workspace.summary.completedLoads}</p>
                <p>{p.expeditedLoads}: {workspace.summary.expeditedLoads}</p>
                <p>{p.deferredLoads}: {workspace.summary.deferredLoads}</p>
                <p>{p.customerPriorityLoads}: {workspace.summary.customerPriorityLoads}</p>
                <p>{p.exceptionLoads}: {workspace.summary.exceptionLoads}</p>
              </div>
              {workspace.linkedSalesOrder ? (
                <div className="mt-4 rounded-lg bg-white/80 px-4 py-4 text-sm text-text-2 dark:bg-white/5">
                  <p className="font-medium text-text-1">{p.linkedSalesOrder}</p>
                  <p>{workspace.linkedSalesOrder.orderNo}</p>
                  <p>{workspace.linkedSalesOrder.customerCompanyName}</p>
                  <StatusBadge value={workspace.linkedSalesOrder.status} labelMap={SALES_ORDER_STATUS_LABEL} />
                </div>
              ) : null}
              <div className="mt-4 grid gap-4">
                {!normalized ? (
                  <ShipmentScanReceiptForm
                    shipmentId={workspace.shipment.id}
                    loads={workspace.loads}
                  />
                ) : null}
                {!normalized || workspace.capabilities?.canDispatch ? (
                  <ShipmentExecutionForm
                    shipmentId={workspace.shipment.id}
                    mode="dispatch"
                    loads={workspace.loads}
                    expectedRevision={workspace.shipment.revision}
                  />
                ) : null}
                {workspace.shipment.direction !== 'outgoing' &&
                (!normalized || workspace.capabilities?.canReceive) ? (
                  <ShipmentExecutionForm
                    shipmentId={workspace.shipment.id}
                    mode="receipt"
                    loads={workspace.loads}
                    expectedRevision={workspace.shipment.revision}
                  />
                ) : null}
                {workspace.shipment.direction !== 'incoming' &&
                (!normalized || workspace.capabilities?.canDeliver) ? (
                  <ShipmentExecutionForm
                    shipmentId={workspace.shipment.id}
                    mode="delivery"
                    loads={workspace.loads}
                    expectedRevision={workspace.shipment.revision}
                  />
                ) : null}
                <ShipmentStatusForm
                  shipmentId={workspace.shipment.id}
                  copy={p.statusMutation}
                  currentStatus={workspace.shipment.status}
                  customsState={workspace.shipment.customsState}
                  nextAction={workspace.shipment.nextAction}
                  expectedRevision={workspace.shipment.revision}
                  normalized={normalized}
                  canClose={workspace.capabilities?.canClose ?? false}
                />
              </div>
            </article>

            {normalized ? (
              <ShipmentDiscrepancyPanel
                shipmentId={workspace.shipment.id}
                loads={workspace.loads}
                discrepancies={workspace.discrepancies ?? []}
                expectedRevision={workspace.shipment.revision}
                canReport={workspace.capabilities?.canReportDiscrepancy ?? true}
              />
            ) : null}

            <ShipmentDocumentsPanel
              shipmentId={shipmentId}
              initialDocuments={generatedDocuments.items}
            />

            <article className="card-surface rounded-lg border p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.relatedMovements}</p>
                <Link href="/app/inventory-movements" className="text-sm font-medium text-text-2 underline-offset-4 hover:underline">{p.openAllMovements}</Link>
              </div>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {relatedMovements.items.length > 0 ? relatedMovements.items.map((movement) => (
                  <Link key={movement.id} href={`/app/inventory-movements/${movement.id}`} className="rounded-lg border border-border-1 bg-surface-2 px-4 py-3 transition hover:border-text-1 hover:bg-surface-2">
                    <p className="font-medium text-text-1">{movement.movementNo}</p>
                    <p>{humanize(movement.movementType)} | {movement.quantity} {movement.uom}</p>
                    <p>{new Date(movement.effectiveAt).toLocaleString('en-GB')}</p>
                  </Link>
                )) : <p className="rounded-lg border border-dashed border-border-1 px-4 py-3 text-text-3">{p.noMovements}</p>}
              </div>
            </article>

            <article className="card-surface rounded-lg border p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.receiptLog}</p>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {workspace.receipts.length > 0 ? workspace.receipts.map((item) => (
                  <div key={item.id} className="rounded-lg border border-border-1 bg-surface-2 px-4 py-3">
                    <p className="font-medium text-text-1">{item.eventType} | {item.quantity} {item.uom}</p>
                    <p>{item.loadRef} | {item.productName}</p>
                    <p>{item.location}</p>
                    <p>{item.note}</p>
                    <p>{new Date(item.recordedAt).toLocaleString('en-GB')}</p>
                  </div>
                )) : <p className="rounded-lg border border-dashed border-border-1 px-4 py-3 text-text-3">{p.noPostings}</p>}
              </div>
            </article>

            <article className="card-surface rounded-lg border p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.milestones}</p>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {workspace.milestones.map((item) => (
                  <div key={item.code} className="rounded-lg border border-border-1 bg-surface-2 px-4 py-3">
                    <p className="font-medium text-text-1">{item.label}</p>
                    <StatusBadge value={item.status} />
                    <p>{new Date(item.at).toLocaleString('en-GB')}</p>
                  </div>
                ))}
              </div>
            </article>

            <ShipmentQualityPanel workspace={workspace} token={token} locale={locale}/>
            <TasksSection
              entityParam="shipmentId"
              entityId={workspace.shipment.id}
              prefill={{ shipmentId: workspace.shipment.id, shipmentNo: workspace.shipment.shipmentNo }}
            />
            <article className="card-surface rounded-lg border p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.timeline}</p>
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

        {workspace.shipment.externalSource && <ExternalSourceEvidence kind="shipment" id={shipmentId} number={workspace.shipment.shipmentNo} locale={locale} source={workspace.shipment.externalSource.snapshot} />}
        <LandedCostSection
          entityType="shipment"
          entityId={shipmentId}
          entityNo={workspace.shipment.shipmentNo}
          token={token}
          canManage={canManage}
        />
      </section>
    </main>
  );
}
