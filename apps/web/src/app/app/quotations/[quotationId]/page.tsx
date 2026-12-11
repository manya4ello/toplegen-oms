import { supplierCatalogChanged } from '@/lib/supplier-tier-catalog';
import type { LinePriceItem } from '@/lib/domain';
import { SupplierTierSummary } from "@/components/supplier-price-schedule";
import { requestQuantityCopy } from '@/lib/request-quantity';
import Link from 'next/link';
import { DocumentaryRelatedOrders } from '@/components/documentary-sales-order-links';
import { ParticipantsEditor, ParticipantsSummary } from '@/components/transaction-participants';
import { notFound, redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { VatRulesWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { StatusBadge } from '@/components/status-badge';
import { DocumentChain, type DocumentChainNode } from '@/components/document-chain';
import { PathStepper, type PathStep } from '@/components/path-stepper';
import {
  DetailViewShell,
  DetailViewHeader,
  PropertiesPanel,
  RightRailSection,
  type PropertyRow,
} from '@/components/detail-shell';
import {
  DetailTabPanel,
  DetailTabs,
  resolveActiveTab,
  type DetailTab,
} from '@/components/detail-tabs';
import { getDir } from '@/lib/i18n';
import { PriceWaterfall } from './price-waterfall';
import { ConvertToOrderButton } from './convert-to-order-button';
import { DocumentStatusForm, QuotationLegalStatusForm } from './document-status-form';
import { GeneratedDocumentsPanel } from './generated-documents-panel';
import { QuotationActions } from './quotation-actions';
import { QuotationDeliveryPanel } from './quotation-delivery-panel';
import { loadQuotationPageData } from './quotation-page-loader';
import { QuotationLinesGrid } from './quotation-lines-grid';
import { QuotationVatRuleForm } from './quotation-vat-rule-form';
import { buildQuotationEditorRows, serializeQuotationRows } from './quotation-line-layout';
import { quotationStatusAxesConflict } from './quotation-status-axes';
import {
  formatQuotationDate,
  formatQuotationMoney,
  formatQuotationNumber,
  localizedQuotationTimelineLabel,
  localizedQuotationCustomerMessage,
  quotationApprovalPolicyCopy,
  quotationPageCapabilities,
  replaceCopyToken,
} from './quotation-page-localization';

export async function generateMetadata({ params }: { params: Promise<{ quotationId: string }> }) {
  const { quotationId } = await params;
  const { t } = await getServerLocale();
  return { title: `${t.pages.quotationDetail.metadataTitle} ${quotationId} | Toplegen` };
}

const SURFACE = {
  background: 'var(--bg-surface)',
  borderColor: 'var(--border-1)',
} as const;

const ACTION_BASE =
  'inline-flex h-[30px] items-center rounded-input px-3 text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

function SectionCard({
  title,
  id,
  aside,
  children,
}: {
  title: string;
  id?: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="overflow-hidden rounded-card border" style={SURFACE}>
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-1)' }}
      >
        <h2 className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * FEAT-138: the quotation was an internal cockpit wearing a customer document's
 * name. The lines were rendered twice — once as a grid, then again as a stack
 * of cards each unfolding our cost baseline and margin — while approval,
 * recalculation, revisions and conversion all competed for the same corner, and
 * the one thing a customer actually needs, the payment terms, was never shown
 * at all even though the revision carried it.
 *
 * It is three documents now, one per audience. `proposal` is what the customer
 * receives: the lines once, the money totalled, the terms stated, and the send.
 * `internal` is our side of it — margin, approval, revisions. `activity` is the
 * record. Nothing was removed; it was sorted.
 */
export default async function QuotationDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ quotationId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { locale, t } = await getServerLocale();
  const p = t.pages.quotationDetail;
  const dir = getDir(locale);

  const { quotationId } = await params;
  const { tab: requestedTab } = await searchParams;

  const pageData = await loadQuotationPageData(quotationId, token);
  if (pageData.kind === 'not_found') {
    notFound();
  }
  const {
    workspace,
    documents,
    alerts,
    pricingPreview,
    generatedDocuments,
    deliveryContext,
    currentUser,
  } = pageData;
  const {
    canManageQuotation,
    canDeliverQuotation,
    canGenerateDocuments,
    canEditLinkedDocuments,
    canConvertToOrder,
    canReadSalesOrder,
    canReadRfq,
  } = quotationPageCapabilities(currentUser.permissions);
  const approvalPolicy = quotationApprovalPolicyCopy(pricingPreview, p);

  const revision = workspace.currentRevision;
  let vatRules: VatRulesWorkspace | null = null;
  if (canManageQuotation && revision.status === 'draft') {
    try {
      vatRules = await apiFetch<VatRulesWorkspace>('/quotations/vat-rules', {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // The calculation remains visible; never pretend that no rules exist.
    }
  }
  const lines = Array.isArray(revision?.lines) ? revision.lines : [];
  const catalogProducts = new Map<string, Set<string>>();
  for (const row of lines) {
    for (const award of row.pricingBasisSnapshot?.awards ?? []) {
      const productId = award.tierPricingBasis?.supplierProductId;
      if (!productId || !award.supplierCompanyId) continue;
      const products = catalogProducts.get(award.supplierCompanyId) ?? new Set<string>();
      products.add(productId);
      catalogProducts.set(award.supplierCompanyId, products);
    }
  }
  const catalogPrices = new Map<string, LinePriceItem>();
  await Promise.all(Array.from(catalogProducts, async ([supplierCompanyId, products]) => {
    const qs = new URLSearchParams({ supplierCompanyId });
    for (const productId of products) qs.append('productIds', productId);
    const current = await apiFetch<LinePriceItem[]>(`/price-lists/line-prices?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => []);
    for (const item of current) catalogPrices.set(`${supplierCompanyId}:${item.productId}`, item);
  }));
  const quantityCopy = requestQuantityCopy[locale];
  const readinessBlocker = lines.some(line => line.quantity === null)
    ? { code: 'QUOTATION_QUANTITY_REQUIRED', message: quantityCopy.requiredBeforeIssue }
    : lines.some(line => line.requiresExplicitPrice)
      ? { code: 'QUOTATION_PRICE_REQUIRED', message: quantityCopy.priceRequired }
      : null;
  const availableDelivery = deliveryContext && readinessBlocker ? {
    ...deliveryContext,
    blockers: [readinessBlocker, ...deliveryContext.blockers.filter(blocker => blocker.code !== readinessBlocker.code)],
  } : deliveryContext;
  const priceOverrideRowsCommand = {
    revisionId: revision.revisionId,
    revisionNo: revision.revisionNo,
    baseSnapshotHash: workspace.currentRevisionSnapshotHash,
    rows: serializeQuotationRows(buildQuotationEditorRows(lines, revision.layoutRows, false)),
  };
  const revisionHistory = Array.isArray(workspace.revisions) ? workspace.revisions : [];
  const linkedDocuments = Array.isArray(documents?.items) ? documents.items : [];
  const alertItems = Array.isArray(alerts?.items) ? alerts.items : [];
  const timeline = Array.isArray(workspace.timeline) ? workspace.timeline : [];
  const generatedItems = Array.isArray(generatedDocuments?.items)
    ? generatedDocuments.items
    : [];
  const pricingLines = Array.isArray(pricingPreview?.lines) ? pricingPreview.lines : [];

  const legalStatus =
    workspace.quotation.documentLegalStatus?.documentStatusLegal ?? 'draft';
  const statusConflict = quotationStatusAxesConflict(
    workspace.quotation.status,
    legalStatus,
  );
  // `documentStatus` carries the legal status labels flat alongside its form
  // copy, so the lookup is by key rather than through a nested map.
  const legalStatusLabel =
    (p.documentStatus as Record<string, string>)[legalStatus] ?? legalStatus;

  // FEAT-076 — PathStepper for quotation lifecycle
  const STATUS_ORDER = ['draft', 'pending_approval', 'approved', 'sent', 'accepted'] as const;
  const currentIdx = STATUS_ORDER.indexOf(workspace.quotation.status as typeof STATUS_ORDER[number]);
  const isTerminalNonSuccess = workspace.quotation.status === 'rejected' || workspace.quotation.status === 'expired';
  const baseSteps: PathStep[] = [
    { id: 'draft',            label: p.lifecycle.draft,           state: 'pending' },
    { id: 'pending_approval', label: p.lifecycle.pendingApproval, state: 'pending' },
    { id: 'approved',         label: p.lifecycle.approved,        state: 'pending' },
    { id: 'sent',             label: p.lifecycle.sent,            state: 'pending' },
    { id: 'accepted',         label: p.lifecycle.accepted,        state: 'pending' },
  ];
  const lifecycleSteps: PathStep[] = baseSteps.map((s, i) => {
    if (isTerminalNonSuccess) {
      return { ...s, state: i < 3 ? 'completed' : 'skipped' };
    }
    if (currentIdx < 0) return s;
    if (i < currentIdx) return { ...s, state: 'completed' };
    if (i === currentIdx) return { ...s, state: 'current' };
    return s;
  });

  // FEAT-074 — DocumentChain: RFQ → Quotation (current) → Order → Shipment → Invoice
  const chainNodes: DocumentChainNode[] = [
    ...(workspace.linkedRfq
      ? [{
          type: 'rfq' as const,
          id: workspace.linkedRfq.id,
          no: workspace.linkedRfq.rfqNo,
          status: workspace.linkedRfq.status,
          href: canReadRfq ? `/app/rfqs/${workspace.linkedRfq.id}` : undefined,
          state: 'completed' as const,
        }]
      : []),
    {
      type: 'quotation',
      id: workspace.quotation.id,
      no: workspace.quotation.quotationNo,
      status: workspace.quotation.status,
      state: 'current',
    },
    workspace.linkedSalesOrder
      ? {
          type: 'sales_order' as const,
          id: workspace.linkedSalesOrder.id,
          no: workspace.linkedSalesOrder.orderNo,
          status: workspace.linkedSalesOrder.status,
          href: canReadSalesOrder
            ? `/app/sales-orders/${workspace.linkedSalesOrder.id}`
            : undefined,
          state: 'completed' as const,
        }
      : { type: 'sales_order' as const, state: 'planned' as const },
    { type: 'shipment' as const, state: 'planned' as const },
    { type: 'invoice' as const, state: 'planned' as const },
  ];

  const basePath = `/app/quotations/${workspace.quotation.id}`;
  const tabs: DetailTab[] = [
    { id: 'proposal', label: p.tabProposal, count: lines.length },
    { id: 'internal', label: p.tabInternal },
    {
      id: 'activity',
      label: p.tabActivity,
      count: linkedDocuments.length + alertItems.length + timeline.length,
    },
  ];
  const activeTab = resolveActiveTab(tabs, requestedTab);

  // The PDF the customer would receive, if one has been produced. When none has,
  // the header stays quiet rather than offering a button that does nothing —
  // generating it belongs to the documents panel, which says so in place.
  const latestPdf = generatedItems[0];

  // FEAT-141 — the tax position, always stated. `undetermined` is not the same
  // as zero-rated and must not read like it.
  const vat = pricingPreview.vat;
  const vatBasisLabel: Record<string, string> = {
    domestic: p.vatBasisDomestic,
    export: p.vatBasisExport,
    counterparty_rule: p.vatBasisCounterparty,
    rule_override: p.vatBasisOverride,
    undetermined: '',
  };
  const vatRowLabel =
    vat.basis === 'undetermined'
      ? p.vat
      : `${p.vat} ${formatQuotationNumber(vat.ratePct, locale)}% · ${
          vatBasisLabel[vat.basis] ?? ''
        }`;

  const totals: Array<{ label: string; value: string; strong?: boolean }> = [
    { label: p.subtotal, value: (formatQuotationMoney(revision.subtotal, locale) || p.notAvailable) },
    {
      label: vatRowLabel,
      value:
        vat.basis === 'undetermined'
          ? p.notAvailable
          : formatQuotationMoney(pricingPreview.vatAmount, locale),
    },
    {
      label: p.grandTotal,
      value: (formatQuotationMoney(pricingPreview.grandTotal, locale) || p.notAvailable),
      strong: true,
    },
    {
      label: p.validUntil,
      value: revision.validUntil ? formatQuotationDate(revision.validUntil, locale) : '—',
    },
    { label: p.paymentTerms, value: revision.paymentTerms || '—' },
    { label: p.incoterm, value: revision.incoterm || '—' },
  ];
  if (revision.exchangeRateAtQuote) {
    totals.push({
      label: p.exchangeRate,
      value: `1 ${revision.currencyCode} = ${formatQuotationNumber(Number(revision.exchangeRateAtQuote), locale, 4)} ILS`,
    });
  }

  const properties: PropertyRow[] = [
    {
      label: p.lifecycleAxis,
      value: <StatusBadge value={workspace.quotation.status} labelMap={p.quotationStatus} />,
    },
    { label: p.currentRevision, value: `R${workspace.quotation.currentRevisionNo}`, mono: true },
    { label: p.owner, value: workspace.quotation.responsibleUser },
    { label: p.currency, value: revision.currencyCode, mono: true },
    {
      label: p.grandTotal,
      value: (formatQuotationMoney(pricingPreview.grandTotal, locale) || p.notAvailable),
      mono: true,
    },
    {
      label: p.validUntil,
      value: revision.validUntil ? formatQuotationDate(revision.validUntil, locale) : '—',
      mono: true,
    },
    {
      label: p.approvalLabel,
      value: <StatusBadge value={workspace.quotation.approvalState} labelMap={p.approvalStatus} />,
    },
  ];

  const header = (
    // Sticky: the line grid runs long, and the number, the customer and the
    // total are the three facts you need at every scroll position.
    <div
      className="sticky top-0 z-20 -mx-6 border-b px-6 py-3"
      style={{ background: 'var(--bg-canvas)', borderColor: 'var(--border-1)' }}
    >
      <DetailViewHeader
        title={<span className="block [overflow-wrap:anywhere]">{workspace.quotation.quotationNo}</span>}
        status={<StatusBadge value={workspace.quotation.status} labelMap={p.quotationStatus} />}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span style={{ color: 'var(--text-1)' }}>
              {workspace.quotation.requesterCompanyName}
            </span>
            <span style={{ color: 'var(--text-3)' }}>
              · {p.validUntil}:{' '}
              {revision.validUntil ? formatQuotationDate(revision.validUntil, locale) : '—'}
            </span>
            <span className="tnum font-medium" style={{ color: 'var(--text-1)' }}>
              · {(formatQuotationMoney(pricingPreview.grandTotal, locale) || p.notAvailable)}
            </span>
          </span>
        }
        actions={
          <>
            {canManageQuotation && (
              <Link
                href={`${basePath}#lines`}
                className={`${ACTION_BASE} border`}
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-2)',
                  color: 'var(--text-1)',
                }}
              >
                {p.editLines}
              </Link>
            )}
            {latestPdf && (
              <a
                href={`/api/document-generation/${latestPdf.id}/pdf`}
                target="_blank"
                rel="noreferrer"
                className={`${ACTION_BASE} border`}
                style={{
                  background: 'var(--bg-surface)',
                  borderColor: 'var(--border-2)',
                  color: 'var(--text-1)',
                }}
              >
                {p.openPdf}
              </a>
            )}
            {canDeliverQuotation && (
              <Link
                href={`${basePath}#send`}
                className={ACTION_BASE}
                style={{ background: 'var(--accent)', color: 'var(--text-inverse)' }}
              >
                {p.sendAction}
              </Link>
            )}
            <Link
              href="/app/quotations"
              className={`${ACTION_BASE} border`}
              style={{
                background: 'var(--bg-surface)',
                borderColor: 'var(--border-2)',
                color: 'var(--text-2)',
              }}
            >
              {p.backToList}
            </Link>
          </>
        }
      />
    </div>
  );

  const rightRail = (
    <>
      <PropertiesPanel title={p.commercialSummary} rows={properties} />
      <DocumentaryRelatedOrders kind="quotations" id={quotationId} />
      <GeneratedDocumentsPanel
        quotationId={quotationId}
        initialDocuments={generatedItems}
        locale={locale}
        copy={p.documents}
        canGenerate={canGenerateDocuments && !readinessBlocker}
      />
      {statusConflict && (
        <RightRailSection title={p.legalAxis}>
          <p className="text-[12.5px] leading-5" style={{ color: 'var(--tone-attention-fg)' }}>
            {replaceCopyToken(
              replaceCopyToken(
                p.statusConflict,
                'legal',
                legalStatusLabel,
              ),
              'lifecycle',
              p.quotationStatus[workspace.quotation.status] ?? workspace.quotation.status,
            )}
          </p>
        </RightRailSection>
      )}
      <QuotationLegalStatusForm
        key={legalStatus}
        quotationId={workspace.quotation.id}
        revision={{ revisionId: revision.revisionId, revisionNo: revision.revisionNo, revisionSnapshotHash: workspace.currentRevisionSnapshotHash }}
        actorScope={currentUser.id}
        currentStatus={
          workspace.quotation.documentLegalStatus ?? { documentStatusLegal: 'draft' }
        }
        canEdit={canManageQuotation && !readinessBlocker}
        locale={locale}
        copy={p.documentStatus}
      />
    </>
  );

  return (
    <div dir={dir}>
      <DetailViewShell
        header={header}
        meta={
          <div className="flex flex-col gap-4">
            <DocumentChain
              nodes={chainNodes}
              ariaLabel={p.documentChainLabel}
              dir={dir}
              typeLabels={{
                rfq: p.chainTypes.rfq,
                quotation: p.chainTypes.quotation,
                sales_order: p.chainTypes.salesOrder,
                shipment: p.chainTypes.shipment,
                invoice: p.chainTypes.invoice,
              }}
              statusLabels={p.chainStatus}
            />
            <PathStepper steps={lifecycleSteps} ariaLabel={p.lifecycleStatus} dir={dir} />
            <DetailTabs
              tabs={tabs}
              activeId={activeTab}
              basePath={basePath}
              aria-label={p.sections}
            />
          </div>
        }
        rightRail={rightRail}
      >
        {activeTab === 'proposal' && (
          <DetailTabPanel>
            <ParticipantsEditor key={workspace.currentRevisionSnapshotHash} entity="quotations" id={workspace.quotation.id} value={revision.participants} actorScope={currentUser.id} revision={{ revisionId: revision.revisionId, revisionNo: revision.revisionNo, baseSnapshotHash: workspace.currentRevisionSnapshotHash }} canEdit={canManageQuotation && currentUser.permissions.includes('companies.read') && revision.status === 'draft' && !revision.sentAt} />
            <SectionCard
              title={p.revisionLines}
              id="lines"
              aside={
                <span className="tnum text-[11px]" style={{ color: 'var(--text-3)' }}>
                  {formatQuotationNumber(lines.length, locale, 0)}
                </span>
              }
            >
              {/* One grid. The nine cards that used to repeat these same lines
                  underneath — each with our cost baseline on it — are gone. */}
              <div className="p-3">
                <QuotationLinesGrid
                  quotationId={workspace.quotation.id}
                  revisionId={revision.revisionId}
                  revisionNo={revision.revisionNo}
                  baseSnapshotHash={workspace.currentRevisionSnapshotHash}
                  lines={lines}
                  layoutRows={Array.isArray(revision?.layoutRows) ? revision.layoutRows : undefined}
                  isDraft={revision?.status === 'draft'}
                  canEdit={canManageQuotation}
                  locale={locale}
                  copy={p.lineEditor}
                />
              </div>
            </SectionCard>

            {revision.notOfferedLines && revision.notOfferedLines.length > 0 && (
              <SectionCard title={{
                ru: 'Позиции, которые не предлагаем',
                en: 'Items not offered',
                he: 'פריטים שאינם מוצעים',
              }[locale]}>
                <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
                  {revision.notOfferedLines.map((line) => (
                    <li key={line.rfqLineId} className="min-w-0 px-4 py-3">
                      <p className="break-words text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
                        {line.requestedText}
                      </p>
                      <p className="mt-1 break-words text-[12px]" style={{ color: 'var(--text-2)' }}>
                        {{ ru: 'Причина', en: 'Reason', he: 'סיבה' }[locale]}: {line.reason}
                      </p>
                    </li>
                  ))}
                </ul>
              </SectionCard>
            )}

            <SectionCard title={p.totals}>
              {vat.basis === 'undetermined' && (
                <p
                  className="border-b px-4 py-2.5 text-[12.5px] leading-5"
                  style={{
                    borderColor: 'var(--border-1)',
                    background: 'var(--tone-attention-bg)',
                    color: 'var(--tone-attention-fg)',
                  }}
                >
                  {p.vatBasisUndetermined}
                </p>
              )}
              <dl className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
                {totals.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-baseline justify-between gap-4 px-4 py-2.5"
                  >
                    <dt className="text-[13px]" style={{ color: 'var(--text-2)' }}>
                      {row.label}
                    </dt>
                    <dd
                      className={`tnum text-[13px] ${row.strong ? 'font-semibold' : ''}`}
                      style={{ color: row.strong ? 'var(--text-1)' : 'var(--text-1)' }}
                    >
                      {row.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </SectionCard>

            {workspace.quotation.customerMessage && (
              <SectionCard title={p.customerMessageTitle}>
                <p className="px-4 py-3 text-[13px] leading-6" style={{ color: 'var(--text-2)' }}>
                  {localizedQuotationCustomerMessage(workspace.quotation.customerMessage, p)}
                </p>
              </SectionCard>
            )}

            {canDeliverQuotation && (
              <div id="send">
                <ParticipantsSummary value={revision.participants} />
                <QuotationDeliveryPanel
                  context={availableDelivery}
                  locale={locale}
                  copy={p.delivery}
                  userId={currentUser.id}
                />
              </div>
            )}
          </DetailTabPanel>
        )}

        {activeTab === 'internal' && (
          <DetailTabPanel>
            <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              {p.internalOnly}
            </p>

            <SectionCard title={p.vatRule.heading}>
              <QuotationVatRuleForm
                key={workspace.currentRevisionSnapshotHash}
                quotationId={workspace.quotation.id}
                revisionId={revision.revisionId}
                revisionNo={revision.revisionNo}
                baseSnapshotHash={workspace.currentRevisionSnapshotHash}
                currentRuleId={workspace.quotation.vatRuleId ?? null}
                rules={vatRules?.rules ?? null}
                canEdit={canManageQuotation}
                isDraft={revision.status === 'draft' && workspace.quotation.status === 'draft'}
                locale={locale}
                copy={p.vatRule}
              />
            </SectionCard>

            <SectionCard title={p.actions}>
              <div className="flex flex-col gap-4 p-4">
                {readinessBlocker ? <p className="text-sm text-tone-warning-fg">{readinessBlocker.message}</p> : <QuotationActions
                  quotationId={workspace.quotation.id}
                  quotationStatus={workspace.quotation.status}
                  currentRevision={revision}
                  currentRevisionSnapshotHash={workspace.currentRevisionSnapshotHash}
                  approvalRequired={pricingPreview.approvalRequired}
                  approvalState={workspace.quotation.approvalState}
                  approval={workspace.quotation.approval ?? null}
                  user={currentUser}
                  locale={locale}
                  copy={p.approval}
                />}
                {workspace.linkedSalesOrder ? (
                  canReadSalesOrder ? (
                    <Link
                      href={`/app/sales-orders/${workspace.linkedSalesOrder.id}`}
                      className={`${ACTION_BASE} justify-center border`}
                      style={{
                        background: 'var(--tone-success-bg)',
                        borderColor: 'var(--tone-success-bd)',
                        color: 'var(--tone-success-fg)',
                      }}
                    >
                      {replaceCopyToken(
                        p.openSalesOrder,
                        'number',
                        workspace.linkedSalesOrder.orderNo,
                      )}
                    </Link>
                  ) : null
                ) : (
                  <ConvertToOrderButton
                    quotationId={workspace.quotation.id}
                    actorScope={currentUser.id}
                    canConvert={canConvertToOrder}
                    copy={p.convertOrder}
                  />
                )}
                <div
                  className="rounded-input border px-4 py-3 text-[13px] leading-6"
                  style={
                    pricingPreview.approvalRequired
                      ? {
                          background: 'var(--tone-attention-bg)',
                          borderColor: 'var(--tone-attention-bd)',
                          color: 'var(--tone-attention-fg)',
                        }
                      : {
                          background: 'var(--tone-success-bg)',
                          borderColor: 'var(--tone-success-bd)',
                          color: 'var(--tone-success-fg)',
                        }
                  }
                >
                  <p className="font-medium">
                    {pricingPreview.approvalRequired
                      ? p.approvalPolicyRequired
                      : p.approvalPolicyWithin}
                  </p>
                  <p>{approvalPolicy.reasons.join('; ')}</p>
                  <p>{approvalPolicy.recommendation}</p>
                  <p className="tnum">
                    {p.watchLines}: {formatQuotationNumber(pricingPreview.watchLinesCount, locale, 0)}
                    {' · '}
                    {p.thinLines}: {formatQuotationNumber(pricingPreview.thinLinesCount, locale, 0)}
                  </p>
                </div>
              </div>
            </SectionCard>

            <SectionCard title={p.pricingPreview}>
              {pricingLines.length === 0 ? (
                <p
                  className="px-4 py-6 text-center text-[13px]"
                  style={{ color: 'var(--text-3)' }}
                >
                  {p.noLines}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-start text-[13px]">
                    <thead
                      className="text-[11px] font-semibold uppercase tracking-[0.025em]"
                      style={{ background: 'var(--bg-surface-2)', color: 'var(--text-2)' }}
                    >
                      <tr>
                        <th scope="col" className="border-b px-3 py-2 text-start" style={{ borderColor: 'var(--border-1)' }}>
                          {p.lineEditor.item}
                        </th>
                        <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>
                          {p.unitPrice}
                        </th>
                        <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>
                          {p.pricingLineTotal}
                        </th>
                        <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>
                          {p.costBaseline}
                        </th>
                        <th scope="col" className="border-b px-3 py-2 text-end" style={{ borderColor: 'var(--border-1)' }}>
                          {p.margin}
                        </th>
                        <th scope="col" className="border-b px-3 py-2 text-start" style={{ borderColor: 'var(--border-1)' }}>
                          {p.band}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {pricingLines.map((line) => (
                        <tr
                          key={line.lineId}
                          className="border-b last:border-b-0"
                          style={{ borderColor: 'var(--border-1)' }}
                        >
                          <td className="px-3 py-2.5 font-medium" style={{ color: 'var(--text-1)' }}>
                            {line.requestedText}
                            {workspace.currentRevision.lines.find(item => item.id === line.lineId)?.pricingBasisSnapshot?.awards?.map(award =>
                              award.tierPricingBasis && <SupplierTierSummary key={award.awardId} basis={award.tierPricingBasis} currency={award.tierPricingBasis.currency} expiresAt={award.supplierValidUntil} catalogChanged={supplierCatalogChanged(catalogPrices.get(`${award.supplierCompanyId}:${award.tierPricingBasis.supplierProductId}`), award.tierPricingBasis)} />)}
                          </td>
                          <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>
                            {formatQuotationMoney(line.unitPrice, locale)}
                          </td>
                          <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>
                            {(formatQuotationMoney(line.lineTotal, locale) || p.notAvailable)}
                          </td>
                          <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>
                            {line.costBaseline
                              ? formatQuotationMoney(line.costBaseline, locale)
                              : p.notAvailable}
                          </td>
                          <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>
                            {line.marginPercent != null
                              ? `${formatQuotationNumber(line.marginPercent, locale)}%`
                              : p.notAvailable}
                          </td>
                          <td className="px-3 py-2.5">
                            {line.marginBand ? (
                              <StatusBadge value={line.marginBand} labelMap={p.marginBands} />
                            ) : (
                              <span style={{ color: 'var(--text-3)' }}>{p.notAvailable}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SectionCard>

            {lines.length > 0 && (
              <SectionCard title={p.linePricing}>
                <div className="flex flex-col gap-3 p-3">
                  {lines.map((line) => (
                    <div key={line.id} className="flex flex-col gap-2">
                      <p className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
                        {line.requestedText}
                        <span className="tnum ms-2 text-[12px]" style={{ color: 'var(--text-3)' }}>
                          {line.quantity === null ? quantityCopy.unknown : `${formatQuotationNumber(line.quantity, locale)} ${line.uom}`}
                        </span>
                      </p>
                      <PriceWaterfall
                        key={line.id}
                        lineId={line.id}
                        quotationId={workspace.quotation.id}
                        unitPrice={formatQuotationMoney(line.unitPrice, locale)}
                        marginPct={line.marginPct}
                        floorBreached={line.floorBreached}
                        waterfall={line.waterfall}
                        overridePrice={
                          line.overridePrice
                            ? formatQuotationMoney(line.overridePrice, locale)
                            : undefined
                        }
                        overrideBy={line.overrideBy}
                        overrideReason={line.overrideReason}
                        requiresExplicitPrice={line.requiresExplicitPrice}
                        canOverride={canManageQuotation && workspace.currentRevision.status === 'draft'}
                        rowsCommand={priceOverrideRowsCommand}
                        locale={locale}
                        copy={p.priceWaterfall}
                      />
                    </div>
                  ))}
                </div>
              </SectionCard>
            )}

            <SectionCard title={p.revisionHistory}>
              <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
                {revisionHistory.map((entry) => (
                  <li
                    key={entry.revisionId}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
                  >
                    <span className="flex items-center gap-2">
                      <span className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
                        {p.revision} {formatQuotationNumber(entry.revisionNo, locale, 0)}
                      </span>
                      <StatusBadge value={entry.status} labelMap={p.quotationStatus} />
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {p.created}: {formatQuotationDate(entry.createdAt, locale, true)}
                      {entry.sentAt
                        ? ` · ${p.sent}: ${formatQuotationDate(entry.sentAt, locale, true)}`
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          </DetailTabPanel>
        )}

        {activeTab === 'activity' && (
          <DetailTabPanel>
            <SectionCard title={p.linkedDocuments}>
              {linkedDocuments.length === 0 ? (
                <p
                  className="px-4 py-6 text-center text-[13px]"
                  style={{ color: 'var(--text-3)' }}
                >
                  {p.noLinkedDocuments}
                </p>
              ) : (
                <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
                  {linkedDocuments.map((document) => (
                    <li key={document.id} className="flex flex-col gap-2 px-4 py-3">
                      <span className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex flex-col">
                          <span className="text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
                            {document.documentNo}
                          </span>
                          <span className="text-[13px]" style={{ color: 'var(--text-2)' }}>
                            {document.title}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          <StatusBadge value={document.status} labelMap={p.documentStatus} />
                          <span className="tnum text-[11px]" style={{ color: 'var(--text-3)' }}>
                            {p.files}: {formatQuotationNumber(document.fileCount, locale, 0)}
                          </span>
                        </span>
                      </span>
                      <DocumentStatusForm
                        document={document}
                        canEdit={canEditLinkedDocuments}
                        copy={p.documentStatus}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>

            <SectionCard title={p.alertsSection}>
              {alertItems.length === 0 ? (
                <p
                  className="px-4 py-6 text-center text-[13px]"
                  style={{ color: 'var(--text-3)' }}
                >
                  {p.noAlerts}
                </p>
              ) : (
                <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
                  {alertItems.map((alert) => (
                    <li key={alert.id} className="px-4 py-3">
                      <p
                        className="text-[13px] font-medium"
                        style={{ color: 'var(--tone-attention-fg)' }}
                      >
                        {alert.title}
                      </p>
                      <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>
                        {alert.detail}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>

            <SectionCard title={p.timeline}>
              <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
                {timeline.map((item) => (
                  <li
                    key={`${item.at}-${item.label}`}
                    className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5"
                  >
                    <span className="text-[13px]" style={{ color: 'var(--text-1)' }}>
                      {localizedQuotationTimelineLabel(item.label, p)}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                      {item.actor} · {formatQuotationDate(item.at, locale, true)}
                    </span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          </DetailTabPanel>
        )}
      </DetailViewShell>
    </div>
  );
}
