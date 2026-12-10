import Link from "next/link";
import { requestQuantityCopy } from "@/lib/request-quantity";
import { ParticipantsEditor } from '@/components/transaction-participants';
import { notFound, redirect } from "next/navigation";
import { ApiError, apiFetch } from "@/lib/api";
import type {
  AlertListItem,
  LinkedDocumentSummary,
  QuotationWorkspace,
  RfqWorkspace,
} from "@/lib/domain";
import { getSessionToken } from "@/lib/session";
import { StatusBadge } from "@/components/status-badge";
import { CreateQuotationButton } from "./create-quotation-button";
import { getServerLocale } from "@/lib/server-locale";
import { TasksSection } from "@/components/tasks-section";
import { EntitySummaryCard } from "@/components/entity-summary-card";
import { ComposeEmailButton } from "@/components/compose-email-button";
import { EntityAttachments } from "@/components/entity-attachments";
import { DocumentaryRelatedOrders } from "@/components/documentary-sales-order-links";
import {
  DetailViewShell,
  DetailViewHeader,
  PropertiesPanel,
  RightRailSection,
  type PropertyRow,
} from "@/components/detail-shell";
import {
  DetailTabPanel,
  DetailTabs,
  resolveActiveTab,
  type DetailTab,
} from "@/components/detail-tabs";
import { PathStepper } from "@/components/path-stepper";
import { RfqStatusActions } from "./rfq-status-actions";
import { RfqEditForm } from "./rfq-edit-form";
import { RfqAppendLines } from "./rfq-append-lines";
import { RfqParticipantCorrection } from "./rfq-participant-correction";
import { SupplierSourcingPanel } from "./supplier-sourcing-panel";
import { getSupplierSourcingAccess } from "./supplier-sourcing-access";
import { rfqLifecycleSteps } from "./rfq-lifecycle";
import { RfqQuotationComparisonView } from "./rfq-quotation-comparison-view";
import { RfqLinesTable } from "./rfq-lines-table";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ rfqId: string }>;
}) {
  const { rfqId } = await params;
  return { title: `RFQ ${rfqId} | Toplegen` };
}

interface DocumentsResponse {
  items: LinkedDocumentSummary[];
}
interface AlertsResponse {
  items: AlertListItem[];
}

type RfqWorkspaceWithIncoterms = Omit<RfqWorkspace, "rfq"> & {
  rfq: RfqWorkspace["rfq"] & {
    incotermCode: string | null;
    incotermPlace: string | null;
  };
};

/**
 * FEAT-137: the RFQ was a two-column wall of equal-weight cards — nine stacked
 * line cards each repeating "Not in catalog / Not specified", supplier sourcing
 * and the audit trail all competing in the first viewport. An operator could
 * not read the ask or see what was already quoted.
 *
 * It is a document now: identity and the next action in the header, the lines
 * as one scannable grid, and sourcing and history behind their own tabs so the
 * request itself owns the first screen.
 */
