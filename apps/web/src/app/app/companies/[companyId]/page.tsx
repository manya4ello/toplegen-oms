import Link from 'next/link';
import {CompanyTrade} from '../../reports/analytics/company-trade';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { EntityAttachments } from '@/components/entity-attachments';
import type {
  CompanyWorkspace,
  ContractItem,
  ExternalDocument,
  RfqListItem,
  SalesOrderListItem,
  ShipmentListItem,
  ProcurementWorkspace,
} from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { CompanyUpsertForm } from '../company-upsert-form';
import { ContactUpsertForm } from './contact-upsert-form';
import { ActivityForm } from './activity-form';
import { ActivityCard } from './activity-card';
import { ChannelsPanel } from './channels-panel';
import { getServerLocale } from '@/lib/server-locale';
import { TasksSection } from '@/components/tasks-section';
import { EntitySummaryCard } from '@/components/entity-summary-card';
import { PortalInviteButton } from './portal-invite-button';
import { CompanyQuickActions } from './quick-actions';
import { DeleteCompanyButton } from './delete-company-button';
import { Pill } from '@/components/pill';
import { Button } from '@/components/button';
import {
  QUOTATION_STATUS_LABEL,
  RFQ_STATUS_LABEL,
  SALES_ORDER_STATUS_LABEL,
  SHIPMENT_STATUS_LABEL,
  PURCHASE_ORDER_STATUS_LABEL,
} from '@/lib/labels';
import { CompanyHeader, type CompanyHeaderKpis } from './company-header';
import {
  CompanyTabs,
  buildTabs,
  companyTabLabels,
  isValidTab,
  ComingSoonPane,
  TabPaneShell,
  type CompanyTabKey,
} from './company-tabs';
import { ContractsTab } from './contracts-tab';
import { CompanyICountSyncStatus, ICountDocumentSourceStatus } from './icount-document-status';
import { CompanyICountStatement } from './icount-client-statement';
import { SupplierQualification, type QualificationWorkspace } from './supplier-qualification';

export async function generateMetadata() {
  return { title: `Company | Toplegen` };
}

type CrmActivity = {
  id: string;
  date: string;
  type: string;
  title: string;
  body: string | null;
  createdBy: string;
};

type QuotationItem = {
  id: string;
  quotationNo: string;
  status: string;
  totalAmount: string;
  currencyCode: string;
  validUntil: string;
};

type PriceHistoryItem = {
  orderNo: string;
  productName: string;
  unitPrice: string;
  currency: string;
  quantity: number;
  date: string;
};

type PermissionReadResult<T> =
  | { kind: 'available'; data: T }
  | { kind: 'denied' };

/**
 * A company reader may not have permission to inspect every business module.
 * Treat only an explicit 403 as an access boundary; outages and unexpected
 * responses must reach the route error boundary instead of looking like an
 * empty history.
 */
async function readWithPermissionBoundary<T>(
  request: Promise<T>,
): Promise<PermissionReadResult<T>> {
  try {
    return { kind: 'available', data: await request };
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return { kind: 'denied' };
    }
    throw error;
  }
}

function readModuleIfPermitted<T>(
  canRead: boolean,
  request: (() => Promise<T>) | undefined,
  empty: T,
): Promise<PermissionReadResult<T>> {
  if (!canRead) return Promise.resolve<PermissionReadResult<T>>({ kind: 'denied' });
  if (!request) {
    return Promise.resolve<PermissionReadResult<T>>({ kind: 'available', data: empty });
  }
  return readWithPermissionBoundary(request());
}

function accessDeniedText(locale: string): string {
  if (locale === 'ru') {
    return 'У вас нет доступа к этому разделу. Обратитесь к администратору, чтобы запросить права.';
  }
  if (locale === 'he') {
    return 'אין לך הרשאה לצפות באזור הזה. פנה למנהל המערכת כדי לבקש גישה.';
  }
  return 'You do not have access to this section. Contact your administrator to request permission.';
}

function AccessDeniedPane({ title, locale }: { title: string; locale: string }) {
  return (
    <TabPaneShell title={title}>
      <p role="status" style={{ fontSize: 13, color: 'var(--text-2)', padding: '14px 16px', margin: 0 }}>
        {accessDeniedText(locale)}
      </p>
    </TabPaneShell>
  );
}

const DOC_TYPE_LABEL: Record<string, string> = {
  tax_invoice: 'Tax Invoice',
  tax_invoice_receipt: 'Tax Invoice + Receipt',
  receipt: 'Receipt',
  credit_note: 'Credit Note',
  invoice: 'Invoice',
  proforma: 'Proforma / Quote',
  type_100: 'Proforma / Quote',
  type_200: 'Invoice',
  type_305: 'Tax Invoice',
  type_320: 'Tax Invoice + Receipt',
  type_330: 'Credit Note',
  type_400: 'Receipt',
  type_500: 'Purchase Order',
};

