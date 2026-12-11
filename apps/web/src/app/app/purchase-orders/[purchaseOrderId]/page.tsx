import { supplierCatalogChanged } from '@/lib/supplier-tier-catalog';
import { SupplierTierSummary } from "@/components/supplier-price-schedule";
import { intakeCopy } from '@/lib/external-intake-copy';
import { ExternalHistoryDetail, ExternalSourceEvidence } from '@/components/external-history-detail';
import { isExternalHistory } from '@/lib/external-intake';
import type React from 'react';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { LinePriceItem, PurchaseOrderWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { StatusBadge } from '@/components/status-badge';
import { DocumentChain, type DocumentChainNode } from '@/components/document-chain';
import { PURCHASE_ORDER_STATUS_LABEL, SALES_ORDER_STATUS_LABEL, SHIPMENT_STATUS_LABEL } from '@/lib/labels';
import { LandedCostSection } from '@/app/app/landed-cost-section';
import { TasksSection } from '@/components/tasks-section';
import { PoStatusActions } from './po-status-actions';
import { PoCatalogMap } from './po-catalog-map';
import { PurchaseOrderLinesGrid } from './purchase-order-lines-grid';
import { receiptImportAvailability } from './receipt-import-availability';
import { ReceiptImportReversal, type ReceiptImportHistory, type ReceiptHistoryError } from './receipt-import-reversal';

export async function generateMetadata({ params }: { params: Promise<{ purchaseOrderId: string }> }) {
  const { purchaseOrderId } = await params;
  return { title: `PO ${purchaseOrderId} | Toplegen` };
}

export default async function PurchaseOrderDetailPage({
  params,
}: {
  params: Promise<{ purchaseOrderId: string }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { locale, t } = await getServerLocale();
  const p = t.pages.purchaseOrderDetail;

  const { purchaseOrderId } = await params;

  let workspace: PurchaseOrderWorkspace;

  try {
    workspace = await apiFetch<PurchaseOrderWorkspace>(
      `/purchase-orders/${purchaseOrderId}/workspace`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  if (isExternalHistory(workspace.purchaseOrder)) {
    return <ExternalHistoryDetail kind="purchase_order" id={purchaseOrderId} number={workspace.purchaseOrder.poNo} source={workspace.purchaseOrder.externalSource?.snapshot ?? {}} locale={locale} />;
  }


  // Derive canManage from actual session permissions
  let canManage = false;
  let canManageCommitment = false;
  let canMapProduct = false;
  let canCreateProduct = false;
  let canImportReceipt = false;
  let canReadReceiptHistory = false;
  let canReverseReceipt = false;
  try {
    const me = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
      headers: { Authorization: `Bearer ${token}` },
    });
    canManage = me.user.permissions.includes('landed_cost.manage');
    canMapProduct = me.user.permissions.includes('purchase_order.write') || me.user.permissions.includes('*');
    canCreateProduct = me.user.permissions.includes('products.write') || me.user.permissions.includes('*');
    canReadReceiptHistory = me.user.permissions.includes('purchase_order.read') && me.user.permissions.includes('inventory.read');
    canReverseReceipt = me.user.permissions.includes('purchase_order.write') && me.user.permissions.includes('inventory.write');
    canManageCommitment =
      me.user.permissions.includes('purchase_order.write') &&
      me.user.permissions.includes('tasks.write');
    // Confirming an import writes inventory movements, so it needs the
    // warehouse write and not merely the right to look at stock.
    canImportReceipt =
      me.user.permissions.includes('purchase_order.read') &&
      me.user.permissions.includes('purchase_order.write') &&
      me.user.permissions.includes('inventory.read') &&
      me.user.permissions.includes('inventory.write');
  } catch {
    // read-only fallback
  }

  let receiptHistory: ReceiptImportHistory | null = null;
  let receiptHistoryError: ReceiptHistoryError | null = null;
  if (canReadReceiptHistory) {
    try {
      receiptHistory = await apiFetch<ReceiptImportHistory>(`/purchase-orders/${purchaseOrderId}/receipt-imports`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (error) {
      receiptHistoryError = error instanceof ApiError
        ? { status: error.status, code: typeof error.payload.code === 'string' ? error.payload.code : undefined }
        : {};
    }
  }

  // Fetch list prices for PO lines that have a productId
  const lineProductIds = workspace.lines
    .map((l) => l.productId)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);

  let linePrices: LinePriceItem[] = [];
  if (lineProductIds.length > 0 && workspace.purchaseOrder.supplierCompanyId) {
    try {
      const qs = new URLSearchParams({ supplierCompanyId: workspace.purchaseOrder.supplierCompanyId });
      for (const id of new Set(lineProductIds)) qs.append('productIds', id);
      linePrices = await apiFetch<LinePriceItem[]>(`/price-lists/line-prices?${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // non-critical — list prices will show as —
    }
  }

  const linePriceMap = new Map<string, LinePriceItem>(
    linePrices.map((lp) => [lp.productId, lp]),
  );

  // FEAT-074 — DocumentChain: SalesOrder (origin) → PO (current) → Shipment(s) → SalesOrder (delivery)
  // The PO is procurement to fulfil a SO, so the chain reads SO → PO → Shipment.
  const poShipments = Array.isArray(workspace.linkedShipments) ? workspace.linkedShipments : [];
  const chainNodes: DocumentChainNode[] = [
    ...(workspace.linkedSalesOrder ? [{
      type: 'sales_order' as const,
      id: workspace.linkedSalesOrder.id,
      no: workspace.linkedSalesOrder.orderNo,
      status: workspace.linkedSalesOrder.status,
      href: `/app/sales-orders/${workspace.linkedSalesOrder.id}`,
      state: 'completed' as const,
    }] : []),
    {
      type: 'purchase_order',
      id: workspace.purchaseOrder.id,
      no: workspace.purchaseOrder.poNo,
      status: workspace.purchaseOrder.status,
      state: 'current',
    },
    poShipments.length > 0
      ? (poShipments.length === 1
          ? {
              type: 'shipment' as const,
              id: poShipments[0]!.id,
              no: poShipments[0]!.shipmentNo,
              status: poShipments[0]!.status,
              href: `/app/shipments/${poShipments[0]!.id}`,
              state: 'completed' as const,
            }
          : {
              type: 'shipment' as const,
              countBadge: poShipments.length,
              state: 'completed' as const,
            })
      : { type: 'shipment' as const, state: 'planned' as const },
  ];

  const importReceipt = receiptImportAvailability(
    canImportReceipt,
    workspace.purchaseOrder.status,
  );
  const importReceiptLabel =
    locale === 'ru' ? 'Импорт приёмки' : locale === 'he' ? 'ייבוא קליטה' : 'Import receipt';
  const importReceiptBlockedReason =
    importReceipt.kind === 'blocked_by_status'
      ? locale === 'ru'
        ? `Приёмку нельзя импортировать, пока заказ в статусе «${importReceipt.status}».`
        : locale === 'he'
          ? `לא ניתן לייבא קליטה כאשר ההזמנה בסטטוס «${importReceipt.status}».`
          : `Receipt cannot be imported while the order is in status "${importReceipt.status}".`
      : undefined;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid min-w-0 max-w-7xl grid-cols-1 gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.eyebrow}</p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em] text-balance">{workspace.purchaseOrder.externalSource?.reference || workspace.purchaseOrder.poNo}</h1>
            {workspace.purchaseOrder.externalSource?.reference && <p className="font-mono text-xs text-slate-600">{workspace.purchaseOrder.poNo}</p>}
            <p className="max-w-2xl text-sm leading-6 text-slate-600">{workspace.purchaseOrder.supplierCompanyName} | {workspace.purchaseOrder.nextAction}</p>
          </div>
          <div className="flex min-w-0 flex-wrap gap-2">
            {importReceipt.kind === 'available' && (
              <Link href={`/app/purchase-orders/${purchaseOrderId}/receipt-import`} className="rounded-full border border-blue-300 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-800 transition hover:border-blue-600 hover:bg-blue-100">
                {importReceiptLabel}
              </Link>
            )}
            {importReceipt.kind === 'blocked_by_status' && (
              // FEAT-133: shown, not hidden. A control that disappears without a
              // word reads as "this feature does not exist" — which is what an
              // acceptance pass concluded about a feature that was working.
              <span
                aria-disabled="true"
                title={importReceiptBlockedReason}
                className="cursor-not-allowed rounded-full border border-slate-200 bg-slate-50 px-4 py-2 text-sm font-medium text-slate-400"
              >
                {importReceiptLabel}
              </span>
            )}
            <Link href="/app/purchase-orders" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950">{p.backToList}</Link>
            {workspace.linkedSalesOrder && <Link href={`/app/sales-orders/${workspace.linkedSalesOrder.id}`} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">{p.openSalesOrder}</Link>}
          </div>
        </header>

        <DocumentChain nodes={chainNodes} />

        <PoCatalogMap purchaseOrder={workspace.purchaseOrder} lines={workspace.lines} canWrite={canMapProduct} canCreateProduct={canCreateProduct} locale={locale} />

        <ReceiptImportReversal purchaseOrderId={purchaseOrderId} initialHistory={receiptHistory}
          initialError={receiptHistoryError} canRead={canReadReceiptHistory} canReverse={canReverseReceipt} locale={locale} />

        <section className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
          <article className="min-w-0 rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <div className="grid gap-6 md:grid-cols-2">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.commercialSummary}</p>
                <div className="mt-4 grid gap-2 text-sm text-slate-700">
                  <StatusBadge value={workspace.purchaseOrder.status} labelMap={PURCHASE_ORDER_STATUS_LABEL} />
                  <p>{p.supplier}: {workspace.purchaseOrder.supplierCompanyName}</p>
                  <p>{p.owner}: {workspace.purchaseOrder.responsibleUser}</p>
                  <p>{p.eta}: {workspace.purchaseOrder.etaDate ? new Date(workspace.purchaseOrder.etaDate).toLocaleDateString('en-GB') : '—'}</p>
                  <p>{p.paymentTerms}: {workspace.purchaseOrder.paymentTerms}</p>
                  <p>{p.total}: {workspace.purchaseOrder.totalAmount}</p>
                </div>
              </div>
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.sourceLinkage}</p>
                <div className="mt-4 grid gap-2 text-sm text-slate-700">
                  <p>{p.salesOrder}: {workspace.linkedSalesOrder?.orderNo ?? intakeCopy(locale)('noSourcing')}</p>
                  {workspace.linkedSalesOrder && <StatusBadge value={workspace.linkedSalesOrder.status} labelMap={SALES_ORDER_STATUS_LABEL} />}
                  {(workspace.sourceOffers ?? (workspace.sourceOffer ? [workspace.sourceOffer] : [])).map((offer) => (
                    <p key={offer.id}>
                      {p.offer}: {offer.offerNo} · {offer.supplierCompanyName}
                    </p>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-8 border-t border-slate-200 pt-6">
              <PoStatusActions
                purchaseOrder={workspace.purchaseOrder}
                lines={workspace.lines}
                actions={
                  workspace.actions ?? {
                    canSend: false,
                    canAmend: false,
                    canConfirm: false,
                    canRecordNonResponse: false,
                    canCancel: false,
                  }
                }
                communications={workspace.communications ?? []}
                payableIntent={workspace.payableIntent ?? null}
                controlledWork={workspace.controlledWork ?? null}
                sourceCoverage={workspace.sourceCoverage ?? []}
                locale={locale}
                canAct={canManageCommitment}
              />
            </div>

            <div className="mt-8">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.poLines}</p>
              <div className="mt-4">
                <PurchaseOrderLinesGrid lines={Array.isArray(workspace.lines) ? workspace.lines : []} />
              </div>
              <div className="mt-6 grid gap-4">
                {workspace.lines.map((line) => {
                  const lp = line.productId ? linePriceMap.get(line.productId) : undefined;
                  const listPriceDisplay = !lp?.priceSchedule && lp?.lastKnownPrice != null && lp.lastPriceCurrencyCode
                    ? `${lp.lastPriceCurrencyCode} ${lp.lastKnownPrice}`
                    : '—';

                  // Compute variance badge: compare unitCost numeric vs lastKnownPrice.
                  // unitCost may be null when scrubbed (FEAT-069) — skip variance badge in that case.
                  let varianceBadge: React.ReactElement | null = null;
                  if (!line.tierPricingBasis && !lp?.priceSchedule && lp?.lastKnownPrice != null && line.unitCost?.startsWith(lp.lastPriceCurrencyCode + ' ')) {
                    const poUnit = parseFloat(line.unitCost.replace(/[^\d.-]/g, ''));
                    const listUnit = parseFloat(lp.lastKnownPrice);
                    if (!isNaN(poUnit) && !isNaN(listUnit) && listUnit > 0) {
                      const pct = (poUnit - listUnit) / listUnit;
                      if (pct > 0.05) {
                        varianceBadge = (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">{p.vsListUp}</span>
                        );
                      } else if (pct < -0.05) {
                        varianceBadge = (
                          <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">{p.vsListDown}</span>
                        );
                      }
                    }
                  }

                  return (
                    <div key={line.id} className="rounded-lg border border-slate-200 bg-slate-50 px-5 py-5">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-lg font-semibold text-slate-950">{line.requestedText}</p>
                        <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium uppercase tracking-[0.18em] text-amber-950">{line.quantity} {line.uom}</span>
                      </div>
                      <div className="mt-4 grid gap-2 text-sm text-slate-700 md:grid-cols-2">
                        <p>{p.product}: {line.productName ?? p.notInCatalog}</p>
                        <p className="flex items-center gap-2">
                          {p.unitCost}: {line.unitCost ?? '—'}
                          {varianceBadge}
                        </p>
                        <p>{p.listPrice}: {listPriceDisplay}</p>
                        <p>{p.lineTotal}: {line.lineTotal}</p>
                        {line.tierPricingBasis && <SupplierTierSummary basis={line.tierPricingBasis} currency={line.tierPricingBasis.currency}
                          expiresAt={line.tierPricingBasis.validUntil} catalogChanged={supplierCatalogChanged(lp, line.tierPricingBasis)} />}
                        {line.landedCostPerUnit && (
                          <p className="font-medium text-amber-800">{p.landedCost}: {line.landedCostPerUnit}</p>
                        )}
                        {line.moqWarning && (
                          <p className="rounded-lg bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700">{line.moqWarning}</p>
                        )}
                        {line.isSubstitution && line.alternativeProductName && (
                          <p className="rounded-lg bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700">{p.substitution}: {line.alternativeProductName}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </article>

          <aside className="grid gap-6">
            <article className="rounded-lg border border-cyan-200/70 bg-cyan-50/80 p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900">{p.linkedShipments}</p>
                <Link href="/app/shipments" className="text-sm font-medium text-slate-700 underline-offset-4 hover:underline">{p.openAll}</Link>
              </div>
              <div className="mt-4 grid gap-3 text-sm text-slate-700">
                {workspace.linkedShipments.length > 0 ? (
                  workspace.linkedShipments.map((shipment) => (
                    <Link key={shipment.id} href={`/app/shipments/${shipment.id}`} className="rounded-lg bg-white/80 px-4 py-3 transition hover:bg-white">
                      <p className="font-medium text-slate-950">{shipment.shipmentNo}</p>
                      <StatusBadge value={shipment.status} labelMap={SHIPMENT_STATUS_LABEL} />
                      <p>{p.eta2}: {shipment.etaDate ? new Date(shipment.etaDate).toLocaleDateString('en-GB') : '—'}</p>
                    </Link>
                  ))
                ) : (
                  <p className="rounded-lg border border-dashed border-cyan-300 px-4 py-3 text-slate-600">{p.noShipment}</p>
                )}
              </div>
            </article>

            <TasksSection
              entityParam="purchaseOrderId"
              entityId={workspace.purchaseOrder.id}
              prefill={{ purchaseOrderId: workspace.purchaseOrder.id, purchaseOrderNo: workspace.purchaseOrder.poNo }}
            />
            <article className="rounded-lg border border-slate-200 bg-white p-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{p.timeline}</p>
              <div className="mt-4 grid gap-3 text-sm text-slate-700">
                {workspace.timeline.map((item) => (
                  <div key={`${item.at}-${item.label}`} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
                    <p className="font-medium text-slate-950">{item.label}</p>
                    <p>{item.actor}</p>
                    <p>{new Date(item.at).toLocaleString('en-GB')}</p>
                  </div>
                ))}
              </div>
            </article>
          </aside>
        </section>

        {workspace.purchaseOrder.externalSource && <ExternalSourceEvidence kind="purchase_order" id={purchaseOrderId} number={workspace.purchaseOrder.poNo} locale={locale} source={workspace.purchaseOrder.externalSource.snapshot} />}
        <LandedCostSection
          entityType="purchase_order"
          entityId={purchaseOrderId}
          entityNo={workspace.purchaseOrder.poNo}
          token={token}
          canManage={canManage}
        />
      </section>
    </main>
  );
}