export default async function RfqDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ rfqId: string }>;
  searchParams: Promise<{ tab?: string | string[]; quote?: string | string[] }>;
}) {
  const token = await getSessionToken();

  if (!token) {
    redirect("/login");
  }

  const { t, locale } = await getServerLocale();
  const p = t.pages.rfqDetail;
  // Chrome in one language: the shared label maps in `@/lib/labels` are English
  // only, which is how the status pill read "Waiting for Customer" beside
  // Russian alerts (FEAT-137). The localized maps already exist — use them.
  const rfqStatusLabels = t.pages.rfqs.statuses;
  const quotationStatusLabels = t.pages.quotationDetail.quotationStatus;

  const { rfqId } = await params;
  const { tab: requestedTab, quote: requestedQuote } = await searchParams;

  let workspace: RfqWorkspaceWithIncoterms;
  try {
    workspace = await apiFetch<RfqWorkspaceWithIncoterms>(`/rfqs/${rfqId}/workspace`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const [documents, alerts] = await Promise.all([
    apiFetch<DocumentsResponse>(`/documents/entity/rfq/${rfqId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    apiFetch<AlertsResponse>(`/alerts/entity/rfq/${rfqId}`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
  ]);

  let sourcingAccess = { canView: false, canCreateDrafts: false };
  let canAppendLines = false;
  let canReadQuotations = false;
  let canManageQuotations = false;
  let participantActorScope = '';
  let canEditParticipants = false;
  let canReadCompanies = false;
  let permissionsLoaded = false;
  try {
    const me = await apiFetch<{ user: { id: string; permissions: string[] } }>("/auth/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    sourcingAccess = getSupplierSourcingAccess(me.user.permissions);
    canAppendLines = me.user.permissions.includes('rfq.write');
    participantActorScope = me.user.id;
    canReadCompanies = me.user.permissions.includes('companies.read');
    canEditParticipants = canAppendLines && canReadCompanies;
    canReadQuotations = me.user.permissions.includes('quotation.read');
    canManageQuotations = me.user.permissions.includes('quotation.manage');
    permissionsLoaded = true;
  } catch {
    // Keep the procurement surface hidden when permission discovery fails.
  }

  const dateLocale = locale === "ru" ? "ru-RU" : locale === "he" ? "he-IL" : "en-GB";
  const formatDate = (value: string | null | undefined, withTime = false) =>
    value
      ? withTime
        ? new Date(value).toLocaleString(dateLocale)
        : new Date(value).toLocaleDateString(dateLocale)
      : p.notSet;

  const activityCount =
    documents.items.length + alerts.items.length + workspace.timeline.length;

  const tabs: DetailTab[] = [
    { id: "request", label: p.tabOverview, count: workspace.lines.length },
    ...(workspace.linkedQuotations.length > 0
      ? [{ id: "comparison", label: p.tabComparison } as DetailTab]
      : []),
    ...(sourcingAccess.canView
      ? [{ id: "suppliers", label: p.tabSuppliers } as DetailTab]
      : []),
    { id: "activity", label: p.tabActivity, count: activityCount },
  ];
  const activeTab = resolveActiveTab(tabs, requestedTab);
  const selectedQuoteId = typeof requestedQuote === 'string' ? requestedQuote : null;
  const selectedQuotation = workspace.linkedQuotations.find((item) => item.id === selectedQuoteId)
    ?? workspace.linkedQuotations[0]
    ?? null;
  let comparisonQuotation: QuotationWorkspace | null = null;
  let comparisonError: 'denied' | 'failed' | null = null;
  if (activeTab === 'comparison' && selectedQuotation) {
    if (!permissionsLoaded) {
      comparisonError = 'failed';
    } else if (!canReadQuotations) {
      comparisonError = 'denied';
    } else {
      try {
        const loaded = await apiFetch<QuotationWorkspace>(
          `/quotations/${selectedQuotation.id}/workspace`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (loaded.quotation.linkedRfqId !== workspace.rfq.id) {
          comparisonError = 'failed';
        } else {
          comparisonQuotation = loaded;
        }
      } catch (error) {
        comparisonError = error instanceof ApiError && error.status === 403
          ? 'denied'
          : 'failed';
      }
    }
  }

  const properties: PropertyRow[] = [
    { label: p.requester, value: workspace.rfq.requesterCompanyName },
    { label: p.contact, value: workspace.rfq.requesterContactName ?? "—" },
    { label: p.owner, value: workspace.rfq.responsibleUser },
    {
      label: p.purchaser,
      value: workspace.rfq.assignedPurchaser ?? "—",
      hidden: !workspace.rfq.assignedPurchaser,
    },
    {
      label: p.targetResponse,
      value: formatDate(workspace.rfq.targetResponseAt, true),
    },
    {
      label: p.incoterm,
      value: workspace.rfq.incotermCode ?? p.notSpecified,
    },
    {
      label: p.namedPlace,
      value: workspace.rfq.incotermPlace ?? p.notSpecified,
    },
  ];

  const hasUnknownQuantity = workspace.lines.some(line => line.quantity === null);
  const manualQuote = hasUnknownQuantity && workspace.rfq.requesterCompanyId
    ? { companyId: workspace.rfq.requesterCompanyId, companyName: workspace.rfq.requesterCompanyName, label: requestQuantityCopy[locale].createDraft }
    : undefined;

  const header = (
    // Sticky: the line table runs long, and the number, customer and status are
    // the facts you need at every scroll position.
    <div
      className="sticky top-0 z-20 -mx-6 border-b px-6 py-3"
      style={{ background: "var(--bg-canvas)", borderColor: "var(--border-1)" }}
    >
      <DetailViewHeader
        title={workspace.rfq.rfqNo}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span style={{ color: "var(--text-1)" }}>
              {workspace.rfq.requesterCompanyName}
            </span>
            {workspace.rfq.targetResponseAt && (
              <span
                className="inline-flex items-center gap-1 whitespace-nowrap text-[12px]"
                style={{ color: "var(--text-2)" }}
              >
                <span>{p.targetResponse}:</span>
                <time className="tnum font-medium" dateTime={workspace.rfq.targetResponseAt}>
                  {formatDate(workspace.rfq.targetResponseAt, true)}
                </time>
              </span>
            )}
            {workspace.rfq.notes && (
              <span style={{ color: "var(--text-3)" }}>· {workspace.rfq.notes}</span>
            )}
          </span>
        }
        status={
          <StatusBadge value={workspace.rfq.status} labelMap={rfqStatusLabels} />
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Three primary actions, no more: create the quote, reply, open the
                request this came from. Everything else lives in its tab. */}
            {workspace.linkedQuotations.length === 0 ? (
              canManageQuotations && (!hasUnknownQuantity || manualQuote) && (
                <CreateQuotationButton rfqId={workspace.rfq.id} copy={p.createQuotation} manual={manualQuote} />
              )
            ) : (
              <Link
                href={`/app/quotations/${workspace.linkedQuotations[0]!.id}`}
                className="inline-flex h-[30px] items-center rounded-input px-3 text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                style={{ background: "var(--accent)", color: "var(--text-inverse)" }}
              >
                {workspace.linkedQuotations[0]!.quotationNo}
              </Link>
            )}
            <ComposeEmailButton
              entityType="rfq"
              entityId={workspace.rfq.id}
              entityRef={workspace.rfq.rfqNo}
              defaultSubject={`Re: ${workspace.rfq.rfqNo}`}
            />
            {workspace.sourceThread ? (
              <Link
                href={`/app/inbox?thread=${workspace.sourceThread.id}`}
                className="inline-flex h-[30px] items-center rounded-input border px-3 text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-2)",
                  color: "var(--text-1)",
                }}
              >
                {p.openSourceThread}
              </Link>
            ) : workspace.sourceCapture?.sourceType === "email" ? (
              <Link
                href={`/app/inbox?capture=${workspace.sourceCapture.id}`}
                className="inline-flex h-[30px] items-center rounded-input border px-3 text-[12.5px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-2)",
                  color: "var(--text-1)",
                }}
              >
                {p.openSource}
              </Link>
            ) : workspace.sourceCapture ? (
              <span
                className="inline-flex h-[30px] items-center rounded-input border px-3 text-[12.5px]"
                style={{
                  background: "var(--bg-surface-2)",
                  borderColor: "var(--border-1)",
                  color: "var(--text-2)",
                }}
                title={workspace.sourceCapture.id}
              >
                {workspace.sourceCapture.sourceType === "mcp"
                  ? p.sourceMcp
                  : p.sourceRecorded.replace(
                      "{source}",
                      workspace.sourceCapture.sourceType,
                    )}
              </span>
            ) : null}
          </div>
        }
      />
    </div>
  );

  const rightRail = (
    <>
      <PropertiesPanel title={p.commercialContext} rows={properties} />
      <DocumentaryRelatedOrders kind="rfqs" id={workspace.rfq.id} />
      <RightRailSection title={p.linkedQuotations}>
        {workspace.linkedQuotations.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {workspace.linkedQuotations.map((quotation) => (
              <li key={quotation.id}>
                <Link
                  href={`/app/quotations/${quotation.id}`}
                  className="flex flex-col gap-1 rounded-input px-2 py-1.5 text-[13px] hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium" style={{ color: "var(--text-1)" }}>
                      {quotation.quotationNo}
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--text-3)" }}>
                      {p.revision} R{quotation.currentRevisionNo}
                    </span>
                  </span>
                  <StatusBadge
                    value={quotation.status}
                    labelMap={quotationStatusLabels}
                  />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px]" style={{ color: "var(--text-3)" }}>
            {p.noQuotationsLinked}
          </p>
        )}
      </RightRailSection>
    </>
  );

  return (
    <DetailViewShell
      header={header}
      meta={
        <div className="flex flex-col gap-4">
          <PathStepper
            steps={rfqLifecycleSteps(workspace.rfq.status, rfqStatusLabels)}
            ariaLabel={p.commercialContext}
            dir={locale === "he" ? "rtl" : "ltr"}
          />
          <DetailTabs
            tabs={tabs}
            activeId={activeTab}
            basePath={`/app/rfqs/${workspace.rfq.id}`}
            aria-label={p.sections}
          />
        </div>
      }
      rightRail={rightRail}
    >
      {activeTab === "request" && (
        <DetailTabPanel>
          <section
            className="rounded-card border"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-1)",
            }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
              style={{ borderColor: "var(--border-1)" }}
            >
              <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-1)" }}>
                {p.nextAction}
              </h2>
              <RfqStatusActions
                rfqId={workspace.rfq.id}
                currentStatus={workspace.rfq.status}
                labels={rfqStatusLabels}
                copy={{
                  advance: p.advanceStatus,
                  endChain: p.endChain,
                  failed: p.statusChangeFailed,
                }}
              />
            </div>
            <p className="px-4 py-3 text-[13px] leading-6" style={{ color: "var(--text-2)" }}>
              {workspace.rfq.nextAction}
            </p>
          </section>

          <section
            className="overflow-hidden rounded-card border"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-1)",
            }}
          >
            <div
              className="flex items-center justify-between gap-3 border-b px-4 py-3"
              style={{ borderColor: "var(--border-1)" }}
            >
              <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-1)" }}>
                {p.rfqLines}
              </h2>
              <span className="tnum text-[11px]" style={{ color: "var(--text-3)" }}>
                {workspace.lines.length}
              </span>
            </div>
            {canAppendLines && !['converted', 'lost', 'closed', 'cancelled'].includes(workspace.rfq.status) && (
              <RfqAppendLines rfqId={rfqId} lineCount={workspace.lines.length} />
            )}
            {workspace.lines.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px]" style={{ color: "var(--text-3)" }}>
                {p.noLines}
              </p>
            ) : (
              <RfqLinesTable
                lines={workspace.lines}
                locale={locale}
                copy={{
                  lineNo: p.lineNo,
                  request: p.request,
                  product: p.product,
                  quantity: p.quantity,
                  targetPrice: p.targetPrice,
                  requestedDelivery: p.requestedDelivery,
                  notInCatalog: p.notInCatalog,
                }}
              />
            )}
          </section>

          <RfqParticipantCorrection
            key={`correction:${participantActorScope}:${rfqId}`}
            rfqId={rfqId}
            actorScope={participantActorScope}
            requester={{ id: workspace.rfq.requesterCompanyId, name: workspace.rfq.requesterCompanyName }}
            endCustomer={{ id: workspace.rfq.endCustomerCompanyId ?? null, name: workspace.rfq.endCustomerCompanyName }}
            version={workspace.rfq.participantsVersion ?? 0}
            canEdit={canEditParticipants}
            canReadCompanies={canReadCompanies}
          />
          <ParticipantsEditor key={`routing:${participantActorScope}:${rfqId}`} entity="rfqs" id={workspace.rfq.id} value={workspace.rfq.participants} version={workspace.rfq.participantsVersion ?? 0} actorScope={participantActorScope} canEdit={canEditParticipants && !['converted', 'closed', 'lost', 'cancelled'].includes(workspace.rfq.status)} />
          <RfqEditForm
            rfqId={workspace.rfq.id}
            responsibleUser={workspace.rfq.responsibleUser}
            assignedPurchaser={workspace.rfq.assignedPurchaser ?? null}
            targetResponseAt={workspace.rfq.targetResponseAt}
            incotermCode={workspace.rfq.incotermCode}
            incotermPlace={workspace.rfq.incotermPlace}
            notes={workspace.rfq.notes}
            nextAction={workspace.rfq.nextAction}
          />
        </DetailTabPanel>
      )}

      {activeTab === "suppliers" && sourcingAccess.canView && (
        <DetailTabPanel>
          <SupplierSourcingPanel
            rfqId={workspace.rfq.id}
            copy={p.sourcing}
            locale={locale}
            canCreateDrafts={sourcingAccess.canCreateDrafts}
          />
        </DetailTabPanel>
      )}

      {activeTab === "comparison" && selectedQuotation && (
        <DetailTabPanel>
          {workspace.linkedQuotations.length > 1 && (
            <nav aria-label={p.comparison.selectQuotation} className="flex flex-wrap gap-2">
              {workspace.linkedQuotations.map((quotation) => (
                <Link
                  key={quotation.id}
                  href={`/app/rfqs/${workspace.rfq.id}?tab=comparison&quote=${encodeURIComponent(quotation.id)}`}
                  aria-current={quotation.id === selectedQuotation.id ? 'page' : undefined}
                  className="rounded-input border px-3 py-1.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  style={{
                    borderColor: quotation.id === selectedQuotation.id ? 'var(--accent)' : 'var(--border-2)',
                    color: quotation.id === selectedQuotation.id ? 'var(--accent)' : 'var(--text-2)',
                  }}
                >
                  {quotation.quotationNo}
                </Link>
              ))}
            </nav>
          )}
          {comparisonError ? (
            <p className="rounded-card border px-4 py-4 text-[13px]" style={{ borderColor: 'var(--border-1)', background: 'var(--bg-surface)', color: 'var(--text-2)' }}>
              {comparisonError === 'denied' ? p.comparison.noReadAccess : p.comparison.loadFailed}
            </p>
          ) : (
            <RfqQuotationComparisonView
              rfqLines={workspace.lines}
              quotationId={selectedQuotation.id}
              quotationNo={selectedQuotation.quotationNo}
              revision={comparisonQuotation?.lastSentRevision ?? null}
              locale={locale}
              copy={p.comparison}
            />
          )}
        </DetailTabPanel>
      )}

      {activeTab === "activity" && (
        <DetailTabPanel>
          <EntitySummaryCard entityType="rfq" entityId={rfqId} lang={locale} />
          <TasksSection
            entityParam="rfqId"
            entityId={workspace.rfq.id}
            prefill={{ rfqId: workspace.rfq.id, rfqNo: workspace.rfq.rfqNo }}
          />
          <section
            className="rounded-card border"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-1)",
            }}
          >
            <h2
              className="border-b px-4 py-3 text-[13px] font-semibold"
              style={{ borderColor: "var(--border-1)", color: "var(--text-1)" }}
            >
              {p.alertsSection}
            </h2>
            {alerts.items.length > 0 ? (
              <ul className="divide-y" style={{ borderColor: "var(--border-1)" }}>
                {alerts.items.map((alert) => (
                  <li key={alert.id} className="px-4 py-3">
                    <p
                      className="text-[13px] font-medium"
                      style={{ color: "var(--tone-attention-fg)" }}
                    >
                      {alert.title}
                    </p>
                    <p className="text-[13px]" style={{ color: "var(--text-2)" }}>
                      {alert.detail}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-center text-[13px]" style={{ color: "var(--text-3)" }}>
                {p.noAlerts}
              </p>
            )}
          </section>
          <section
            className="rounded-card border"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-1)",
            }}
          >
            <h2
              className="border-b px-4 py-3 text-[13px] font-semibold"
              style={{ borderColor: "var(--border-1)", color: "var(--text-1)" }}
            >
              {p.documents}
            </h2>
            {documents.items.length > 0 ? (
              <ul className="divide-y" style={{ borderColor: "var(--border-1)" }}>
                {documents.items.map((document) => (
                  <li
                    key={document.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
                  >
                    <span className="flex flex-col">
                      <span
                        className="text-[13px] font-medium"
                        style={{ color: "var(--text-1)" }}
                      >
                        {document.documentNo}
                      </span>
                      <span className="text-[13px]" style={{ color: "var(--text-2)" }}>
                        {document.title}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <StatusBadge value={document.status} />
                      <span className="tnum text-[11px]" style={{ color: "var(--text-3)" }}>
                        {p.files}: {document.fileCount}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-center text-[13px]" style={{ color: "var(--text-3)" }}>
                {p.noLinkedDocuments}
              </p>
            )}
          </section>
          <EntityAttachments
            entityType="rfq"
            entityId={workspace.rfq.id}
            entityLabel={workspace.rfq.rfqNo}
          />
          <section
            className="rounded-card border"
            style={{
              background: "var(--bg-surface)",
              borderColor: "var(--border-1)",
            }}
          >
            <h2
              className="border-b px-4 py-3 text-[13px] font-semibold"
              style={{ borderColor: "var(--border-1)", color: "var(--text-1)" }}
            >
              {p.timeline}
            </h2>
            <ul className="divide-y" style={{ borderColor: "var(--border-1)" }}>
              {workspace.timeline.map((item) => (
                <li
                  key={`${item.at}-${item.label}`}
                  className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5"
                >
                  <span className="text-[13px]" style={{ color: "var(--text-1)" }}>
                    {item.label}
                  </span>
                  <span className="text-[11px]" style={{ color: "var(--text-3)" }}>
                    {item.actor} · {formatDate(item.at, true)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </DetailTabPanel>
      )}
    </DetailViewShell>
  );
}