export default async function CompanyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ companyId: string }>;
  searchParams: Promise<{ tab?: string; new?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { locale, t } = await getServerLocale();
  const p = t.pages.companyDetail;

  const { companyId } = await params;
  const { tab: tabParam, new: newParam } = await searchParams;
  const activeTab: CompanyTabKey = isValidTab(tabParam) ? tabParam : 'overview';

  // Extract current user's displayName from JWT (no extra API call)
  let currentUserName = '';
  try {
    const payloadB64 = token.split('.')[1];
    if (payloadB64) {
      const payload = JSON.parse(Buffer.from(payloadB64, 'base64').toString('utf8')) as {
        displayName?: string;
        login?: string;
      };
      currentUserName = payload.displayName || payload.login || '';
    }
  } catch { /* ignore */ }

  let workspace: CompanyWorkspace;

  try {
    workspace = await apiFetch<CompanyWorkspace>(`/companies/${companyId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  const authHeader = { Authorization: `Bearer ${token}` };
  const [documents, activities, me, priceHistory] = await Promise.all([
    apiFetch<{ items: ExternalDocument[] }>(`/companies/${companyId}/documents`, {
      headers: authHeader,
    }),
    apiFetch<{ items: CrmActivity[] }>(`/companies/${companyId}/activities`, {
      headers: authHeader,
    }),
    apiFetch<{ user: { permissions: string[] } }>('/auth/me', { headers: authHeader }),
    apiFetch<{ items: PriceHistoryItem[] }>(`/companies/${companyId}/price-history`, {
      headers: authHeader,
    }),
  ]);
  const permissions = new Set(me.user.permissions);
  const qualification = activeTab === 'procurement' && workspace.company.roles.includes('supplier') && permissions.has('purchase_order.read')
    ? await apiFetch<QualificationWorkspace>(`/procurement/supplier-qualifications/${companyId}`, { headers: authHeader }).catch(() => 'unavailable' as const)
    : null;
  const companyHeaderKpis: CompanyHeaderKpis = {
    activeRfqs: permissions.has('rfq.read') ? workspace.salesContext.activeRfqs : null,
    openQuotations: permissions.has('quotation.read') ? workspace.salesContext.openQuotations : null,
    openSalesOrders: permissions.has('sales_order.read') ? workspace.salesContext.openSalesOrders : null,
    activePurchaseOrders: permissions.has('purchase_order.read')
      ? workspace.procurementContext.activePurchaseOrders
      : null,
    supplierOffersPending: permissions.has('purchase_order.read')
      ? workspace.procurementContext.supplierOffersPending
      : null,
    receivables: permissions.has('balances.read') ? workspace.balances.receivables : null,
    payables: permissions.has('balances.read') ? workspace.balances.payables : null,
  };
  const quotationAccess = await readModuleIfPermitted(
    permissions.has('quotation.read'),
    () => apiFetch<{ items: QuotationItem[] }>(`/quotations?companyId=${companyId}`, {
      headers: authHeader,
    }),
    { items: [] as QuotationItem[] },
  );
  const quotations = quotationAccess.kind === 'available'
    ? quotationAccess.data
    : { items: [] as QuotationItem[] };

  // Lazy per-tab fetches: only the active tab's list is hydrated, the rest
  // get default empty arrays. For allowed-but-unloaded tabs, counts can use
  // the company context summary; denied tabs must not expose those counts.
  const [rfqAccess, orderAccess, shipmentAccess, procurementAccess] = await Promise.all([
    readModuleIfPermitted(
      permissions.has('rfq.read'),
      activeTab === 'rfqs'
        ? () => apiFetch<{ items: RfqListItem[] }>(`/rfqs?companyId=${companyId}`, { headers: authHeader })
        : undefined,
      { items: [] as RfqListItem[] },
    ),
    readModuleIfPermitted(
      permissions.has('sales_order.read'),
      activeTab === 'orders'
        ? () => apiFetch<{ items: SalesOrderListItem[] }>(`/sales-orders?companyId=${companyId}`, {
            headers: authHeader,
          })
        : undefined,
      { items: [] as SalesOrderListItem[] },
    ),
    readModuleIfPermitted(
      permissions.has('shipment.read'),
      activeTab === 'shipments'
        ? () => apiFetch<{ items: ShipmentListItem[] }>(`/shipments?companyId=${companyId}`, {
            headers: authHeader,
          })
        : undefined,
      { items: [] as ShipmentListItem[] },
    ),
    readModuleIfPermitted(
      permissions.has('purchase_order.read'),
      activeTab === 'procurement'
        ? () => apiFetch<ProcurementWorkspace>(`/procurement/workspace?companyId=${companyId}`, {
            headers: authHeader,
          })
        : undefined,
      {
        unsourcedDemand: [],
        supplierInquiries: [],
        offersAwaitingSelection: [],
        purchaseOrders: [],
      } satisfies ProcurementWorkspace,
    ),
  ]);
  const rfqs = rfqAccess.kind === 'available' ? rfqAccess.data : { items: [] as RfqListItem[] };
  const orders = orderAccess.kind === 'available' ? orderAccess.data : { items: [] as SalesOrderListItem[] };
  const shipments = shipmentAccess.kind === 'available' ? shipmentAccess.data : { items: [] as ShipmentListItem[] };
  const procurement = procurementAccess.kind === 'available'
    ? procurementAccess.data
    : { unsourcedDemand: [], supplierInquiries: [], offersAwaitingSelection: [], purchaseOrders: [] };

  // FEAT-143: company readers can list company attachments, while the write
  // affordance is derived from the authenticated user's actual permissions.
  //
  // FEAT-143 step B: contracts is fetched the same eager way as Files —
  // every load, regardless of the active tab — so its badge (the count of
  // non-voided contracts) is never stale, and so the pane itself does not
  // need a second round trip once the tab is opened.
  const [companyFiles, contracts] = await Promise.all([
    apiFetch<{ items: unknown[] }>(`/attachments/entity/company/${companyId}`, {
      headers: authHeader,
    }),
    apiFetch<ContractItem[]>(`/contracts?companyId=${companyId}`, {
      headers: authHeader,
    }),
  ]);
  const canWriteCompany = permissions.has('companies.write');
  const nonVoidedContractsCount = contracts.filter(
    (contract) => contract.status !== 'voided',
  ).length;

  const tabs = buildTabs(workspace, {
    quotations: quotations.items.length,
    documents: documents.items.length,
    activities: activities.items.length,
    contacts: workspace.contacts.length,
    rfqs: activeTab === 'rfqs' && rfqAccess.kind === 'available' ? rfqs.items.length : undefined,
    orders: activeTab === 'orders' && orderAccess.kind === 'available' ? orders.items.length : undefined,
    shipments: activeTab === 'shipments' && shipmentAccess.kind === 'available' ? shipments.items.length : undefined,
    procurement:
      activeTab === 'procurement' && procurementAccess.kind === 'available'
        ? procurement.purchaseOrders.length
        : undefined,
    contracts: nonVoidedContractsCount,
    files: companyFiles.items.length,
  }, companyTabLabels(p));
  const tabsWithAccessAwareCounts = tabs.map((tab) => {
    const canReadTabData =
      (tab.key !== 'quotations' || quotationAccess.kind === 'available') &&
      (tab.key !== 'rfqs' || rfqAccess.kind === 'available') &&
      (tab.key !== 'orders' || orderAccess.kind === 'available') &&
      (tab.key !== 'shipments' || shipmentAccess.kind === 'available') &&
      (tab.key !== 'procurement' || procurementAccess.kind === 'available');
    return canReadTabData ? tab : { ...tab, count: undefined };
  });

  // Only meaningful on the contracts tab, and only for a writer — a reader
  // who somehow reaches `?new=1` just sees the tab as usual (ContractsTab
  // gates the form on `canWrite` itself; this only decides whether to try).
  const showCreateContractForm = activeTab === 'contracts' && newParam === '1' && canWriteCompany;

  const headerActions = (
    <>
      <CompanyQuickActions
        companyId={companyId}
        companyName={workspace.company.displayName}
        labels={p}
      />
      <DeleteCompanyButton
        companyId={companyId}
        companyName={workspace.company.displayName}
        labels={p}
      />
    </>
  );

  return (
    <main style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)', minHeight: '100vh' }}>
      <CompanyHeader
        company={workspace.company}
        kpis={companyHeaderKpis}
        companyId={companyId}
        actions={headerActions}
        labels={p}
        locale={locale}
      />
      <CompanyTabs companyId={companyId} active={activeTab} tabs={tabsWithAccessAwareCounts} />

      <div style={{ padding: '20px 24px 40px', maxWidth: 1400, margin: '0 auto' }}>
        {activeTab === 'overview' && (
          <OverviewTab
            workspace={workspace}
            companyId={companyId}
            quotations={quotations.items}
            activities={activities.items}
            documents={documents.items}
            priceHistory={priceHistory.items}
            canViewQuotations={quotationAccess.kind === 'available'}
            currentUserName={currentUserName}
            locale={locale}
            labels={p}
          />
        )}

        {activeTab === 'orders' && permissions.has('sales_order.read') && <CompanyTrade companyId={companyId} token={token} locale={locale} side="sales"/>}
        {qualification === 'unavailable' && <p role="status">{locale === 'ru' ? 'Не удалось загрузить допуск поставщика.'
          : locale === 'he' ? 'לא ניתן לטעון את אישור הספק.' : 'Supplier qualification could not be loaded.'}</p>}
        {qualification && qualification !== 'unavailable' && <SupplierQualification companyId={companyId} data={qualification} locale={locale}
          canAssess={permissions.has('compliance.manage')} canSetScope={permissions.has('settings.manage')} />}
        {activeTab === 'procurement' && permissions.has('purchase_order.read') && permissions.has('pricing.cost.read') && <CompanyTrade companyId={companyId} token={token} locale={locale} side="purchases"/>}
        {activeTab === 'rfqs' && (
          rfqAccess.kind === 'denied'
            ? <AccessDeniedPane title={p.tabRfqs} locale={locale} />
            : <RfqsTab rfqs={rfqs.items} companyName={workspace.company.displayName} />
        )}

        {activeTab === 'orders' && (
          orderAccess.kind === 'denied'
            ? <AccessDeniedPane title={p.tabOrders} locale={locale} />
            : <OrdersTab orders={orders.items} companyName={workspace.company.displayName} />
        )}

        {activeTab === 'shipments' && (
          shipmentAccess.kind === 'denied'
            ? <AccessDeniedPane title={p.tabShipments} locale={locale} />
            : <ShipmentsTab shipments={shipments.items} companyName={workspace.company.displayName} />
        )}

        {activeTab === 'procurement' && (
          procurementAccess.kind === 'denied'
            ? <AccessDeniedPane title={p.tabProcurement} locale={locale} />
            : <ProcurementTab procurement={procurement} companyName={workspace.company.displayName} />
        )}

        {activeTab === 'quotations' && (
          quotationAccess.kind === 'denied'
            ? <AccessDeniedPane title={p.tabQuotations} locale={locale} />
            : <QuotationsTab quotations={quotations.items} labels={p} />
        )}

        {activeTab === 'contracts' && (
          <ContractsTab
            contracts={contracts}
            companyId={companyId}
            companyName={workspace.company.displayName}
            canWrite={canWriteCompany}
            showCreateForm={showCreateContractForm}
            locale={locale}
            copy={t.pages.contracts}
            paneTitle={p.tabContracts}
          />
        )}

        {activeTab === 'files' && (
          <EntityAttachments
            entityType="company"
            entityId={companyId}
            entityLabel={workspace.company.displayName}
            title={p.filesTitle}
            description={p.filesDescription}
            readOnly={!canWriteCompany}
            refreshOnChange
          />
        )}

        {activeTab === 'documents' && (
          <>
            <CompanyICountSyncStatus companyId={companyId} />
            {permissions.has('balances.read') && permissions.has('sales_order.read') && <CompanyICountStatement companyId={companyId} />}
            <DocumentsTab documents={documents.items} labels={p} locale={locale} />
          </>
        )}

        {activeTab === 'activity' && (
          <ActivityTab
            companyId={companyId}
            activities={activities.items}
            currentUserName={currentUserName}
            noActivitiesLabel={p.noActivities}
          />
        )}

        {activeTab === 'contacts' && (
          <ContactsTab workspace={workspace} labels={p} />
        )}

        {activeTab === 'settings' && (
          <SettingsTab
            workspace={workspace}
            companyId={companyId}
            priceHistory={priceHistory.items}
            labels={p}
          />
        )}
      </div>
    </main>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Overview — timeline + side cards
   ───────────────────────────────────────────────────────────────────── */

function OverviewTab({
  workspace,
  companyId,
  quotations,
  activities,
  documents,
  priceHistory,
  canViewQuotations,
  currentUserName,
  locale,
  labels,
}: {
  workspace: CompanyWorkspace;
  companyId: string;
  quotations: QuotationItem[];
  activities: CrmActivity[];
  documents: ExternalDocument[];
  priceHistory: PriceHistoryItem[];
  canViewQuotations: boolean;
  currentUserName: string;
  locale: string;
  labels: ReturnType<typeof useLabels>;
}) {
  return (
    <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
        <EntitySummaryCard entityType="company" entityId={companyId} />

        <TabPaneShell title="Recent activity">
          <div style={{ padding: '14px 16px' }}>
            {activities.length === 0 ? (
              <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>{labels.noActivities}</p>
            ) : (
              <ol className="min-w-0 max-w-full" style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 12 }}>
                {activities.slice(0, 5).map((activity) => (
                  <ActivityCard
                    key={activity.id}
                    activity={activity}
                    companyId={companyId}
                    currentUserName={currentUserName}
                  />
                ))}
              </ol>
            )}
          </div>
        </TabPaneShell>

        {priceHistory.length > 0 && (
          <TabPaneShell title="Recent purchase history">
            <div style={{ padding: '4px 14px 12px' }}>
              {priceHistory.slice(0, 8).map((ph, i) => (
                <div
                  key={`${ph.orderNo}-${i}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 0',
                    borderBottom: i < Math.min(priceHistory.length, 8) - 1 ? '1px solid var(--border-1)' : 'none',
                    gap: 12,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-1)' }}>
                      {ph.productName}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {ph.orderNo} · {new Date(ph.date).toLocaleDateString('en-GB')}
                    </div>
                  </div>
                  <div className="tnum" style={{ fontSize: 13, color: 'var(--text-2)', whiteSpace: 'nowrap' }}>
                    {ph.currency} {ph.unitPrice} × {ph.quantity}
                  </div>
                </div>
              ))}
            </div>
          </TabPaneShell>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
        <TabPaneShell
          title="Top contacts"
          action={
            workspace.contacts.length > 0 && (
              <Link
                href={`/app/companies/${companyId}?tab=contacts`}
                style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
              >
                View all {workspace.contacts.length} →
              </Link>
            )
          }
        >
          {workspace.contacts.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-3)', padding: '14px 16px', margin: 0 }}>
              No contacts yet.
            </p>
          ) : (
            workspace.contacts.slice(0, 4).map((c, i, arr) => (
              <div
                key={c.id}
                style={{
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-1)' }}>
                    {c.fullName}
                  </div>
                  {c.positionTitle && (
                    <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{c.positionTitle}</div>
                  )}
                </div>
                {c.isPrimary && <Pill tone="attention" size="sm">Primary</Pill>}
              </div>
            ))
          )}
        </TabPaneShell>

        <TabPaneShell
          title="Recent quotations"
          action={
            quotations.length > 0 && (
              <Link
                href={`/app/companies/${companyId}?tab=quotations`}
                style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
              >
                View all {quotations.length} →
              </Link>
            )
          }
        >
          {!canViewQuotations ? (
            <p role="status" style={{ fontSize: 13, color: 'var(--text-2)', padding: '14px 16px', margin: 0 }}>
              {accessDeniedText(locale)}
            </p>
          ) : quotations.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-3)', padding: '14px 16px', margin: 0 }}>
              No quotations yet.
            </p>
          ) : (
            quotations.slice(0, 5).map((qt, i, arr) => (
              <Link
                key={qt.id}
                href={`/app/quotations/${qt.id}`}
                style={{
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                  textDecoration: 'none',
                  color: 'inherit',
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="mono" style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-1)' }}>
                    {qt.quotationNo}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    {qt.totalAmount}
                    {qt.validUntil && ` · valid till ${new Date(qt.validUntil).toLocaleDateString('en-GB')}`}
                  </div>
                </div>
                <Pill tone="info" size="sm" dot={false}>
                  {QUOTATION_STATUS_LABEL[qt.status] ?? qt.status}
                </Pill>
              </Link>
            ))
          )}
        </TabPaneShell>

        <TabPaneShell
          title="Recent documents"
          action={
            documents.length > 0 && (
              <Link
                href={`/app/companies/${companyId}?tab=documents`}
                style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
              >
                View all {documents.length} →
              </Link>
            )
          }
        >
          {documents.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-3)', padding: '14px 16px', margin: 0 }}>
              No documents.
            </p>
          ) : (
            documents.slice(0, 5).map((doc, i, arr) => (
              <div
                key={doc.id}
                style={{
                  padding: '10px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--text-1)' }}>
                    <span className="mono">{doc.docNo}</span> · {DOC_TYPE_LABEL[doc.docType] ?? doc.docType}
                  </div>
                  <div className="tnum" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    {parseFloat(doc.totalAmount).toLocaleString('en-US', { minimumFractionDigits: 2 })} {doc.currencyCode} · {new Date(doc.issuedAt).toLocaleDateString('en-GB')}
                  </div>
                </div>
                {doc.pdfUrl && (
                  <a
                    href={doc.pdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      fontSize: 11.5,
                      color: 'var(--accent)',
                      textDecoration: 'none',
                    }}
                  >
                    PDF →
                  </a>
                )}
              </div>
            ))
          )}
        </TabPaneShell>
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Quotations — full table
   ───────────────────────────────────────────────────────────────────── */

