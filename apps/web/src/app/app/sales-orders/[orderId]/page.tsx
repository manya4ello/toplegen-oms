import { SupplierOrderTierSummary } from "@/components/supplier-price-schedule";
import { ExternalHistoryDetail } from '@/components/external-history-detail';
import { extractionActionsCopy } from '@/lib/i18n';
import { isExternalHistory } from '@/lib/external-intake';
import Link from 'next/link';
import { ParticipantsSummary } from '@/components/transaction-participants';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { SupplierTierSummaryData, SalesOrderWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { CustomerPoBuyerPanel } from '@/components/customer-po-buyer-panel';
import { getServerLocale } from '@/lib/server-locale';
import { StatusBadge } from '@/components/status-badge';
import { DocumentChain, type DocumentChainNode } from '@/components/document-chain';
import { PathStepper, type PathStep } from '@/components/path-stepper';
import { QUOTATION_STATUS_LABEL, SALES_ORDER_STATUS_LABEL, SHIPMENT_STATUS_LABEL } from '@/lib/labels';
import { ApprovePriceChangeButton } from './approve-price-change-button';
import { SalesOrderActions } from './sales-order-actions';
import { SalesOrderNotes } from './sales-order-notes';
import { salesOrderNotesCopy } from '../sales-order-notes-copy';
import { CreateReturnButton } from './create-return-button';
import { SalesOrderLinesGrid } from './sales-order-lines-grid';
import { OrderQualityPanel } from '@/components/delivery-quality-panels';
import { ComposeEmailButton } from '@/components/compose-email-button';
import { TasksSection } from '@/components/tasks-section';
import { EntitySummaryCard } from '@/components/entity-summary-card';
import { EntityAttachments } from '@/components/entity-attachments';
import { DocumentaryOrderLink } from '@/components/documentary-sales-order-links';

export async function generateMetadata({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  return { title: `Order ${orderId} | Toplegen` };
}

export default async function SalesOrderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ orderId: string }>;
  searchParams: Promise<{ sourceUpload?: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { locale, t } = await getServerLocale();
  const p = t.pages.salesOrderDetail;
  const scopesCopy = extractionActionsCopy[locale];

  const { orderId } = await params;
  const query = await searchParams;

  let workspace: SalesOrderWorkspace;

  try {
    workspace = await apiFetch<SalesOrderWorkspace>(
      `/sales-orders/${orderId}/workspace`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  if (isExternalHistory(workspace.order)) {
    return <><ExternalHistoryDetail kind="sales_order" id={orderId} number={workspace.order.orderNo} source={workspace.order.historicalFacts?.source ?? {}} locale={locale} />
      <div className="mx-auto max-w-6xl px-4 pb-6"><DocumentaryOrderLink id={orderId} /></div></>;
  }


  // FEAT-076 — PathStepper for sales-order lifecycle.
  // Map fine-grained API statuses onto coarse stepper buckets:
  //   draft (0) → step 0
  //   confirmed (1) → step 1
  //   partially_sourced/fully_sourced (2-3) → step 2
  //   partially_fulfilled/fulfilled (4-5) → step 3
  //   closed (6) → step 4
  const SO_ORDER = ['draft', 'confirmed', 'partially_sourced', 'fully_sourced', 'partially_fulfilled', 'fulfilled', 'closed'] as const;
  const soIdx = SO_ORDER.indexOf(workspace.order.status as typeof SO_ORDER[number]);
  const stepIdxMap = [0, 1, 2, 2, 3, 3, 4];
  const currentStep = soIdx >= 0 ? stepIdxMap[soIdx] ?? 0 : 0;
  const isCancelled = workspace.order.status === 'cancelled';
  const baseOrderSteps: PathStep[] = [
    { id: 'draft',     label: 'Draft',     state: 'pending' },
    { id: 'confirmed', label: 'Confirmed', state: 'pending' },
    { id: 'sourced',   label: 'Sourced',   state: 'pending' },
    { id: 'fulfilled', label: 'Fulfilled', state: 'pending' },
    { id: 'closed',    label: 'Closed',    state: 'pending' },
  ];
  const orderLifecycleSteps: PathStep[] = baseOrderSteps.map((s, i) => {
    if (isCancelled) {
      return { ...s, state: i === 0 ? 'completed' : 'skipped' };
    }
    if (i < currentStep) return { ...s, state: 'completed' };
    if (i === currentStep) return { ...s, state: 'current' };
    return s;
  });

  // FEAT-074 — DocumentChain: RFQ (via quotation) → Quotation → Order (current) → Shipment(s) → Invoice
  const shipments = Array.isArray(workspace.linkedShipments) ? workspace.linkedShipments : [];
  const linkedQuotation = workspace.linkedQuotation;
  let sourceLines: Array<{ id: string; quantity: number; awards: Array<{ awardId: string; supplierValidUntil: string | null;
    tierPricingBasis: (SupplierTierSummaryData & { currency: string }) | null }> }> = [];
  if (linkedQuotation && workspace.order.sourceQuotationRevisionId && workspace.lines.some(line => line.sourceQuotationLineId)) {
    try {
      const sourceId = encodeURIComponent(workspace.order.sourceQuotationRevisionId);
      sourceLines = await apiFetch<typeof sourceLines>(`/quotations/${encodeURIComponent(linkedQuotation.id)}/revisions/${sourceId}/supplier-tiers`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (error) {
      if (!(error instanceof ApiError) || ![403,404].includes(error.status)) throw error;
    }
  }
  const chainNodes: DocumentChainNode[] = [
    ...(linkedQuotation
      ? [{
          type: 'quotation' as const,
          id: linkedQuotation.id,
          no: linkedQuotation.quotationNo,
          status: linkedQuotation.status,
          href: `/app/quotations/${linkedQuotation.id}`,
          state: 'completed' as const,
        }]
      : []),
    {
      type: 'sales_order',
      id: workspace.order.id,
      no: workspace.order.orderNo,
      status: workspace.order.status,
      state: 'current',
    },
    shipments.length > 0
      ? (shipments.length === 1
          ? {
              type: 'shipment' as const,
              id: shipments[0]!.id,
              no: shipments[0]!.shipmentNo,
              status: shipments[0]!.status,
              href: `/app/shipments/${shipments[0]!.id}`,
              state: 'completed' as const,
            }
          : {
              type: 'shipment' as const,
              countBadge: shipments.length,
              href: `/app/shipments?linkedSalesOrderNo=${encodeURIComponent(workspace.order.orderNo)}`,
              state: 'completed' as const,
            })
      : { type: 'shipment' as const, state: 'planned' as const },
    { type: 'invoice', state: 'planned' },
  ];

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="card-surface flex flex-col gap-4 rounded-lg border p-6 md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
              {p.eyebrow}
            </p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em] text-balance text-text-1">
              {workspace.order.orderNo}
            </h1>
            <p className="max-w-2xl text-sm leading-6 text-text-2">
              {workspace.order.customerCompanyName} | {workspace.order.balanceSummary}
            </p>
          </div>
          <div className="flex gap-2">
            <Link
              href="/app/sales-orders"
              className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
            >
              {p.backToList}
            </Link>
            <ComposeEmailButton
              entityType="sales_order"
              entityId={workspace.order.id}
              entityRef={workspace.order.orderNo}
              defaultSubject={`Re: Order ${workspace.order.orderNo}`}
            />
            <CreateReturnButton
              orderId={workspace.order.id}
              orderNo={workspace.order.orderNo}
              customerCompanyName={workspace.order.customerCompanyName}
              lines={(workspace.lines ?? []).map((l) => ({
                productName: l.productName ?? l.requestedText ?? '',
                uom: l.uom,
                deliveredQty: l.deliveredQty,
              }))}
            />
            {linkedQuotation ? (
              <Link
                href={`/app/quotations/${linkedQuotation.id}`}
                className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
              >
                {p.openQuotation}
              </Link>
            ) : null}
          </div>
        </header>

        {workspace.order.poBuyer && !workspace.order.companyId && <CustomerPoBuyerPanel order={workspace.order} />}
        <DocumentChain nodes={chainNodes} />
        {workspace.order.commitmentSnapshot?.authorizationScopes?.length ? (
          <section className="min-w-0 space-y-3 border border-border-1 bg-surface p-3" aria-label={scopesCopy.initial}>
            {workspace.order.commitmentSnapshot.authorizationScopes.map((scope, index) => <div key={index} className="min-w-0 space-y-1 text-sm">
              <h3 className="font-semibold">{scope.kind === 'initial' ? scopesCopy.initial : scopesCopy.append}</h3>
              <p>{scope.decision === 'approved' ? scopesCopy.approved : scopesCopy.not_required}: <bdi>{scope.reason}</bdi></p>
              <p>{scopesCopy.actor}: <bdi>{scope.actorName || scope.actorUserId || scopesCopy.unknown}</bdi> · {scopesCopy.date}: <bdi>{scope.at || scopesCopy.unknown}</bdi></p>
              <p>{scopesCopy.amount}: <bdi>{scope.amount} {scope.currencyCode}</bdi></p>
              <ul>{scope.lineIds.map(id => <li key={id} className="break-words"><bdi>{workspace.lines.find(line => line.id === id)?.productName || workspace.lines.find(line => line.id === id)?.requestedText || id}</bdi></li>)}</ul>
              {typeof scope.source?.threadId === 'string' ? <Link className="text-accent-hover underline" href={`/app/inbox?thread=${encodeURIComponent(scope.source.threadId)}&messageId=${encodeURIComponent(typeof scope.source.messageId === 'string' ? scope.source.messageId : '')}`}>{scopesCopy.source}</Link> : <p>{scopesCopy.fields.sourceReference}: <bdi>{typeof scope.source?.sourceReference === 'string' ? scope.source.sourceReference : scopesCopy.unknown}</bdi></p>}
            </div>)}
          </section>
        ) : null}
        <PathStepper steps={orderLifecycleSteps} />

        <EntitySummaryCard entityType="salesOrder" entityId={orderId} />
        <ParticipantsSummary value={workspace.order.participants} />

        <section className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <article className="card-surface rounded-lg border p-6">
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
                  {p.commercialStatus}
                </p>
                {workspace.order.lockedPricesJson ? (
                  <div className="mb-4 flex items-center gap-2 rounded-full bg-amber-50 border border-amber-200 px-3 py-1 text-xs text-amber-700 w-fit">
                    <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M10 1a4.5 4.5 0 00-4.5 4.5V9H5a2 2 0 00-2 2v6a2 2 0 002 2h10a2 2 0 002-2v-6a2 2 0 00-2-2h-.5V5.5A4.5 4.5 0 0010 1zm3 8V5.5a3 3 0 10-6 0V9h6z" clipRule="evenodd" /></svg>
                    {p.pricesLocked}{workspace.order.pricesLockedAt ? ` since ${new Date(workspace.order.pricesLockedAt).toLocaleDateString('en-GB')}` : ''}
                  </div>
                ) : null}

                {workspace.order.priceUnlockRequestedBy ? (
                  <div className="mb-4 rounded-lg border border-orange-200 bg-orange-50 p-4">
                    <p className="text-sm font-medium text-orange-800">{p.pricesPriceChangeApproval}</p>
                    <p className="text-xs text-orange-600">{p.requestedBy} {workspace.order.priceUnlockRequestedBy}</p>
                    <ApprovePriceChangeButton orderId={workspace.order.id} />
                  </div>
                ) : null}

                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  <StatusBadge value={workspace.order.status} labelMap={SALES_ORDER_STATUS_LABEL} />
                  <p>{p.customer}: {workspace.order.customerCompanyName}</p>
                  <p>{p.endCustomer}: {workspace.order.endCustomerName ?? '—'}</p>
                  <p>{p.owner}: {workspace.order.responsibleUser}</p>
                  {workspace.order.sourceIssuedAt ? (
                    <p>{p.sourceIssuedAt}: {new Date(`${workspace.order.sourceIssuedAt.slice(0, 10)}T00:00:00Z`).toLocaleDateString(locale === 'he' ? 'he-IL' : locale === 'ru' ? 'ru-RU' : 'en-GB', { timeZone: 'UTC' })}</p>
                  ) : null}
                  <p>{p.promisedDate}: {workspace.order.promisedDate ? new Date(workspace.order.promisedDate).toLocaleDateString('en-GB', { timeZone: 'UTC' }) : workspace.order.sourceType === 'customer_purchase_order' ? salesOrderNotesCopy[locale].unconfirmed : '—'}</p>
                  <p>{p.paymentTerms}: {workspace.order.paymentTerms}</p>
                  <p>{p.incoterm}: {workspace.order.incoterm}</p>
                  <p>{p.total}: {workspace.order.totalAmount}</p>
                  {workspace.order.commissionPct != null && (
                    <p>{p.commission}: {workspace.order.commissionPct}% ({workspace.order.commissionAmount ?? '—'})</p>
                  )}
                </div>

                {/* Commission split */}
                {workspace.order.commissionSplit && workspace.order.commissionSplit.length > 0 && (
                  <div className="mt-3 rounded-lg card-surface border p-4">
                    <p className="font-mono text-[10px] uppercase tracking-widest text-text-3">{p.commissionSplit}</p>
                    <div className="mt-2 grid gap-1 text-sm text-text-2">
                      {workspace.order.commissionSplit.map((s) => (
                        <div key={s.userId} className="flex justify-between">
                          <span>{s.userName} ({s.role})</span>
                          <span className="font-medium">{s.pct}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Margin plan vs actual */}
                <div className="mt-4 rounded-lg card-surface border p-4 space-y-2">
                  <p className="font-mono text-[10px] uppercase tracking-widest text-text-3">{p.margin}</p>
                  <div className="flex gap-6">
                    <div>
                      <p className="text-xs text-text-3">{p.planned}</p>
                      <p className="text-lg font-semibold">
                        {workspace.order.plannedMarginPct != null ? `${workspace.order.plannedMarginPct}%` : '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-text-3">{p.actual}</p>
                      <p className={`text-lg font-semibold ${
                        workspace.order.actualMarginPct != null && workspace.order.plannedMarginPct != null &&
                        workspace.order.actualMarginPct < workspace.order.plannedMarginPct ? 'text-red-600' : 'text-green-700'
                      }`}>
                        {workspace.order.actualMarginPct != null ? `${workspace.order.actualMarginPct}%` : '—'}
                      </p>
                    </div>
                    {workspace.order.actualMarginPct != null && workspace.order.plannedMarginPct != null && (
                      <div>
                        <p className="text-xs text-text-3">{p.deviation}</p>
                        <p className="text-lg font-semibold">
                          {(workspace.order.actualMarginPct - workspace.order.plannedMarginPct).toFixed(1)}pp
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
                  {p.executionCounters}
                </p>
                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  <p>{p.reserved}: {workspace.fulfillment.reservedQty}</p>
                  <p>{p.procured}: {workspace.fulfillment.procuredQty}</p>
                  <p>{p.delivered}: {workspace.fulfillment.deliveredQty}</p>
                  <p>{p.open}: {workspace.fulfillment.openQty}</p>
                </div>
                <div className="mt-4 rounded-lg border border-cyan-200 bg-cyan-50 px-4 py-4 text-sm leading-6 text-cyan-950 dark:border-cyan-900/40 dark:bg-cyan-950/30 dark:text-cyan-300">
                  {workspace.order.nextAction}
                </div>
                <div className="mt-4">
                  <SalesOrderActions
                    buyerUnresolved={!!workspace.order.poBuyer && !workspace.order.companyId}
                    orderId={workspace.order.id}
                    status={workspace.order.status}
                    promisedDate={workspace.order.promisedDate}
                  />
                </div>
              </div>
            </div>

            <div className="mt-8">
              <SalesOrderNotes key={workspace.order.id} orderId={workspace.order.id} notes={workspace.order.notes ?? ''}
                updatedAt={workspace.order.notesUpdatedAt} editable={workspace.order.canEditNotes === true} />
            </div>
            <div className="mt-8">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
                {p.orderLines}
              </p>
              <div className="mt-4">
                <SalesOrderLinesGrid lines={Array.isArray(workspace.lines) ? workspace.lines : []} />
              </div>
              <div className="mt-6 grid gap-4">
                {workspace.lines.map((line) => (
                  <div
                    key={line.id}
                    className="rounded-lg border border-border-1 bg-surface-2 px-5 py-5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-lg font-semibold text-text-1">
                        {line.requestedText}
                      </p>
                      <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-amber-950">
                        {line.quantity} {line.uom}
                      </span>
                    </div>
                    <div className="mt-4 grid gap-2 text-sm text-text-2 md:grid-cols-2">
                      <p>{p.product}: {line.productName ?? p.notInCatalog}</p>
                      <p>{p.unitPrice}: {line.unitPrice}</p>
                      {sourceLines.filter(item => item.id === line.sourceQuotationLineId).flatMap(source =>
                        source.awards.map(award => award.tierPricingBasis && <SupplierOrderTierSummary key={award.awardId}
                          award={{ tierPricingBasis: award.tierPricingBasis, supplierValidUntil: award.supplierValidUntil }}
                          quantity={source.awards.length === 1 ? String(line.quantity) : undefined}
                          splitChanged={source.awards.length > 1 && line.quantity !== source.quantity} />))}
                      <p>{p.reservedProcured}: {line.reservedQty} / {line.procuredQty}</p>
                      <p>{p.shippedDelivered}: {line.shippedQty} / {line.deliveredQty}</p>
                      <p>{p.deliveredOpen}: {line.deliveredQty} / {line.openQty}</p>
                      {line.backOrderQty > 0 && (
                        <p className="font-medium text-amber-700">{p.backOrder}: {line.backOrderQty} {line.uom}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </article>

          <aside className="grid gap-6">
            <DocumentaryOrderLink id={orderId} />
            {query.sourceUpload === 'failed' ? (
              <div role="alert" className="rounded-lg border border-tone-warning-bd bg-tone-warning-bg px-4 py-3 text-sm leading-6 text-tone-warning-fg">
                {p.sourceDocumentUploadFailed}
              </div>
            ) : null}
            <EntityAttachments
              entityType="sales_order"
              entityId={workspace.order.id}
              entityLabel={workspace.order.orderNo}
              title={p.sourceDocuments}
              description={p.sourceDocumentsHint}
              emptyText={p.noSourceDocuments}
              uploadLabel={p.uploadSourceDocument}
              defaultCategory="signed_document"
              defaultNotes="Original customer commitment document"
            />
            {linkedQuotation ? (
              <article className="rounded-lg border border-cyan-200/70 bg-cyan-50/80 p-6 dark:border-cyan-900/40 dark:bg-cyan-950/30">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900 dark:text-cyan-300">
                  {p.linkedQuotation}
                </p>
                <div className="mt-4 grid gap-2 text-sm text-text-2">
                  <p>{linkedQuotation.quotationNo}</p>
                  <StatusBadge value={linkedQuotation.status} labelMap={QUOTATION_STATUS_LABEL} />
                  <p>{p.revision}: R{linkedQuotation.currentRevisionNo}</p>
                </div>
              </article>
            ) : (
              <article className="rounded-card border border-border-1 bg-surface p-5">
                <p className="text-xs font-semibold text-text-2">{p.commitmentEvidence}</p>
                <dl className="mt-3 grid gap-2 text-sm text-text-2">
                  <div>
                    <dt className="text-text-3">{p.sourceType}</dt>
                    <dd className="font-medium text-text-1">
                      {workspace.order.sourceType
                        ? ((t.pages.salesOrders.createOrder.sourceTypes as Record<string, string>)[workspace.order.sourceType]
                          ?? workspace.order.sourceType.replaceAll('_', ' '))
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-text-3">{p.sourceReference}</dt>
                    <dd className="font-medium text-text-1">{workspace.order.sourceReference ?? '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-text-3">{p.approvalBasis}</dt>
                    <dd className="text-text-1">{workspace.order.approvalContext?.reason ?? '—'}</dd>
                  </div>
                </dl>
              </article>
            )}
            <article className="rounded-lg card-surface border p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
                  {p.linkedShipments}
                </p>
                <Link href="/app/shipments" className="text-sm font-medium text-text-2 underline-offset-4 hover:underline">
                  {p.openAll}
                </Link>
              </div>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {workspace.linkedShipments.length > 0 ? (
                  workspace.linkedShipments.map((shipment) => (
                    <Link
                      key={shipment.id}
                      href={`/app/shipments/${shipment.id}`}
                      className="rounded-lg border border-border-1 bg-surface-2 px-4 py-3 transition hover:border-text-1 hover:bg-surface-2"
                    >
                      <p className="font-medium text-text-1">{shipment.shipmentNo}</p>
                      <StatusBadge value={shipment.status} labelMap={SHIPMENT_STATUS_LABEL} />
                      <p>{p.eta}: {shipment.etaDate ? new Date(shipment.etaDate).toLocaleDateString('en-GB') : '—'}</p>
                    </Link>
                  ))
                ) : (
                  <p className="rounded-lg border border-dashed border-border-1 px-4 py-3 text-text-3">
                    {p.noShipment}
                  </p>
                )}
              </div>
            </article>
            <OrderQualityPanel workspace={workspace} token={token} locale={locale}/>
            <TasksSection
              entityParam="salesOrderId"
              entityId={workspace.order.id}
              prefill={{ salesOrderId: workspace.order.id, salesOrderNo: workspace.order.orderNo }}
            />
            <article className="rounded-lg card-surface border p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
                {p.timeline}
              </p>
              <div className="mt-4 grid gap-3 text-sm text-text-2">
                {workspace.timeline.map((item) => (
                  <div
                    key={`${item.at}-${item.label}`}
                    className="rounded-lg border border-border-1 bg-surface-2 px-4 py-3"
                  >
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