function QuotationsTab({
  quotations,
  labels,
}: {
  quotations: QuotationItem[];
  labels: ReturnType<typeof useLabels>;
}) {
  if (quotations.length === 0) {
    return (
      <ComingSoonPane
        title="No quotations for this company yet"
        hint="Send a quotation to this customer and it will appear here."
        link={{ label: 'Create quotation', href: '/app/quotations/new' }}
      />
    );
  }
  return (
    <TabPaneShell title={`${labels.quotationsSection} · ${quotations.length}`}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-1)', color: 'var(--text-3)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{labels.quotationColNo}</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{labels.quotationColStatus}</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{labels.quotationColValidUntil}</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>{labels.quotationColTotal}</th>
              <th style={{ padding: '10px 14px' }} />
            </tr>
          </thead>
          <tbody>
            {quotations.map((qt) => (
              <tr key={qt.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>{qt.quotationNo}</td>
                <td style={{ padding: '10px 14px' }}>
                  <Pill tone="info" size="sm" dot={false}>
                    {QUOTATION_STATUS_LABEL[qt.status] ?? qt.status}
                  </Pill>
                </td>
                <td className="tnum" style={{ padding: '10px 14px', color: 'var(--text-3)' }}>
                  {qt.validUntil ? new Date(qt.validUntil).toLocaleDateString('en-GB') : '—'}
                </td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', fontWeight: 600 }}>
                  {qt.totalAmount}
                </td>
                <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                  <Link
                    href={`/app/quotations/${qt.id}`}
                    style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                  >
                    {labels.quotationView} →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </TabPaneShell>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Documents — iCount external documents
   ───────────────────────────────────────────────────────────────────── */

function DocumentsTab({
  documents,
  labels,
  locale,
}: {
  documents: ExternalDocument[];
  labels: ReturnType<typeof useLabels>;
  locale: string;
}) {
  if (documents.length === 0) {
    return (
      <ComingSoonPane
        title={labels.accountingEmptyTitle}
        hint={labels.accountingEmptyHint}
      />
    );
  }
  return (
    <TabPaneShell title={`${labels.documentsFromIcount.replace('{count}', String(documents.length))}`}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-1)', color: 'var(--text-3)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{labels.docType}</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{labels.docNumber}</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{labels.docDate}</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>{labels.docAmount}</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>{locale === 'ru' ? 'Статус и оплата' : locale === 'he' ? 'מצב ותשלום' : 'Status and payment'}</th>
              <th style={{ padding: '10px 14px' }} />
            </tr>
          </thead>
          <tbody>
            {documents.map((doc) => (
              <tr key={doc.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                <td style={{ padding: '10px 14px' }}>
                  <Pill tone="neutral" size="sm" dot={false}>
                    {DOC_TYPE_LABEL[doc.docType] ?? doc.docType}
                  </Pill>
                </td>
                <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>{doc.docNo}</td>
                <td className="tnum" style={{ padding: '10px 14px', color: 'var(--text-3)' }}>
                  {new Date(doc.issuedAt).toLocaleDateString('en-GB')}
                </td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', fontWeight: 600 }}>
                  {parseFloat(doc.totalAmount).toLocaleString('en-US', { minimumFractionDigits: 2 })} {doc.currencyCode}
                </td>
                <td style={{ padding: '10px 14px' }}><ICountDocumentSourceStatus document={doc} /></td>
                <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                  {doc.pdfUrl && (
                    <a
                      href={doc.pdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                    >
                      PDF →
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </TabPaneShell>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Activity — full feed + form
   ───────────────────────────────────────────────────────────────────── */

function ActivityTab({
  companyId,
  activities,
  currentUserName,
  noActivitiesLabel,
}: {
  companyId: string;
  activities: CrmActivity[];
  currentUserName: string;
  noActivitiesLabel: string;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <TabPaneShell title="Log activity">
        <div style={{ padding: 14 }}>
          <ActivityForm companyId={companyId} />
        </div>
      </TabPaneShell>

      <TabPaneShell title={`Activity feed · ${activities.length}`}>
        <div style={{ padding: 14 }}>
          {activities.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>{noActivitiesLabel}</p>
          ) : (
            <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 12 }}>
              {activities.map((a) => (
                <ActivityCard
                  key={a.id}
                  activity={a}
                  companyId={companyId}
                  currentUserName={currentUserName}
                />
              ))}
            </ol>
          )}
        </div>
      </TabPaneShell>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Contacts — full grid + form
   ───────────────────────────────────────────────────────────────────── */

function ContactsTab({
  workspace,
  labels,
}: {
  workspace: CompanyWorkspace;
  labels: ReturnType<typeof useLabels>;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <TabPaneShell title="Add contact">
        <div style={{ padding: 14 }}>
          <ContactUpsertForm companyId={workspace.company.id} />
        </div>
      </TabPaneShell>

      {workspace.contacts.length === 0 ? (
        <ComingSoonPane title="No contacts yet" hint="Add a contact above to start tracking communication." />
      ) : (
        <div
          style={{
            display: 'grid',
            gap: 12,
            gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
          }}
        >
          {workspace.contacts.map((contact) => (
            <div
              key={contact.id}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-1)',
                borderRadius: 8,
                padding: 16,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
                    {contact.fullName}
                  </div>
                  {contact.positionTitle && (
                    <div style={{ fontSize: 12, color: 'var(--text-3)' }}>{contact.positionTitle}</div>
                  )}
                </div>
                {contact.isPrimary && <Pill tone="attention" size="sm">{labels.primaryContact}</Pill>}
              </div>
              <div style={{ marginTop: 10, display: 'grid', gap: 4, fontSize: 12, color: 'var(--text-2)' }}>
                {contact.email && <div>{contact.email}</div>}
                {contact.phone && <div>{contact.phone}</div>}
              </div>
              <div style={{ marginTop: 10 }}>
                <ContactUpsertForm companyId={workspace.company.id} contact={contact} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Settings — edit form, addresses, bank, channels, portal, tasks
   ───────────────────────────────────────────────────────────────────── */

function SettingsTab({
  workspace,
  companyId,
  priceHistory,
  labels,
}: {
  workspace: CompanyWorkspace;
  companyId: string;
  priceHistory: PriceHistoryItem[];
  labels: ReturnType<typeof useLabels>;
}) {
  void priceHistory;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <TabPaneShell title="Tasks">
        <div style={{ padding: 14 }}>
          <TasksSection
            entityParam="companyId"
            entityId={workspace.company.id}
            prefill={{
              companyId: workspace.company.id,
              companyName: workspace.company.displayName,
            }}
          />
        </div>
      </TabPaneShell>

      <TabPaneShell title="Edit company">
        <div style={{ padding: 14 }}>
          <CompanyUpsertForm company={workspace.company} />
        </div>
      </TabPaneShell>

      {(workspace.company.addresses.length > 0 || workspace.company.bankAccounts.length > 0) && (
        <TabPaneShell title={labels.addressesAndAccounts}>
          <div style={{ padding: 14, display: 'grid', gap: 10 }}>
            {workspace.company.addresses.map((address, i) => (
              <div
                key={`${address.addressType}-${i}`}
                style={{
                  border: '1px solid var(--border-1)',
                  borderRadius: 6,
                  padding: 12,
                  fontSize: 13,
                  color: 'var(--text-2)',
                }}
              >
                <div style={{ fontWeight: 600, color: 'var(--text-1)', marginBottom: 4 }}>
                  {address.addressType}
                </div>
                <div>{address.line1}</div>
                {address.line2 && <div>{address.line2}</div>}
                <div>{[address.city, address.postalCode, address.countryCode].filter(Boolean).join(', ')}</div>
              </div>
            ))}
            {workspace.company.bankAccounts.map((account) => (
              <div
                key={account.iban}
                style={{
                  border: '1px solid var(--border-1)',
                  borderRadius: 6,
                  padding: 12,
                  fontSize: 13,
                  color: 'var(--text-2)',
                }}
              >
                <div style={{ fontWeight: 600, color: 'var(--text-1)', marginBottom: 4 }}>
                  {account.bankName}
                </div>
                <div>{account.accountName}</div>
                <div className="mono">{account.currencyCode} · {account.iban}</div>
              </div>
            ))}
          </div>
        </TabPaneShell>
      )}

      <TabPaneShell title={labels.portalAccess ?? 'Portal access'}>
        <div style={{ padding: 14 }}>
          <PortalInviteButton
            companyId={companyId}
            companyName={workspace.company.displayName}
          />
        </div>
      </TabPaneShell>

      <ChannelsPanel companyId={workspace.company.id} />

      {workspace.company.roles.includes('supplier') && (
        <TabPaneShell title="Supplier actions">
          <div style={{ padding: 14 }}>
            <Link
              href={`/app/price-lists/upload?supplierId=${companyId}&supplierName=${encodeURIComponent(workspace.company.displayName)}`}
              style={{ textDecoration: 'none' }}
            >
              <Button variant="secondary" size="md">Upload price list</Button>
            </Link>
          </div>
        </TabPaneShell>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   RFQs / Orders / Shipments / Procurement — per-company list tabs
   ───────────────────────────────────────────────────────────────────── */

function RfqsTab({ rfqs, companyName }: { rfqs: RfqListItem[]; companyName: string }) {
  if (rfqs.length === 0) {
    return (
      <ComingSoonPane
        title={`No RFQs from ${companyName} yet`}
        hint="When this company sends a request, it will appear here."
        link={{ label: 'View all RFQs', href: '/app/rfqs' }}
      />
    );
  }
  return (
    <TabPaneShell title={`RFQs · ${rfqs.length}`}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-1)', color: 'var(--text-3)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>RFQ #</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Status</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Owner</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>Lines</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>Received</th>
              <th style={{ padding: '10px 14px' }} />
            </tr>
          </thead>
          <tbody>
            {rfqs.map((r) => (
              <tr key={r.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>{r.rfqNo}</td>
                <td style={{ padding: '10px 14px' }}>
                  <Pill tone="info" size="sm" dot={false}>
                    {RFQ_STATUS_LABEL[r.status] ?? r.status}
                  </Pill>
                </td>
                <td style={{ padding: '10px 14px', color: 'var(--text-2)' }}>{r.responsibleUser}</td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end' }}>{r.linesCount}</td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', color: 'var(--text-3)' }}>
                  {new Date(r.receivedAt).toLocaleDateString('en-GB')}
                </td>
                <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                  <Link
                    href={`/app/rfqs/${r.id}`}
                    style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                  >
                    Open →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </TabPaneShell>
  );
}

function OrdersTab({
  orders,
  companyName,
}: {
  orders: SalesOrderListItem[];
  companyName: string;
}) {
  if (orders.length === 0) {
    return (
      <ComingSoonPane
        title={`No sales orders for ${companyName} yet`}
        hint="When this customer places an order, it will appear here."
        link={{ label: 'View all orders', href: '/app/sales-orders' }}
      />
    );
  }
  return (
    <TabPaneShell title={`Orders · ${orders.length}`}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-1)', color: 'var(--text-3)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Order #</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Status</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Owner</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>Promised</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>Total</th>
              <th style={{ padding: '10px 14px' }} />
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>{o.orderNo}</td>
                <td style={{ padding: '10px 14px' }}>
                  <Pill tone="info" size="sm" dot={false}>
                    {SALES_ORDER_STATUS_LABEL[o.status] ?? o.status}
                  </Pill>
                </td>
                <td style={{ padding: '10px 14px', color: 'var(--text-2)' }}>{o.responsibleUser}</td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', color: 'var(--text-3)' }}>
                  {o.promisedDate ? new Date(o.promisedDate).toLocaleDateString('en-GB') : '—'}
                </td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', fontWeight: 600 }}>
                  {o.totalAmount}
                </td>
                <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                  <Link
                    href={`/app/sales-orders/${o.id}`}
                    style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                  >
                    Open →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </TabPaneShell>
  );
}

function ShipmentsTab({
  shipments,
  companyName,
}: {
  shipments: ShipmentListItem[];
  companyName: string;
}) {
  if (shipments.length === 0) {
    return (
      <ComingSoonPane
        title={`No shipments to or from ${companyName} yet`}
        hint="Shipments linked through purchase orders or sales orders for this company will appear here."
        link={{ label: 'View all shipments', href: '/app/shipments' }}
      />
    );
  }
  return (
    <TabPaneShell title={`Shipments · ${shipments.length}`}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--border-1)', color: 'var(--text-3)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Shipment #</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Status</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Route</th>
              <th style={{ padding: '10px 14px', textAlign: 'start' }}>Linked</th>
              <th style={{ padding: '10px 14px', textAlign: 'end' }}>ETA</th>
              <th style={{ padding: '10px 14px' }} />
            </tr>
          </thead>
          <tbody>
            {shipments.map((s) => (
              <tr key={s.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>{s.shipmentNo}</td>
                <td style={{ padding: '10px 14px' }}>
                  <Pill tone="info" size="sm" dot={false}>
                    {SHIPMENT_STATUS_LABEL[s.status] ?? s.status}
                  </Pill>
                </td>
                <td style={{ padding: '10px 14px', color: 'var(--text-2)' }}>{s.routeLabel}</td>
                <td className="mono" style={{ padding: '10px 14px', color: 'var(--text-3)' }}>
                  {s.linkedPurchaseOrderNo ?? s.linkedSalesOrderNo ?? '—'}
                </td>
                <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', color: 'var(--text-3)' }}>
                  {s.etaDate ? new Date(s.etaDate).toLocaleDateString('en-GB') : '—'}
                </td>
                <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                  <Link
                    href={`/app/shipments/${s.id}`}
                    style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                  >
                    Open →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </TabPaneShell>
  );
}

function ProcurementTab({
  procurement,
  companyName,
}: {
  procurement: ProcurementWorkspace;
  companyName: string;
}) {
  const { supplierInquiries, offersAwaitingSelection, purchaseOrders } = procurement;
  const isEmpty =
    supplierInquiries.length === 0 &&
    offersAwaitingSelection.length === 0 &&
    purchaseOrders.length === 0;

  if (isEmpty) {
    return (
      <ComingSoonPane
        title={`No procurement activity with ${companyName} yet`}
        hint="Inquiries, offers, and purchase orders for this supplier will appear here."
        link={{ label: 'View procurement workspace', href: '/app/procurement' }}
      />
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {purchaseOrders.length > 0 && (
        <TabPaneShell title={`Purchase orders · ${purchaseOrders.length}`}>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-1)', color: 'var(--text-3)', fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.5 }}>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>PO #</th>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>Status</th>
                  <th style={{ padding: '10px 14px', textAlign: 'start' }}>Linked SO</th>
                  <th style={{ padding: '10px 14px', textAlign: 'end' }}>ETA</th>
                  <th style={{ padding: '10px 14px', textAlign: 'end' }}>Total</th>
                  <th style={{ padding: '10px 14px' }} />
                </tr>
              </thead>
              <tbody>
                {purchaseOrders.map((po) => (
                  <tr key={po.id} style={{ borderBottom: '1px solid var(--border-1)' }}>
                    <td className="mono" style={{ padding: '10px 14px', fontWeight: 500 }}>{po.poNo}</td>
                    <td style={{ padding: '10px 14px' }}>
                      <Pill tone="info" size="sm" dot={false}>
                        {PURCHASE_ORDER_STATUS_LABEL[po.status] ?? po.status}
                      </Pill>
                    </td>
                    <td className="mono" style={{ padding: '10px 14px', color: 'var(--text-3)' }}>
                      {po.linkedOrderNo || '—'}
                    </td>
                    <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', color: 'var(--text-3)' }}>
                      {po.etaDate ? new Date(po.etaDate).toLocaleDateString('en-GB') : '—'}
                    </td>
                    <td className="tnum" style={{ padding: '10px 14px', textAlign: 'end', fontWeight: 600 }}>
                      {po.totalAmount}
                    </td>
                    <td style={{ padding: '10px 14px', textAlign: 'end' }}>
                      <Link
                        href={`/app/procurement?poId=${po.id}`}
                        style={{ fontSize: 11.5, color: 'var(--accent)', textDecoration: 'none' }}
                      >
                        Open →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TabPaneShell>
      )}

      {supplierInquiries.length > 0 && (
        <TabPaneShell title={`Open inquiries · ${supplierInquiries.length}`}>
          <div style={{ padding: '4px 14px 12px' }}>
            {supplierInquiries.map((inq, i, arr) => (
              <div
                key={inq.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                  gap: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>{inq.inquiryNo}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    {inq.linkedOrderNo} · {inq.responsibleUser} · {new Date(inq.requestedAt).toLocaleDateString('en-GB')}
                  </div>
                </div>
                <Pill tone="info" size="sm" dot={false}>{inq.status}</Pill>
              </div>
            ))}
          </div>
        </TabPaneShell>
      )}

      {offersAwaitingSelection.length > 0 && (
        <TabPaneShell title={`Offers awaiting selection · ${offersAwaitingSelection.length}`}>
          <div style={{ padding: '4px 14px 12px' }}>
            {offersAwaitingSelection.map((off, i, arr) => (
              <div
                key={off.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '10px 0',
                  borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                  gap: 12,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="mono" style={{ fontSize: 12.5, fontWeight: 600 }}>{off.offerNo}</div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)' }}>
                    Lead {off.leadTimeDays} day(s) · {off.linkedOrderNo}
                  </div>
                </div>
                <div className="tnum" style={{ fontSize: 13, fontWeight: 600 }}>
                  {off.totalAmount}
                </div>
              </div>
            ))}
          </div>
        </TabPaneShell>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Type helper for the locale dictionary used by panes
   ───────────────────────────────────────────────────────────────────── */

type LocaleSync = Awaited<ReturnType<typeof getServerLocale>>;
type Labels = LocaleSync['t']['pages']['companyDetail'];
function useLabels(): Labels {
  // type-only helper; never invoked
  throw new Error('compile-time only');
}
