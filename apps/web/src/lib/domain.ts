export type QbExportType = "invoice" | "bill" | "payment";

export type ControlledWorkStatus =
  | "open"
  | "in_progress"
  | "waiting"
  | "done"
  | "canceled";
export type ControlledWorkPriority = "high" | "normal" | "low";
export type ControlledExecutorType = "human" | "ai" | "hybrid";

export interface ControlledWorkItem {
  correctiveAction?: import("./quality-action-types").QualityRecord;
  kind: "task";
  id: string;
  taskNo: string;
  title: string;
  status: ControlledWorkStatus;
  priority: ControlledWorkPriority;
  dueDate: string | null;
  notes: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  creatorId: string | null;
  creatorName: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  controlVersion: number;
  processKey: string | null;
  responsibleRoleCode: string | null;
  executorType: ControlledExecutorType | null;
  executorId: string | null;
  executorName: string | null;
  nextAction: string | null;
  waitingPartyType: string | null;
  waitingPartyId: string | null;
  waitingPartyName: string | null;
  waitingReason: string | null;
  sourceType: string;
  sourceId: string | null;
  sourceLabel: string | null;
  sourceThreadId?: string | null;
  exceptionReason: string | null;
  staleAt: string | null;
  activatedAt: string | null;
  companyId: string | null;
  companyName: string | null;
  rfqId: string | null;
  rfqNo: string | null;
  quotationId: string | null;
  quotationNo: string | null;
  salesOrderId: string | null;
  salesOrderNo: string | null;
  purchaseOrderId: string | null;
  purchaseOrderNo: string | null;
  shipmentId: string | null;
  shipmentNo: string | null;
  claimId: string | null;
  claimNo: string | null;
  isOverdue: boolean;
  isStale: boolean;
  isControlled: boolean;
  isException: boolean;
  openAlertCount: number;
  /** U4 trace back to the durable intake receipt. Optional for legacy tasks. */
  captureId?: string | null;
  captureSourceType?: string | null;
  captureExternalRef?: string | null;
  captureDisposition?: string | null;
}

export type CaptureSourceType =
  | "email"
  | "messenger"
  | "mcp"
  | "portal"
  | "file"
  | "phone"
  | "offline";

export type CaptureAvailability = "available" | "partial" | "unavailable";

export interface CaptureRecordItem {
  id: string;
  sourceType: CaptureSourceType;
  sourceChannel: string | null;
  externalRef: string | null;
  sourceOccurredAt: string | null;
  observedAt: string;
  materializedAt: string | null;
  clockStartedAt: string | null;
  clockBasis: string | null;
  actionability: "unknown" | "actionable" | "non_actionable";
  classificationStatus:
    | "pending"
    | "succeeded"
    | "needs_clarification"
    | "failed"
    | "not_required";
  intentCode: string | null;
  ambiguity: Record<string, unknown> | null;
  disposition:
    | "controlled_new"
    | "controlled_existing"
    | "clarification_visible"
    | "non_actionable"
    | "duplicate"
    | "denied"
    | "unsupported"
    | "failed_visible"
    | "escaped"
    | null;
  dispositionReason: string | null;
  primaryEntityType: string | null;
  primaryEntityId: string | null;
  primaryEntityLabel: string | null;
  controlledTaskId: string | null;
  controlledAt: string | null;
  escapedDetectedAt: string | null;
  escapedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CaptureRecordDetail extends CaptureRecordItem {
  events: Array<{
    id: string;
    eventType: string;
    actorType: "human" | "ai" | "system";
    actorName: string;
    interventionCause: string | null;
    detail: Record<string, unknown> | null;
    occurredAt: string;
  }>;
  operationalLinks: Array<{
    id: string;
    entityType: string;
    entityId: string;
    entityLabel: string | null;
    role: "source" | "primary" | "related" | "created";
    createdAt: string;
  }>;
}

export interface CaptureListResponse {
  items: CaptureRecordItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface CaptureMetricItem {
  code: string;
  availability: CaptureAvailability;
  value: number | null;
  unit: "ratio" | "count" | "milliseconds";
  numerator: number | null;
  denominator: number | null;
  sampleSize: number | null;
  unavailableReason: string | null;
  numeratorCaptureIds: string[];
  denominatorCaptureIds: string[];
  contributions: Array<{ captureId: string; value: number }>;
}

export interface CaptureMetricsResponse {
  window: { from: string; to: string };
  availability: CaptureAvailability;
  unavailableReason: string | null;
  sourceFreshnessAt: string | null;
  metrics: CaptureMetricItem[];
}

export interface CaptureBaselineDetail {
  id: string;
  label: string;
  windowFrom: string;
  windowTo: string;
  definitionVersion: string;
  availability: CaptureAvailability;
  unavailableReason: string | null;
  frozenAt: string | null;
  createdAt: string;
  createdByName: string;
  metrics: CaptureMetricItem[];
}

export interface ControlledWorkResponse {
  items: ControlledWorkItem[];
  total: number;
  limit: number;
  offset: number;
  summary: {
    total: number;
    open: number;
    waiting: number;
    overdue: number;
    stale: number;
    exceptions: number;
    uncontrolled: number;
  };
}

export interface ControlledWorkDetail extends ControlledWorkItem {
  canManageCorrectiveAction?: boolean;
  canReviewCorrectiveAction?: boolean;
  history: Array<{
    id: string;
    eventType: string;
    actorType: string;
    actorId: string | null;
    actorName: string;
    actorRoleCode: string | null;
    detail: Record<string, unknown> | null;
    createdAt: string;
  }>;
  handoffs: Array<{
    id: string;
    fromUserName: string;
    fromRoleCode: string | null;
    toUserName: string;
    toRoleCode: string | null;
    status: string;
    reason: string | null;
    dueAt: string | null;
    acceptedAt: string | null;
    acceptedByUserName: string | null;
    escalatedAt: string | null;
    escalationReason: string | null;
    createdAt: string;
  }>;
  alerts: Array<{
    id: string;
    severity: string;
    status: string;
    category: string;
    title: string;
    detail: string;
    dueAt: string | null;
    createdAt: string;
  }>;
}

export interface ReferenceBootstrap {
  currencies: Array<{ code: string; name: string; symbol: string }>;
  unitsOfMeasure: string[];
  brands: string[];
  manufacturers: string[];
  categories: Array<{
    id: string;
    code: string;
    name: string;
    parentId: string | null;
  }>;
}

export interface ReferenceWorkspace {
  bootstrap: ReferenceBootstrap;
  summary: {
    currencies: number;
    unitsOfMeasure: number;
    brands: number;
    manufacturers: number;
    categories: number;
  };
}

export interface CompanyListItem {
  id: string;
  legalName: string;
  displayName: string;
  countryCode: string;
  taxId: string;
  isActive: boolean;
  roles: string[];
  manager: string;
  managerUserId?: string | null;
  city: string;
  communicationLanguage?: string;
  legalNameLatin?: string;
}

export interface DirectTradeRecordLine {
  productId?: string;
  description: string;
  quantity: number;
  uom: string;
  supplierSku?: string;
  customerSku?: string;
  purchaseUnitPrice?: number;
  saleUnitPrice?: number;
}

export type DirectTradeSourceMail =
  | { kind: 'inbox'; threadId?: string; messageId?: string }
  | { kind: 'provider'; provider: 'gmail' | 'microsoft' | 'imap'; mailbox: string; externalId: string };
export type DirectTradeSourceMailView = DirectTradeSourceMail & { threadId?: string; messageId?: string; inboxHref?: string };

export interface DirectTradeRecordItem {
  incomingPaymentStatus?: string;
  outgoingPaymentStatus?: string;
  contract?: { id: string; number: string; contractNo: string; kind: string; status: string; companyId: string; acceptsNewLinks?: boolean } | null;
  contractShipments?: { id: string; shipmentNo: string; status: string }[];

  modeHistory?: {
    id: string;
    createdAt: string;
    actorLogin: string | null;
    reason: string;
    toMode: 'historical_completed' | 'direct_active';
  }[];
  buyerNameHistory?: {
    id: string;
    createdAt: string;
    actorLogin: string | null;
    actorUserId: string | null;
    reason: string;
    before: string | null;
    after: string;
  }[];
  id: string;
  recordNo: string;
  mode: "historical_completed" | "direct_active";
  status: "recorded" | "needs_follow_up" | "cancelled" | "voided";
  supplierCompanyId: string | null;
  supplierCompanyName: string;
  customerCompanyId: string | null;
  customerCompanyName: string | null;
  purchaseReference: string | null;
  purchaseDate: string | null;
  purchaseCurrencyCode: string;
  purchaseGoodsAmount: string | null;
  purchaseAdditionalCost: string | null;
  purchaseTotalAmount: string | null;
  saleReference: string | null;
  saleDate: string | null;
  saleCurrencyCode: string | null;
  saleTotalAmount: string | null;
  incoterm: string | null;
  carrierName: string | null;
  trackingRef: string | null;
  expectedArrivalDate?: string | null;
  trackingStage?: "quoted" | "client_confirmed" | "supplier_ordered" | "shipped" | "delivered" | "closed" | null;
  lines: DirectTradeRecordLine[];
  notes: string | null;
  sourceMail?: DirectTradeSourceMailView | null;
  sourceThreadId: string | null;
  sourceMessageId: string | null;
  sourceActivityId: string | null;
  createdByUserId: string;
  createdByName: string;
  voidedAt: string | null;
  voidedByUserId: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CompanyContact {
  id: string;
  companyId: string;
  fullName: string;
  email: string;
  phone: string;
  positionTitle: string;
  isPrimary: boolean;
  communicationLanguage?: string;
  fullNameLatin?: string;
}

export interface CompanyWorkspace {
  company: CompanyListItem & {
    notes: string;
    creditLimit: string | null;
    creditLimitCurrency: string | null;
    defaultPaymentTerms: string | null;
    defaultIncoterm: string | null;
    communicationLanguage?: string;
    bankAccounts: Array<{
      bankName: string;
      accountName: string;
      currencyCode: string;
      iban: string;
    }>;
    addresses: Array<{
      addressType: string;
      line1: string;
      line2?: string;
      postalCode?: string;
      city: string;
      countryCode: string;
    }>;
  };
  contacts: CompanyContact[];
  salesContext: {
    activeRfqs: number;
    openQuotations: number;
    openSalesOrders: number;
  };
  procurementContext: {
    supplierOffersPending: number;
    activePurchaseOrders: number;
  };
  balances: {
    receivables: string;
    payables: string;
  };
}

export interface ExternalDocument {
  status?: string;
  updatedAt?: string;
  financialState?: {
    cancellation: "cancelled" | "active" | "unknown";
    payment: "paid" | "partial" | "unpaid" | "unknown";
    remainingAmount: string | null;
    paidAmount: string | null;
    cancellationDocument: { docType: string; docNo: string } | null;
    cancelledDocument: { docType: string; docNo: string } | null;
  };
  id: string;
  docType: string;
  docNo: string;
  issuedAt: string;
  totalAmount: string;
  currencyCode: string;
  pdfUrl: string | null;
  provider: string;
}

export interface ProductIdentifier {
  type: string;
  value: string;
  isPrimary: boolean;
  companyScope?: string;
}

export interface SupplierProductLink {
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
  priceSchedule?: SupplierPriceSchedule | null;
  supplierCompanyId: string;
  supplierCompanyName: string;
  supplierProductCode: string;
  moq: number;
  qtyMultiple: number;
  leadTimeDays: number;
  preferred: boolean;
  lastKnownPrice: string;
}

export interface ProductListItem {
  id: string;
  internalCode: string;
  defaultName: string;
  manufacturerPartNumber: string | null;
  brand: string;
  manufacturer: string;
  category: string;
  baseUom: string;
  lifecycleStatus: "candidate" | "active" | "verified" | "discontinued";
  completenessScore: number;
  costPrice: string | null;
  costCurrencyCode: string | null;
  msrpPrice: string | null;
  msrpCurrencyCode: string | null;
  isActive: boolean;
  /** Tracking may only change while the product holds no stock (FEAT-041). */
  tracksSerial: boolean;
  tracksBatch: boolean;
  identifiers: ProductIdentifier[];
  supplierLinksCount: number;
}

export interface ProductWorkspace {
  product: ProductListItem & {
    description: string;
    packaging: Array<{
      packageName: string;
      unitQty: number;
      minOrderQty: number;
      qtyMultiple: number;
    }>;
  };
  supplierLinks: SupplierProductLink[];
  availability: {
    onHand: number | null;
    reserved: number | null;
    available: number | null;
    quarantine?: number | null;
    identities?: Array<{serialNumber:string|null; batchNumber:string|null; onHand:number; reserved:number; available:number; quarantine:number}> | null;
  };
  procurementContext: {
    activeRfqs: number;
    openPurchaseOrders: number | null;
    pendingSupplierOffers: number;
  };
}

export interface IntakeMessage {
  id: string;
  direction: "incoming" | "outgoing" | "note";
  senderText: string;
  bodyText: string;
  receivedAt: string;
  recipients?: { readonly to: readonly string[]; readonly cc: readonly string[] } | null;
  channel?: string | null;
  contentType?: string;
  state?: string;
  preparerType?: string | null;
  preparerLogin?: string | null;
  editorLogin?: string | null;
  approverLogin?: string | null;
  senderLogin?: string | null;
  providerMessageId?: string | null;
  failureCode?: string | null;
  failureDetail?: string | null;
  attachments?: Array<{
    id: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
  }>;
}

export interface CommunicationDraftSummary {
  id: string;
  bodyText: string;
  channel: string | null;
  state: string;
  riskLevel: string | null;
  autonomyMode: string | null;
  revision: number;
  preparerType: string | null;
  preparerLogin: string | null;
  editorLogin: string | null;
  approverLogin: string | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface CommunicationTransportSummary {
  id: string;
  channel: string;
  connectorId: string | null;
  externalThreadRef: string;
  label: string | null;
  isActive: boolean;
  disabledAt: string | null;
}

export interface CommunicationDeliveryAttemptSummary {
  id: string;
  messageId: string;
  attemptNo: number;
  retryCount: number;
  status: string;
  channel: string;
  recipient: string;
  senderIdentityId: string | null;
  providerMessageId: string | null;
  failureCode: string | null;
  failureDetail: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface InboxThreadListItem {
  id: string;
  sourceType: string;
  subject: string;
  senderText: string;
  status: "new" | "assigned" | "linked" | "converted" | "archived";
  assignedUser: string | null;
  companyName: string | null;
  contactName: string | null;
  receivedAt: string;
  version: string;
  latestMessagePreview: string;
  latestDirection?: "incoming" | "outgoing" | "note";
  latestRecipients?: readonly string[];
  isUnread?: boolean;
}

export interface InboxThreadMetrics {
  unread: number;
  untriaged: number;
  actionRequired: number;
}

export type InboxLinkedEntityType =
  | "rfq"
  | "sales_order"
  | "purchase_order"
  | "shipment"
  | "claim";

export interface InboxEntitySearchResult {
  id: string;
  entityType: InboxLinkedEntityType;
  entityRef: string;
  label: string;
  url: string;
}

export interface InboxThreadWorkspace {
  workMatch?: {state:'handled'|'differences'|'new'; reasons:string[];target?:{type:string;id:string;number:string};applied:boolean;revoked:boolean}|null;
  thread: InboxThreadListItem & {
    externalThreadRef: string;
    riskLevel: "normal" | "attention" | "urgent";
    suggestedCompanyName: string | null;
    intakeType:
      | "rfq"
      | "question"
      | "complaint"
      | "payment_inquiry"
      | "other"
      | null;
    linkedEntityType: string | null;
    linkedEntityId: string | null;
    linkedEntityRef: string | null;
  };
  messages: IntakeMessage[];
  availableCompanies: Array<{ id: string; displayName: string }>;
  linkedRfqId: string | null;
  controlledTaskId?: string | null;
  drafts?: CommunicationDraftSummary[];
  transports?: CommunicationTransportSummary[];
  deliveryAttempts?: CommunicationDeliveryAttemptSummary[];
}

export type SupplierOfferParseStatus = "pending" | "parsed" | "failed";
export type SupplierOfferRevisionKind = "extracted" | "manual_correction";
export type SupplierOfferRevisionStatus = "draft" | "reviewed";
export type SupplierOfferLineDisposition = "unresolved" | "quoted" | "no_bid";

export interface SupplierOfferInquiryLine {
  id: string;
  lineNo: number;
  requestedText: string;
  quantity: string;
  uom: string;
  requestedDueDate: string | null;
  supplierProductCode: string | null;
}

export interface SupplierOfferInquiryCandidate {
  id: string;
  inquiryNo: string;
  status: string;
  requestedAt: string;
  demandGroupId: string | null;
  lines: SupplierOfferInquiryLine[];
}

export interface SupplierOfferSourcePreview {
  messageId: string;
  senderText: string;
  bodyText: string;
  receivedAt: string;
}

export type SupplierPriceSchedule = { mode: "all_units" | "graduated"; tiers: { fromQuantity: string; unitPrice: string }[] };
export type SupplierTierSummaryData = {
  supplierProductId?: string | null; validUntil?: string | null;
  schedule: SupplierPriceSchedule; quantity: string; lineTotal: string; effectiveUnitPrice: string;
  appliedTier: SupplierPriceSchedule["tiers"][number]; nextTier: SupplierPriceSchedule["tiers"][number] | null;
};

export interface SupplierOfferRevisionLine {
  unconfirmedTiers?: SupplierPriceSchedule['tiers'];
  priceSchedule?: SupplierPriceSchedule;
  id: string;
  inquiryLineId: string | null;
  lineNo: number;
  disposition: SupplierOfferLineDisposition;
  descriptionSnapshot: string;
  supplierProductCode: string | null;
  quotedQty: string | null;
  uom: string | null;
  unitPrice: string | null;
  currencyCode: string | null;
  leadTimeDays: number | null;
  moq: string | null;
  qtyMultiple: string | null;
  validUntil: string | null;
  alternativeProductId: string | null;
  supplierNote: string | null;
}

export interface SupplierOfferRevision {
  id: string;
  responseId: string;
  version: number;
  kind: SupplierOfferRevisionKind;
  status: SupplierOfferRevisionStatus;
  supersedesRevisionId: string | null;
  supplierReference: string | null;
  currencyCode: string | null;
  validUntil: string | null;
  leadTimeDays: number | null;
  paymentTerms: string | null;
  incoterm: string | null;
  notes: string | null;
  createdAt: string;
  lines: SupplierOfferRevisionLine[];
}

export interface SupplierOfferParse {
  id: string;
  inquiryId: string;
  sourceThreadId: string | null;
  sourceMessageId: string | null;
  parseStatus: SupplierOfferParseStatus;
  parseFailure: string | null;
  createdAt: string;
  latestRevision: SupplierOfferRevision | null;
}

export interface SupplierOfferContextResult {
  thread: {
    id: string;
    companyId: string;
    companyName: string;
    subject: string;
    senderText: string;
  };
  inquiryCandidates: SupplierOfferInquiryCandidate[];
  sourcePreview: SupplierOfferSourcePreview[];
  parseHistory: SupplierOfferParse[];
}

export interface CorrectSupplierOfferRevisionLineRequest {
  priceSchedule?: SupplierPriceSchedule | null;
  inquiryLineId: string | null;
  disposition: SupplierOfferLineDisposition;
  description: string;
  supplierProductCode?: string | null;
  quotedQty?: string | number | null;
  uom?: string | null;
  unitPrice?: string | number | null;
  currencyCode?: string | null;
  leadTimeDays?: number | null;
  moq?: string | number | null;
  qtyMultiple?: string | number | null;
  validUntil?: string | null;
  alternativeProductId?: string | null;
  supplierNote?: string | null;
}

export interface CorrectSupplierOfferRevisionRequest {
  expectedVersion: number;
  supplierReference?: string | null;
  currencyCode?: string | null;
  validUntil?: string | null;
  leadTimeDays?: number | null;
  paymentTerms?: string | null;
  incoterm?: string | null;
  notes?: string | null;
  lines: CorrectSupplierOfferRevisionLineRequest[];
}

export type ManualSupplierResponseChannel = "phone" | "whatsapp" | "manual";

export interface CreateManualSupplierResponseRequest {
  sourceChannel: ManualSupplierResponseChannel;
  sourceOccurredAt: string;
  sourceExternalId?: string | null;
  senderSnapshot: string;
  attestationNote: string;
  responseText: string;
  supplierReference?: string | null;
  currencyCode?: string | null;
  validUntil?: string | null;
  leadTimeDays?: number | null;
  paymentTerms?: string | null;
  incoterm?: string | null;
  notes?: string | null;
  lines: CorrectSupplierOfferRevisionLineRequest[];
}

export interface ManualSupplierResponseResult {
  responseId: string;
  inquiryId: string;
  sourceChannel: ManualSupplierResponseChannel;
  sourceOccurredAt: string;
  evidenceManifestHash: string;
  taskId: string;
  revision: SupplierOfferRevision;
  reviewed: ReviewSupplierOfferRevisionResult | null;
  replayed: boolean;
}

export type UploadedSupplierResponseChannel = "file" | "whatsapp" | "portal";

export interface UploadedSupplierResponseResult {
  responseId: string;
  inquiryId: string;
  sourceChannel: UploadedSupplierResponseChannel;
  sourceOccurredAt: string;
  evidenceManifestHash: string;
  taskId: string;
  fileCount: number;
  parse: SupplierOfferParse;
  reviewed: ReviewSupplierOfferRevisionResult | null;
  replayed: boolean;
}

export type SupplierInquiryResponseRecovery =
  | {
      kind: "manual";
      draft: CreateManualSupplierResponseRequest;
      capture: ManualSupplierResponseResult;
    }
  | {
      kind: "uploaded";
      draft: {
        sourceChannel: UploadedSupplierResponseChannel;
        sourceOccurredAt: string;
        sourceExternalId: string | null;
        senderSnapshot: string;
        attestationNote: string;
        files: Array<{
          name: string;
          size: number;
          type: string;
          lastModified: number;
        }>;
      };
      capture: UploadedSupplierResponseResult;
    };

export interface ReviewSupplierOfferRevisionResult {
  revision: SupplierOfferRevision;
  offer: {
    id: string;
    offerNo: string;
    status: "reviewed";
    inquiryId: string;
    demandGroupId: string | null;
  };
}

export interface RfqLine {
  id: string;
  requestedText: string;
  productId: string | null;
  productName: string | null;
  quantity: number | null;
  uom: string;
  targetPrice: string | null;
  requestedDueDate: string | null;
}

export type SourcingBlocker =
  | "PRODUCT_UNRESOLVED"
  | "INVALID_DEMAND"
  | "NO_ELIGIBLE_SUPPLIER";

export type SupplierEligibilityCriterion =
  | "SUPPLIER_PRODUCT_LINK"
  | "PREFERRED_LINK"
  | "CURRENT_PRICE"
  /** The buyer named this supplier; the catalog had nothing to say (FEAT-139). */
  | "OPERATOR_ASSIGNED";

/** Why a supplier is proposed for this RFQ (FEAT-139). */
export type SupplierSuggestionReason = "CATALOG_LINK" | "NAMED_IN_REQUEST";

export interface SupplierSuggestion {
  supplierCompanyId: string;
  supplierCompanyName: string;
  reason: SupplierSuggestionReason;
  rfqLineIds: string[];
  matchedTerm: string | null;
}

export interface EligibleSupplierCandidate {
  tierPricingBasis?: SupplierTierSummaryData | null;
  supplierCompanyId: string;
  supplierCompanyName: string;
  supplierProductCode: string | null;
  preferred: boolean;
  criteria: SupplierEligibilityCriterion[];
  moq: number | null;
  qtyMultiple: number | null;
  leadTimeDays: number | null;
  lastKnownPrice: number | null;
  currency: string | null;
}

export interface EligibleSupplierLine {
  rfqLineId: string;
  productId: string | null;
  requestedText: string;
  quantity: number;
  uom: string;
  dueDate: string | null;
  blockers: SourcingBlocker[];
  candidates: EligibleSupplierCandidate[];
}

export interface EligibleSuppliersResult {
  rfqId: string;
  rfqNo: string;
  /** Whether the RFQ can be routed at all — not a statement about the catalog. */
  readiness: "ready" | "blocked";
  catalogCoverage: {
    linesWithCandidates: number;
    totalLines: number;
  };
  /** Proposals only; nothing is applied until the buyer accepts it. */
  suggestions: SupplierSuggestion[];
  lines: EligibleSupplierLine[];
  activeCycle: {
    demandGroupId: string;
    excludedLines: Array<{
      rfqLineId: string;
      requestedText: string;
      reason: string;
    }>;
    inquiries: Array<{
      inquiryId: string;
      inquiryNo: string;
      supplierCompanyId: string;
      supplierCompanyName: string;
      linesCount: number;
      status: string;
    }>;
  } | null;
}

export interface EligibleDemandSupplierLine {
  demandItemId: string;
  productId: string | null;
  requestedText: string;
  quantity: number;
  uom: string;
  dueDate: string | null;
  blockers: SourcingBlocker[];
  candidates: EligibleSupplierCandidate[];
}

export interface EligibleDemandSuppliersResult {
  demandGroupId: string;
  demandGroupLabel: string;
  sourceSalesOrderId: string;
  sourceSalesOrderNo: string;
  readiness: "ready" | "blocked";
  lines: EligibleDemandSupplierLine[];
  activeCycle: EligibleSuppliersResult["activeCycle"];
}

export interface CreateDemandSourcingInquiriesRequest {
  selections: Array<{
    supplierCompanyId: string;
    demandItemIds: string[];
  }>;
  responsibleUser?: string;
  deadlineAt?: string;
  notes?: string;
}

export interface CreateSourcingInquiriesRequest {
  selections: Array<{
    supplierCompanyId: string;
    rfqLineIds: string[];
  }>;
  excludedLines?: Array<{
    rfqLineId: string;
    reason: string;
  }>;
  responsibleUser?: string;
  deadlineAt?: string;
  notes?: string;
}

export interface CreateSourcingInquiriesResult {
  operationId: string;
  demandGroupId: string;
  inquiries: Array<{
    inquiryId: string;
    inquiryNo: string;
    supplierCompanyId: string;
    linesCount: number;
    status: "draft";
  }>;
}

export interface CreateRfqSourcingInquiriesResult extends CreateSourcingInquiriesResult {
  excludedLines: Array<{
    rfqLineId: string;
    requestedText: string;
    reason: string;
  }>;
}

export interface RfqListItem {
  id: string;
  rfqNo: string;
  status:
    | "new"
    | "under_review"
    | "sourcing"
    | "quoted"
    | "waiting_customer"
    | "converted"
    | "lost"
    | "closed";
  requesterCompanyId: string | null;
  requesterCompanyName: string;
  requesterContactName: string | null;
  responsibleUser: string;
  receivedAt: string;
  targetResponseAt: string | null;
  linesCount: number;
}

export interface LinkedQuotationSummary {
  id: string;
  quotationNo: string;
  status:
    | "draft"
    | "pending_approval"
    | "approved"
    | "sent"
    | "partially_revised"
    | "accepted"
    | "expired"
    | "rejected";
  currentRevisionNo: number;
}

export interface RfqWorkspace {
  rfq: RfqListItem & {
    participants?: import('./transaction-participants').TransactionParticipants | null;
    participantsVersion?: number;
    dealerCompanyName: string | null;
    endCustomerCompanyId?: string | null;
    endCustomerCompanyName: string | null;
    sourceThreadId: string | null;
    notes: string;
    nextAction: string;
    assignedPurchaser: string | null;
  };
  lines: RfqLine[];
  sourceThread: {
    id: string;
    subject: string;
    sourceType: string;
  } | null;
  sourceCapture: {
    id: string;
    sourceType: string;
  } | null;
  linkedQuotations: LinkedQuotationSummary[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}

export type QuotationStatus =
  | "draft"
  | "pending_approval"
  | "approved"
  | "sent"
  | "partially_revised"
  | "accepted"
  | "expired"
  | "rejected";

export interface LinkedSalesOrderSummary {
  id: string;
  orderNo: string;
  status:
    | "draft"
    | "confirmed"
    | "partially_sourced"
    | "fully_sourced"
    | "partially_fulfilled"
    | "fulfilled"
    | "closed"
    | "cancelled";
}

export type DocumentLegalStatus =
  | "draft"
  | "issued"
  | "sent"
  | "accepted"
  | "superseded";
export type DocumentAcceptanceMethod =
  | "email_reply"
  | "portal_click"
  | "signed_document"
  | "verbal_confirmed";

export interface DocumentLegalStatusInfo {
  documentStatusLegal: DocumentLegalStatus;
  documentIssuedAt?: string;
  documentSentAt?: string;
  documentAcceptedAt?: string;
  documentAcceptedBy?: string;
  documentAcceptanceMethod?: DocumentAcceptanceMethod;
}

export interface QuotationListItem {
  id: string;
  quotationNo: string;
  status: QuotationStatus;
  currentRevisionNo: number;
  requesterCompanyName: string;
  requesterCompanyId?: string;
  responsibleUser: string;
  currencyCode: string;
  totalAmount: string;
  validUntil: string;
  linkedRfqNo: string | null;
  documentLegalStatus?: DocumentLegalStatusInfo;
}

export interface PriceWaterfallStep {
  label: string;
  type: "base" | "discount" | "override" | "floor_check";
  value: number;
  runningTotal: number;
  detail?: string;
}

export interface QuotationLine {
  pricingBasisSnapshot?: { awards: { awardId: string; supplierCompanyId?: string; tierPricingBasis?: (SupplierTierSummaryData & { currency: string }) | null; supplierValidUntil: string | null }[] | null } | null;
  id: string;
  /** Durable source lineage for RFQ-derived quotations; absent on historical revisions. */
  rfqLineId?: string | null;
  productId?: string | null;
  requestedText: string;
  productName: string | null;
  quantity: number | null;
  uom: string;
  unitPrice: string;
  lineTotal: string;
  requiresExplicitPrice?: boolean;
  // marginBand and marginPct are gated by `pricing.margin.read` (FEAT-069 / brief §5.5).
  // null when the actor lacks the permission.
  marginBand: "healthy" | "watch" | "thin" | null;
  marginPct?: number | null;
  floorBreached?: boolean;
  overridePrice?: string;
  overrideBy?: string;
  overrideReason?: string;
  waterfall?: PriceWaterfallStep[];
}

export interface QuotationRevisionSummary {
  revisionId: string;
  revisionNo: number;
  status: QuotationStatus;
  createdAt: string;
  sentAt: string | null;
}

export type QuotationLayoutRow =
  | { type: "product"; lineId: string }
  | { id: string; type: "section" | "note"; text: string };

/**
 * The VAT position of a revision (FEAT-141). The rate is a snapshot taken when
 * it was worked out, not a live pointer: a later rate change must not rewrite
 * what a customer was already quoted.
 */
export interface QuotationVatSnapshot {
  basis:
    | "rule_override"
    | "counterparty_rule"
    | "domestic"
    | "export"
    | "undetermined";
  ruleId: string | null;
  label: string;
  /** Percentage a person reads: 18, not 0.18. */
  ratePct: number;
  resolvedAt: string;
}

export interface QuotationRevision {
  participants?: import('./transaction-participants').TransactionParticipants | null;
  revisionId: string;
  revisionNo: number;
  status: QuotationStatus;
  createdAt: string;
  sentAt: string | null;
  currencyCode: string;
  exchangeRateAtQuote: string | null;
  validUntil: string;
  incoterm: string;
  paymentTerms: string;
  subtotal: string;
  /** Net of tax. */
  totalAmount: string;
  vat?: QuotationVatSnapshot;
  lines: QuotationLine[];
  notOfferedLines?: Array<{
    rfqLineId: string;
    requestedText: string;
    reason: string;
  }>;
  layoutRows: QuotationLayoutRow[];
}

export interface QuotationApprovalContext {
  revisionId: string;
  revisionNo: number;
  revisionSnapshotHash: string;
  state: "requested" | "approved" | "rejected";
  requestedBy: {
    userId: string;
    login: string;
    displayName: string;
  };
  requestedAt: string;
  reasonSnapshot: string;
  policySnapshot: {
    approvalRequired: boolean;
    approvalReason: string;
    currencyCode: string;
    totalAmount: string;
    watchLinesCount: number;
    thinLinesCount: number;
  };
  decidedBy?: {
    userId: string;
    login: string;
    displayName: string;
  };
  decidedAt?: string;
  decisionReason?: string;
}

export interface QuotationPricingPreview {
  subtotal: string;
  /** Net of tax. */
  totalAmount: string;
  vat: QuotationVatSnapshot;
  vatAmount: string;
  /** What the customer pays: subtotal plus vatAmount. */
  grandTotal: string;
  watchLinesCount: number;
  thinLinesCount: number;
  approvalRequired: boolean;
  approvalReason: string;
  recommendedAction: string;
  lines: Array<{
    lineId: string;
    requestedText: string;
    unitPrice: string;
    lineTotal: string;
    // costBaseline / marginPercent / marginBand gated by FEAT-069 — null when scrubbed.
    marginBand: QuotationLine["marginBand"];
    costBaseline: string | null;
    marginPercent: number | null;
  }>;
}

export interface QuotationWorkspace {
  quotation: QuotationListItem & {
    linkedRfqId: string | null;
    /** Persisted explicit VAT override; null means automatic resolution. */
    vatRuleId?: string | null;
    notes: string;
    approvalRequired: boolean;
    approvalState: string;
    approval: QuotationApprovalContext | null;
    customerMessage: string;
  };
  currentRevision: QuotationRevision;
  /** Most recent sent snapshot; null when no revision was ever sent. */
  lastSentRevision?: QuotationRevision | null;
  currentRevisionSnapshotHash: string;
  revisions: QuotationRevisionSummary[];
  linkedRfq: {
    id: string;
    rfqNo: string;
    status: string;
  } | null;
  linkedSalesOrder: LinkedSalesOrderSummary | null;
  pricingPreview: QuotationPricingPreview;
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}

export type QuotationDeliveryLanguage = "en" | "ru" | "he";

export type QuotationDeliveryStatus =
  | "sending"
  | "sent"
  | "failed_before_send"
  | "outcome_unknown"
  | "confirmed_not_delivered"
  | "confirmed_delivered";

export interface QuotationDeliveryContext {
  quotation: {
    id: string;
    quotationNo: string;
    status: string;
    deliveryState: string;
    currentRevision: {
      revisionId: string;
      revisionNo: number;
      snapshotHash: string;
      approvalRequired: boolean;
      approvalValid: boolean;
    };
    customerCompanyId: string | null;
    customerCompanyName: string;
  };
  recipients: Array<{
    id: string;
    sourceType: "contact" | "channel";
    sourceId: string;
    email: string;
    displayName: string | null;
    isRecommended: boolean;
  }>;
  senderIdentities: Array<{
    id: string;
    provider: "gmail" | "microsoft" | "smtp";
    fromEmail: string;
    displayName: string | null;
    ready: boolean;
    reason: string | null;
  }>;
  generatedDocuments: Array<{
    id: string;
    title: string;
    language: QuotationDeliveryLanguage;
    sourceRevisionId: string;
    sourceRevisionNo: number;
    artifactSha256: string;
    artifactSize: number;
    sendStatus: string;
  }>;
  deliveries: Array<{
    id: string;
    status: QuotationDeliveryStatus;
    revisionId: string;
    revisionNo: number;
    generatedDocumentId: string;
    recipientEmail: string;
    senderFromEmail: string;
    subjectSnapshot: string;
    rfcMessageId: string;
    providerMessageId: string | null;
    failureCode: string | null;
    failureDetail: string | null;
    createdAt: string;
    updatedAt: string;
  }>;
  draft: {
    language: QuotationDeliveryLanguage;
    subject: string;
    bodyText: string;
  };
  actions: {
    canSend: boolean;
    canLookupProvider: boolean;
    canResolveUnknown: boolean;
  };
  blockers: Array<{ code: string; message: string }>;
}

export interface QuotationDeliveryRequest {
  revisionId: string;
  revisionNo: number;
  generatedDocumentId: string;
  recipientCandidateId: string;
  senderIdentityId: string;
  language: QuotationDeliveryLanguage;
  subject: string;
  bodyText: string;
}

export interface QuotationDeliveryResult {
  deliveryId: string;
  quotationId: string;
  revisionId: string;
  revisionNo: number;
  generatedDocumentId: string;
  quotationStatus: string;
  deliveryState: string;
  status: QuotationDeliveryStatus;
  recipientEmail: string;
  senderFromEmail: string;
  providerMessageId: string | null;
  rfcMessageId: string;
  sentAt: string | null;
  replayed: boolean;
}

export interface QuotationDeliveryLookupResult {
  deliveryId: string;
  status: "confirmed_delivered" | "confirmed_not_delivered" | "unknown";
  providerMessageId: string | null;
  checkedAt: string;
}

export type SalesOrderStatus =
  | "historical_executed"
  | "draft"
  | "confirmed"
  | "partially_sourced"
  | "fully_sourced"
  | "partially_fulfilled"
  | "fulfilled"
  | "closed"
  | "cancelled";

export interface ShipmentSummary {
  id: string;
  shipmentNo: string;
  status: string;
  etaDate: string | null;
  trackingRef: string;
}

export interface SalesOrderAuthorizationScope {
  kind: "initial" | "append";
  decision: "approved" | "not_required";
  reason: string;
  actorUserId: string | null;
  actorName: string | null;
  at: string | null;
  source: Record<string, unknown> | null;
  lineIds: string[];
  amount: string;
  currencyCode: string;
  beforeSnapshotHash: string | null;
  afterSnapshotHash: string;
}
export interface SalesOrderListItem {
  poBuyer?: {name:string; taxId:string|null; key:string};
  reviewedAppendTarget?: { id: string; updatedAt: string; snapshotHash: string };
  commitmentSnapshot?: { authorizationScopes?: SalesOrderAuthorizationScope[] } | null;
  id: string;
  orderNo: string;
  status: SalesOrderStatus;
  companyId?: string;
  customerCompanyName: string;
  endCustomerName?: string;
  responsibleUser: string;
  responsibleUserId?: string | null;
  origin?: "legacy" | "quotation" | "direct" | "trial" | "external_history";
  historicalFacts?: { source: Record<string, unknown>; paymentAssessment: string; deliveryAssessment: string } | null;
  sourceType?:
    | "customer_purchase_order"
    | "contract"
    | "repeat_order"
    | "manual_commitment"
    | "import"
    | "accepted_quotation"
    | "trial_case"
    | "legacy";
  sourceReference?: string | null;
  sourceIssuedAt?: string | null;
  approvalContext?: {
    decision: "approved" | "not_required";
    reason: string;
    approvedByUserId?: string | null;
    approvedByName?: string | null;
    acceptedBy?: string | null;
    acceptanceMethod?: string | null;
  } | null;
  sourceQuotationRevisionId?: string | null;
  sourceQuotationRevisionNo?: number | null;
  currencyCode: string;
  totalAmount: string;
  promisedDate: string;
  linkedQuotationNo: string;
  promisedDateConfirmed?: boolean;
  plannedMarginPct?: number | null;
  actualMarginPct?: number | null;
}

export interface DealerClientSummary {
  endCustomerName: string;
  ordersCount: number;
  lastOrderDate: string;
  orders: {
    orderNo: string;
    status: string;
    totalAmount: string;
    currencyCode: string;
    createdAt: string;
  }[];
}

export interface DealerClientsWorkspace {
  clients: DealerClientSummary[];
}

export interface SalesOrderLine {
  id: string;
  sourceQuotationLineId?: string | null;
  productId?: string | null;
  requestedText: string;
  productName: string | null;
  quantity: number;
  uom: string;
  unitPrice: string;
  lineTotal: string;
  reservedQty: number;
  procuredQty: number;
  shippedQty: number;
  deliveredQty: number;
  openQty: number;
  backOrderQty: number;
}

export interface SalesOrderWorkspace {
  order: SalesOrderListItem & {
    participants?: import('./transaction-participants').TransactionParticipants | null;
    linkedQuotationId: string;
    linkedRfqNo: string;
    paymentTerms: string;
    incoterm: string;
    balanceSummary: string;
    nextAction: string;
    notes?: string;
    notesUpdatedAt?: string;
    canEditNotes?: boolean;
    lockedPricesJson?: unknown;
    priceUnlockRequestedBy?: string | null;
    priceUnlockApprovedBy?: string | null;
    pricesLockedAt?: string | null;
    commissionPct?: number | null;
    commissionAmount?: string | null;
    commissionSplit?: Array<{
      userId: string;
      userName: string;
      role: string;
      pct: number;
    }>;
  };
  lines: SalesOrderLine[];
  fulfillment: {
    reservedQty: number;
    procuredQty: number;
    deliveredQty: number;
    openQty: number;
  };
  linkedQuotation: {
    id: string;
    quotationNo: string;
    status: string;
    currentRevisionNo: number;
  } | null;
  linkedShipments: ShipmentSummary[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}

export type SupplierInquiryStatus =
  | "draft"
  | "sent"
  | "partially_answered"
  | "answered"
  | "closed"
  | "cancelled";

export type SupplierOfferStatus =
  | "received"
  | "under_review"
  | "reviewed"
  | "selected"
  | "rejected"
  | "expired"
  | "closed";

export type PurchaseOrderStatus =
  | "historical_executed"
  | "draft"
  | "sent"
  | "supplier_exception"
  | "confirmed_by_supplier"
  | "partial_ready"
  | "in_transit"
  | "partially_received"
  | "received"
  | "closed"
  | "cancelled";

export interface UnsourcedDemandItem {
  demandGroupId: string;
  demandItemId: string;
  salesOrderId: string;
  salesOrderNo: string;
  salesOrderLineId: string;
  productId: string | null;
  productName: string | null;
  requestedText: string;
  openQty: number;
  procuredQty: number;
  uom: string;
}

export interface SupplierInquiryListItem {
  id: string;
  inquiryNo: string;
  status: SupplierInquiryStatus;
  deliveryState?: SupplierInquiryDeliveryState;
  supplierCompanyName: string;
  linkedOrderNo: string;
  responsibleUser: string;
  requestedAt: string;
  linesCount: number;
}

export type SupplierInquiryDeliveryState =
  | "not_sent"
  | "reserved"
  | "sending"
  | "sent"
  | "failed_before_send"
  | "outcome_unknown"
  | "confirmed_not_delivered"
  | "confirmed_delivered"
  | "legacy_unverified";

export type SupplierInquiryDeliveryStatus = Exclude<
  SupplierInquiryDeliveryState,
  "not_sent" | "legacy_unverified"
>;

export interface SupplierInquiryDeliveryLine {
  id: string;
  lineNo: number;
  requestedText: string;
  quantity: number;
  uom: string;
  requestedDueDate: string | null;
  supplierProductCode: string | null;
}

export interface SupplierInquiryDeliveryRecipient {
  id: string;
  sourceType: "channel" | "contact";
  sourceId: string;
  email: string;
  displayName: string | null;
  isRecommended: boolean;
}

export interface SupplierInquirySenderIdentity {
  id: string;
  kind: "gmail" | "microsoft" | "smtp";
  fromEmail: string;
  displayName: string | null;
  ready: boolean;
  reason: string | null;
}

export interface SupplierInquiryDeliveryAttempt {
  id: string;
  revision: number;
  status: SupplierInquiryDeliveryStatus;
  provider: "gmail" | "microsoft" | "smtp";
  senderFromEmail: string;
  recipientEmail: string;
  subjectSnapshot: string;
  providerMessageId: string | null;
  rfcMessageId: string | null;
  failureCode: string | null;
  failureDetail: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SupplierInquiryDeliveryContext {
  inquiry: {
    id: string;
    inquiryNo: string;
    status: SupplierInquiryStatus;
    deliveryState: SupplierInquiryDeliveryState;
    supplierCompanyId: string;
    supplierCompanyName: string;
    sourceType?: "rfq" | "sales_order";
    sourceRfqId: string | null;
    sourceRfqNo: string | null;
    sourceSalesOrderId?: string | null;
    sourceSalesOrderNo?: string | null;
    sourceReferenceNo?: string;
    deadlineAt: string | null;
    updatedAt: string;
    lines: SupplierInquiryDeliveryLine[];
  };
  recipients: SupplierInquiryDeliveryRecipient[];
  senderIdentities: SupplierInquirySenderIdentity[];
  languages: Array<"en" | "ru" | "he">;
  defaultLanguage: "en" | "ru" | "he";
  preview: {
    language: "en" | "ru" | "he";
    templateVersion: string;
    subject: string;
    bodyText: string;
    bodyHtml: string;
  };
  deliveries: SupplierInquiryDeliveryAttempt[];
  latestResponse?: SupplierInquiryResponseRecovery | null;
  actions: {
    canSend: boolean;
    canResolveUnknown: boolean;
  };
  blockers: Array<{ code: string; message: string }>;
}

export interface SupplierInquiryDeliveryRequest {
  expectedVersion: string;
  recipientCandidateId: string;
  senderIdentityId: string;
  language: "en" | "ru" | "he";
  note?: string;
  retryOfDeliveryId?: string;
  confirmDuplicateRisk?: boolean;
}

export interface SupplierInquiryDeliveryResult {
  deliveryId: string;
  inquiryId: string;
  inquiryStatus: SupplierInquiryStatus;
  deliveryState: SupplierInquiryDeliveryState;
  status: SupplierInquiryDeliveryStatus;
  providerMessageId: string | null;
  rfcMessageId: string;
  sentAt: string | null;
  replayed: boolean;
}

export interface SupplierOfferComparisonItem {
  id: string;
  offerNo: string;
  inquiryId: string;
  supplierCompanyName: string;
  status: SupplierOfferStatus;
  totalAmount: string;
  currencyCode: string;
  leadTimeDays: number;
  linkedOrderNo: string;
}

export interface PurchaseOrderListItem {
  origin?: "sourced" | "external_document" | "external_history";
  externalSource?: { reference: string; issuedAt: string | null; snapshot: Record<string, unknown> } | null;
  id: string;
  poNo: string;
  status: PurchaseOrderStatus;
  supplierCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string;
  totalAmount: string;
  etaDate: string;
  supplierConfirmedAt?: string | null;
  expectedShipDate?: string | null;
  currencyCode?: string;
  revision?: number;
  sentAt?: string | null;
  supplierException?: PurchaseOrderSupplierException | null;
}

export type PurchaseOrderCommunicationChannel =
  | "email"
  | "phone"
  | "whatsapp"
  | "portal"
  | "other";

export interface PurchaseOrderSupplierException {
  kind: "non_response" | "changed_terms" | "partial_confirmation";
  recordedAt: string;
  detail: string;
  communicationId: string;
}

export interface PurchaseOrderConversionResult {
  demandGroupId: string;
  purchaseOrders: Array<{
    id: string;
    poNo: string;
    supplierCompanyId: string;
    supplierCompanyName: string;
    currencyCode: string;
    lineCount: number;
    totalAmount: string;
  }>;
  replayed: boolean;
}

export interface LinePriceItem {
  supplierCompanyId: string;
  priceSchedule?: SupplierPriceSchedule | null;
  productId: string;
  lastKnownPrice: string | null;
  lastPriceCurrencyCode: string | null;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
}

export interface PurchaseOrderWorkspace {
  purchaseOrder: PurchaseOrderListItem & {
    paymentTerms: string;
    incoterm: string;
    nextAction: string;
    supplierCompanyId?: string | null;
  };
  // PO line cost fields (unitCost, freight/customs/broker/other, landedCostPerUnit)
  // are gated by `pricing.cost.read` (FEAT-069). null when actor lacks the permission.
  lines: Array<{
    id: string;
    requestedText: string;
    productName: string | null;
    productId?: string | null;
    quantity: number;
    confirmedQty?: number;
    receivedQty?: number;
    uom: string;
    unitCost: string | null;
    lineTotal: string;
    freightCost: string | null;
    customsCost: string | null;
    brokerFee: string | null;
    otherCost: string | null;
    landedCostPerUnit: string | null;
    moq: number | null;
    moqWarning: string | null;
    alternativeProductName: string | null;
    isSubstitution: boolean;
    tierPricingBasis?: (SupplierTierSummaryData & { currency: string }) | null;
    demandAwardId?: string | null;
    demandItemId?: string | null;
    sourceOfferLineId?: string | null;
    sourceSalesOrderLineId?: string | null;
  }>;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
  } | null;
  sourceOffer: {
    id: string;
    offerNo: string;
    supplierCompanyName: string;
  } | null;
  sourceOffers?: Array<{
    id: string;
    offerNo: string;
    supplierCompanyName: string;
  }>;
  linkedShipments: ShipmentSummary[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
  communications?: Array<{
    id: string;
    kind: string;
    channel: PurchaseOrderCommunicationChannel;
    direction: string;
    counterparty: string;
    occurredAt: string;
    externalRef: string;
    note: string | null;
  }>;
  payableIntent?: {
    id: string;
    status: string;
    currencyCode: string;
    amount: string;
    dueDate: string;
  } | null;
  controlledWork?: {
    id: string;
    taskNo: string;
    status: string;
    nextAction: string | null;
    exceptionReason: string | null;
  } | null;
  actions?: {
    canSend: boolean;
    canAmend: boolean;
    canConfirm: boolean;
    canRecordNonResponse: boolean;
    canCancel: boolean;
  };
  sourceCoverage?: Array<{
    demandItemId: string;
    salesOrderLineId: string | null;
    description: string;
    uom: string;
    requiredQty: number;
    awardedQty: number;
    orderedQty: number;
    confirmedQty: number;
    receivedQty: number;
    unsourcedQty: number;
    changedQty: number;
    supplierOutstandingQty: number;
    purchaseOrders: Array<{
      id: string;
      poNo: string;
      status: PurchaseOrderStatus;
      revision: number;
      orderedQty: number;
      confirmedQty: number;
      receivedQty: number;
      exceptionKind: PurchaseOrderSupplierException["kind"] | null;
    }>;
  }>;
}

export interface ProcurementWorkspace {
  unsourcedDemand: UnsourcedDemandItem[];
  supplierInquiries: SupplierInquiryListItem[];
  offersAwaitingSelection: SupplierOfferComparisonItem[];
  purchaseOrders: PurchaseOrderListItem[];
}

/* ── FEAT-088: Procurement comparison matrix ─────────────────────────── */

export type DemandGroupStatus = "open" | "awarded" | "closed";

export interface DemandGroupSummary {
  id: string;
  label: string;
  status: DemandGroupStatus;
  baseCurrency: string;
  deadlineAt: string | null;
  notes: string | null;
  sourceRfqIds: string[];
  sourceOrderLineIds: string[];
  sourceSalesOrderId: string | null;
  sourceSalesOrderNo: string | null;
  createdAt: string;
  awardedAt: string | null;
}

export interface ComparisonItem {
  id: string;
  productId: string | null;
  sku: string | null;
  description: string;
  needQty: number;
  awardedQty: number;
  uom: string;
  dueDate: string | null;
  sourceType: "rfq_line" | "sales_order_line" | null;
  sourceId: string | null;
}

export interface ComparisonSupplier {
  supplierCompanyId?: string | null;
  offerId: string;
  inquiryId: string;
  name: string;
  currency: string;
  respondedAt: string;
  totalOffer: string | null;
  leadTimeAggregate: number | null;
  status: string;
}

export interface ComparisonCell {
  tierPricingBasis?: SupplierTierSummaryData | null;
  tierPricingIssue?: string | null;
  qualification?: { allowed: boolean; reason: string };
  offerLineId: string;
  demandItemId: string;
  offerId: string;
  unitPrice: number;
  currency: string;
  unitPriceBase: number | null;
  leadDays: number | null;
  moq: number | null;
  multiples: number | null;
  validUntil: string | null;
  alternativeProductId: string | null;
}

export interface ComparisonMatrix {
  demandGroup: DemandGroupSummary;
  items: ComparisonItem[];
  suppliers: ComparisonSupplier[];
  cells: ComparisonCell[];
}

export interface DemandGroupListItem extends DemandGroupSummary {
  itemCount: number;
}

export type ShipmentStatus =
  | "historical_executed"
  | "planned"
  | "packed"
  | "dispatched"
  | "in_transit"
  | "in_customs"
  | "delivered_to_warehouse"
  | "partially_delivered_to_customer"
  | "delivered_to_customer"
  | "closed";

export type ShipmentDirection = "legacy" | "incoming" | "outgoing";

export interface ShipmentListItem {
  origin?: "sourced" | "external_document" | "external_history";
  externalSource?: { reference: string; issuedAt: string | null; snapshot: Record<string, unknown> } | null;
  id: string;
  shipmentNo: string;
  status: ShipmentStatus;
  routeLabel: string;
  logisticsOwner: string;
  linkedPurchaseOrderNo: string | null;
  linkedSalesOrderNo: string | null;
  etaDate: string | null;
  trackingRef: string;
  direction?: ShipmentDirection;
  revision?: number;
}

export interface InventoryMovementSummary {
  id: string;
  movementNo: string;
  movementType:
    | "opening_balance"
    | "reservation"
    | "stock_allocation"
    | "allocation_release"
    | "inbound_in_transit"
    | "warehouse_receipt"
    | "customer_dispatch"
    | "damage_quarantine"
    | "quarantine_release"
    | "quarantine_write_off"
    | "quarantine_return_to_supplier"
    | "customer_delivery";
  quantity: number;
  uom: string;
  effectiveAt: string;
}

export interface ShipmentWorkspace {
  shipment: ShipmentListItem & {
    mode: string;
    carrierName: string;
    fromLocation: string;
    toLocation: string;
    customsState: string;
    completionSummary: string;
    nextAction: string;
    billOfLadingNo?: string | null;
    vesselName?: string | null;
    voyageNo?: string | null;
    portOfLoading?: string | null;
    portOfDischarge?: string | null;
    containerNo?: string | null;
    awbNo?: string | null;
    airline?: string | null;
    departureAirport?: string | null;
    arrivalAirport?: string | null;
    direction?: ShipmentDirection;
    revision?: number;
  };
  linkedPurchaseOrder: {
    id: string;
    poNo: string;
    status: string;
    supplierCompanyName: string;
  } | null;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
    customerCompanyName: string;
  } | null;
  milestones: Array<{
    code: string;
    label: string;
    at: string;
    status: "done" | "current" | "pending";
  }>;
  loads: Array<{
    id: string;
    loadRef: string;
    description: string;
    productId: string;
    productName: string;
    quantity: number;
    dispatchedQty: number;
    receivedQty: number;
    deliveredQty: number;
    uom: string;
    status: string;
    executionState:
      | "awaiting_dispatch"
      | "awaiting_receipt"
      | "ready_for_delivery"
      | "partial_delivery"
      | "completed"
      | "on_hold";
    operatorBucket: "standard" | "customer_priority" | "exception" | "deferred";
    operatorPriority: "normal" | "expedite" | "defer";
    allocationPriority: "ready_now" | "watch" | "blocked";
    availableToDispatch: number;
    availableToReceive: number;
    availableToDeliver: number;
    remainingQty: number;
    operatorHoldReason: string | null;
    attentionLevel: "normal" | "attention" | "critical";
    attentionReason: string | null;
    blockingReason: string | null;
    recommendedAction: string;
    linkedPurchaseOrderLineId: string | null;
    linkedSalesOrderLineId: string | null;
    /**
     * BUG-228 contract item 1. Optional here (not just in practice) so a page
     * rendered against an API that has not deployed this yet keeps working —
     * callers still read these defensively (`Array.isArray`, `?? false`).
     */
    tracksSerial?: boolean;
    tracksBatch?: boolean;
    receivedIdentities?: Array<{
      serialNumber: string | null;
      batchNumber: string | null;
      receivedQty: number;
      damagedQty: number;
    }>;
  }>;
  receipts: Array<{
    id: string;
    eventType: "dispatch" | "receipt" | "delivery";
    loadId: string;
    loadRef: string;
    productName: string;
    quantity: number;
    uom: string;
    recordedAt: string;
    location: string;
    note: string;
  }>;
  summary: {
    dispatchedQty: number;
    receivedQty: number;
    deliveredQty: number;
    inTransitQty: number;
    loadsAwaitingDispatch: number;
    loadsAwaitingReceipt: number;
    loadsReadyForDelivery: number;
    blockedLoads: number;
    loadsOnHold: number;
    loadsRequiringAttention: number;
    completedLoads: number;
    expeditedLoads: number;
    deferredLoads: number;
    customerPriorityLoads: number;
    exceptionLoads: number;
  };
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
  events?: Array<{
    id: string;
    eventType:
      | "supplier_dispatch"
      | "warehouse_receipt"
      | "customer_dispatch"
      | "customer_delivery"
      | "hold"
      | "release"
      | "damage"
      | "shortage"
      | "document_discrepancy"
      | "discrepancy_resolved";
    shipmentLineId: string | null;
    quantity: number | null;
    fromBucket: string | null;
    toBucket: string | null;
    location: string;
    note: string;
    occurredAt: string;
    actorName: string;
  }>;
  discrepancies?: Array<{
    id: string;
    shipmentLineId: string | null;
    kind: "damage" | "shortage" | "document" | "hold";
    status: "open" | "resolved";
    quantity: number | null;
    note: string;
    resolutionNote: string | null;
    createdAt: string;
    resolvedAt: string | null;
  }>;
  capabilities?: {
    canDispatch: boolean;
    canReceive: boolean;
    canDeliver: boolean;
    canAllocate: boolean;
    canReportDiscrepancy: boolean;
    canClose: boolean;
  };
}

export interface InventoryMovementListItem {
  id: string;
  movementNo: string;
  movementType:
    | "opening_balance"
    | "reservation"
    | "stock_allocation"
    | "allocation_release"
    | "inbound_in_transit"
    | "warehouse_receipt"
    | "customer_dispatch"
    | "damage_quarantine"
    | "customer_delivery"
    // The register writes these too; the union simply had not kept up, so a
    // write-off was a type the client believed impossible.
    | "purchase_order_receipt_import"
    | "purchase_order_receipt_import_reversal"
    | "trial_out"
    | "trial_return"
    | "return_from_customer"
    | "return_to_supplier"
    | "manual_adjustment"
    | "write_off"
    | "stock_count";
  productId: string;
  productName: string;
  quantity: number;
  uom: string;
  /** Which units moved, when the product is tracked (FEAT-041). */
  serialNumber: string | null;
  batchNumber: string | null;
  fromBucket: string | null;
  toBucket: string | null;
  effectiveAt: string;
  referenceLabel: string;
}

/** One batch or serialized unit of a product, and what it holds (FEAT-041). */
export interface InventoryBalanceIdentity {
  serialNumber: string | null;
  batchNumber: string | null;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  quarantineQty: number;
}

export interface InventoryProductOption {
  id: string;
  defaultName: string;
  internalCode: string;
  baseUom: string;
  tracksSerial: boolean;
  tracksBatch: boolean;
}

export interface InventoryAllocationOption {
  id: string;
  orderNo: string;
  lines: Array<{ id: string; productId: string; productName: string; uom: string; remainingQty: number }>;
}

export interface InventoryBalanceItem {
  productId: string;
  productName: string;
  onHandQty: number;
  reservedQty: number;
  availableQty: number;
  inboundQty: number;
  outboundQty: number;
  quarantineQty: number;
  /** Empty when the ledger holds nothing identified for this product. */
  identities: InventoryBalanceIdentity[];
  lastMovementAt: string;
}

export interface InventoryMovementsWorkspace {
  balances: InventoryBalanceItem[];
  movements: InventoryMovementListItem[];
}

export interface InventoryMovementWorkspace {
  quarantineDisposition?: {
    remainingQuantity: number;
    history: Array<{
      id: string;
      movementNo: string;
      movementType: string;
      quantity: number;
      actor: string;
      reason: string;
      at: string;
    }>;
  };
  movement: InventoryMovementListItem & {
    sourceMovementId?: string;
    note: string;
    actor: string;
    inventoryEffect: string;
  };
  linkedShipment: {
    id: string;
    shipmentNo: string;
    status: string;
  } | null;
  linkedPurchaseOrder: {
    id: string;
    poNo: string;
    status: string;
  } | null;
  linkedSalesOrder: {
    id: string;
    orderNo: string;
    status: string;
  } | null;
  productBalance: InventoryBalanceItem;
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}

export type BalanceEntryKind =
  | "receivable"
  | "payable"
  | "advance_received"
  | "advance_issued"
  | "goods_obligation";

export type BalanceEntryStatus =
  | "current"
  | "overdue"
  | "scheduled"
  | "settled"
  | "cancelled";
export type BalanceFollowUpPriority = "normal" | "attention" | "critical";
export type BalanceReconciliationState =
  | "open"
  | "follow_up"
  | "evidence_pending"
  | "resolved";
export type BalanceResolutionOutcome =
  | "paid"
  | "written_off"
  | "credit_note_pending"
  | "rescheduled_agreement";
export type BalanceResolutionReason =
  | "customer_payment_received"
  | "supplier_payment_sent"
  | "commercial_writeoff"
  | "credit_note_expected"
  | "payment_plan_confirmed";

export interface BalanceReconciliationEvent {
  id: string;
  at: string;
  actor: string;
  action: "seeded" | "status_updated" | "rescheduled" | "settled" | "obligation_cancelled";
  summary: string;
}

export interface BalanceResolutionDocumentSummary {
  id: string;
  documentNo: string;
  title: string;
  status: "draft" | "issued" | "received";
  updatedAt: string;
}

export interface BalanceMatchingCandidate {
  id: string;
  documentNo: string;
  title: string;
  status: "draft" | "issued" | "received";
  entityType: string;
  entityId: string;
  matchScore: number;
  matchReason: string;
}

export interface BalanceEntryListItem {
  id: string;
  companyId: string;
  companyName: string;
  kind: BalanceEntryKind;
  referenceType: string;
  referenceNo: string;
  currencyCode: string;
  amount: string;
  originalAmount?: string;
  openAmount?: string;
  settledAmount?: string;
  revision?: number;
  sourceSalesOrderId?: string | null;
  sourcePurchaseOrderId?: string | null;
  dueDate: string;
  status: BalanceEntryStatus;
  note: string;
  followUpOwner: string | null;
  followUpPriority: BalanceFollowUpPriority | null;
  nextFollowUpAt: string | null;
  reconciliationState: BalanceReconciliationState;
  resolutionOutcome: BalanceResolutionOutcome | null;
  resolutionReason: BalanceResolutionReason | null;
  resolutionDocumentId: string | null;
  resolutionDocumentNo: string | null;
  resolutionDocuments: BalanceResolutionDocumentSummary[];
  matchingCandidates: BalanceMatchingCandidate[];
  reconciliationFlags: string[];
  recommendedNextAction: string;
  decisionSummary: string;
  lastActionAt: string | null;
  lastActionBy: string | null;
  reconciliationHistory: BalanceReconciliationEvent[];
  discrepancies?: Array<{
    id: string;
    discrepancyType: string;
    status: "open" | "resolved";
    description: string;
    owner: string;
    resolution: string | null;
    evidenceDocumentId: string | null;
    evidenceDocumentNo: string | null;
    openedByName: string;
    openedAt: string;
    resolvedByName: string | null;
    resolvedAt: string | null;
    revision: number;
  }>;
}

export interface LiquidityPicture {
  baseCurrencyCode: string;
  totalBaseAmount: string | null;
  state: "available" | "partial" | "unavailable";
  accounts: Array<{
    id: string;
    sourceSnapshotKey: string;
    accountKey: string;
    accountName: string;
    accountType: "bank" | "cash";
    currencyCode: string;
    balanceAmount: string | null;
    baseAmount: string | null;
    baseCurrencyCode: string;
    status: "available" | "unavailable";
    source: string;
    capturedAt: string;
    sourceFreshAt: string | null;
    freshness: { at: string; ageSeconds: number; stale: boolean };
    unavailableReason: string | null;
  }>;
  generatedAt: string;
}

export interface VatRecoveryPicture {
  items: Array<{
    id: string;
    sourceFiscalDocumentId: string;
    sourceFiscalDocumentNo: string;
    sourceFiscalDocumentType: string | null;
    sourcePurchaseOrderId: string | null;
    sourcePurchaseOrderNo: string | null;
    companyId: string | null;
    status:
      | "calculated"
      | "claimable"
      | "submitted"
      | "confirmed"
      | "expected"
      | "received"
      | "unavailable";
    currencyCode: string;
    vatAmount: string | null;
    source: string;
    sourceReference: string;
    sourceFreshAt: string | null;
    freshness: { at: string; ageSeconds: number; stale: boolean };
    unavailableReason: string | null;
    submittedAt: string | null;
    confirmedAt: string | null;
    expectedAt: string | null;
    receivedAt: string | null;
    revision: number;
    updatedAt: string;
  }>;
  availableSources: Array<{
    id: string;
    docNo: string;
    docType: string;
    companyName: string | null;
    currencyCode: string;
    vatAmount: string | null;
    provider: string;
    issuedAt: string;
  }>;
  generatedAt: string;
}

export interface CompanyBalanceSnapshot {
  companyId: string;
  companyName: string;
  receivables: string;
  payables: string;
  advances: string;
  overdueCount: number;
}

/**
 * FEAT-135 step 1. A reconciliation-act correction is reported beside the AR/AP
 * roll-up and never folded into it: the roll-up stays a snapshot of issued
 * documents and open orders.
 */
export interface BalanceAdjustmentItem {
  id: string;
  companyId: string;
  companyName: string;
  direction: "reduces_receivable" | "reduces_payable";
  currencyCode: string;
  amount: string;
  documentDate: string;
  documentRef: string | null;
  reason: string;
  status: "recorded" | "voided";
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  createdByName: string;
  createdAt: string;
}

export interface BalanceAdjustmentTotal {
  currencyCode: string;
  reducesReceivable: string;
  reducesPayable: string;
}

export interface BalanceAdjustmentsResponse {
  items: BalanceAdjustmentItem[];
  totals: BalanceAdjustmentTotal[];
}

export interface BalancesWorkspace {
  summary: {
    receivables: string;
    payables: string;
    advancesReceived: string;
    advancesIssued: string;
    goodsObligations: string;
    overdueCount: number;
    itemsWithFollowUp: number;
    criticalFollowUps: number;
    evidencePendingCount: number;
    readyForResolutionCount: number;
    candidateMatchCount: number;
    totalArIls: number;
    totalApIls: number;
    netPositionIls: number;
    arByCurrency: Array<{ currency: string; native: number; ils: number }>;
    apByCurrency: Array<{ currency: string; native: number; ils: number }>;
  };
  companySnapshots: CompanyBalanceSnapshot[];
  receivables: BalanceEntryListItem[];
  payables: BalanceEntryListItem[];
  advances: BalanceEntryListItem[];
  goodsObligations: BalanceEntryListItem[];
  overdueItems: BalanceEntryListItem[];
  followUpQueue: BalanceEntryListItem[];
}

export interface CompanyBalancesWorkspace {
  company: {
    id: string;
    displayName: string;
    legalName: string;
    roles: string[];
  };
  summary: {
    receivables: string;
    payables: string;
    advances: string;
    overdueCount: number;
  };
  entries: BalanceEntryListItem[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}

export interface ReportsWorkspace {
  financialControl: {
    overdueReceivablesCount: number;
    overduePayablesCount: number;
    scheduledAdvancesCount: number;
    goodsObligationsCount: number;
    criticalFollowUpsCount: number;
    itemsWithoutOwnerCount: number;
    evidencePendingCount: number;
    readyForResolutionCount: number;
    candidateMatchCount: number;
  };
  operations: {
    activeShipmentsCount: number;
    shipmentsAwaitingReceiptCount: number;
    partialDeliveryCount: number;
    openAlertsCount: number;
  };
  sales: {
    openRfqsCount: number;
    quotationsPendingApprovalCount: number;
    openSalesOrdersCount: number;
  };
  headline: Array<{
    label: string;
    value: string;
    tone: "neutral" | "attention" | "critical";
  }>;
  quickLinks: Array<{
    label: string;
    href: string;
    helper: string;
  }>;
}

export type ManagementDataState = "available" | "partial" | "unavailable";

export interface ManagementLineage {
  state: ManagementDataState;
  generatedAt: string;
  freshnessAt: string | null;
  stale: boolean;
  unavailableReasons: string[];
  sources: Array<{ code: string; label: string; drilldownHref: string }>;
}

export interface ManagementPicture {
  filter: Record<string, string | number | boolean | undefined>;
  generatedAt: string;
  openWork: {
    lineage: ManagementLineage;
    total: number;
    limit: number;
    offset: number;
    summary: {
      total: number;
      open: number;
      waiting: number;
      overdue: number;
      stale: number;
      exceptions: number;
      uncontrolled: number;
    };
    items: Array<{
      id: string;
      taskNo: string;
      title: string;
      status: string;
      priority: string;
      processKey: string | null;
      responsibleRoleCode: string | null;
      assigneeName: string | null;
      waitingPartyType: string | null;
      waitingPartyName: string | null;
      waitingReason: string | null;
      dueDate: string | null;
      isOverdue: boolean;
      isException: boolean;
      exceptionReason: string | null;
      nextAction: string | null;
      companyName: string | null;
    }>;
  };
  orderIntake: {
    lineage: ManagementLineage;
    count: number;
    nativeTotals: Array<{ currencyCode: string; amount: string }>;
    baseCurrencyCode: string;
    baseRevenueAmount: string | null;
    avgPlannedMarginPct: number | null;
    avgExpectedMarginPct: number | null;
    avgActualMarginPct: number | null;
  };
  unshippedPortfolio: {
    lineage: ManagementLineage;
    total: number;
    /** Past-due open commitments across the whole filtered portfolio (BUG-191). */
    overdueCount: number;
    limit: number;
    offset: number;
    nativeTotals: Array<{ currencyCode: string; amount: string }>;
    items: Array<{
      id: string;
      orderNo: string;
      customerName: string;
      status: string;
      ageDays: number;
      promisedDate: string;
      overdue: boolean;
      amount: string;
      currencyCode: string;
      marginState: ManagementDataState;
      plannedMarginPct: number | null;
      expectedMarginPct: number | null;
      actualMarginPct: number | null;
      calculatedAt: string | null;
    }>;
  };
  workingCapital: {
    lineage: ManagementLineage;
    stages: Array<{
      code: string;
      state: ManagementDataState;
      itemCount: number;
      quantities: Array<{ uom: string; quantity: number }>;
      nativeAmounts: Array<{ currencyCode: string; amount: string }>;
      unavailableReasons: string[];
      drilldownHref: string;
    }>;
  };
  receivables: {
    lineage: ManagementLineage;
    nativeTotals: Array<{ currencyCode: string; amount: string }>;
    overdueNativeTotals: Array<{ currencyCode: string; amount: string }>;
    items: Array<{
      id: string;
      referenceNo: string;
      customerName: string;
      dueDate: string;
      overdue: boolean;
      openAmount: string;
      currencyCode: string;
      owner: string | null;
      relatedOpenWorkCount: number;
    }>;
  };
  vatRecovery: {
    lineage: ManagementLineage;
    enabled: boolean;
    stages: Array<{
      status: string;
      itemCount: number;
      nativeTotals: Array<{ currencyCode: string; amount: string }>;
    }>;
  };
  liquidity: {
    lineage: ManagementLineage;
    state: ManagementDataState;
    baseCurrencyCode: string;
    totalBaseAmount: string | null;
    accounts: Array<{
      id: string;
      accountName: string;
      accountType: "bank" | "cash";
      currencyCode: string;
      balanceAmount: string | null;
      baseAmount: string | null;
      status: "available" | "unavailable";
      source: string;
      freshnessAt: string;
      stale: boolean;
      unavailableReason: string | null;
    }>;
  };
  margin: {
    lineage: ManagementLineage;
    avgPlannedMarginPct: number | null;
    avgExpectedMarginPct: number | null;
    avgActualMarginPct: number | null;
    partialCount: number;
    unavailableCount: number;
    ordersCount: number;
  };
  interventions: {
    lineage: ManagementLineage;
    total: number;
    byCause: Array<{ cause: string; count: number }>;
    evidence: Array<{
      sourceType: "capture" | "ai_execution";
      sourceId: string;
      cause: string;
      occurredAt: string;
    }>;
  };
  measurement: {
    lineage: ManagementLineage;
    window: { from: string; to: string };
    metrics: Array<{
      code: string;
      state: ManagementDataState;
      value: number | null;
      unit: string;
      unavailableReason: string | null;
      sampleSize: number | null;
    }>;
    managementPictureReadiness: {
      state: ManagementDataState;
      value: number;
      availableSections: number;
      requiredSections: number;
      unavailableSections: string[];
    };
  };
}

export type AlertSeverity = "info" | "attention" | "critical";

export interface AlertListItem {
  id: string;
  severity: AlertSeverity;
  status: "open" | "acknowledged";
  category: string;
  title: string;
  detail: string;
  dueAt: string | null;
  entityType: string;
  entityId: string;
  entityLabel: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  createdAt: string | null;
}

export interface AlertsWorkspace {
  summary: {
    critical: number;
    attention: number;
    info: number;
    open: number;
    acknowledged: number;
  };
  items: AlertListItem[];
}

export interface LinkedDocumentSummary {
  id: string;
  entityType: string;
  entityId: string;
  documentType: string;
  documentNo: string;
  title: string;
  status: "draft" | "issued" | "received";
  fileCount: number;
  updatedAt: string;
}

export interface ManagedUserSummary {
  id: string;
  login: string;
  email: string | null;
  displayName: string;
  roles: string[];
  permissions: string[];
  isActive: boolean;
  lastLoginAt: string | null;
}

export interface AuditEventItem {
  id: string;
  actorUserId: string | null;
  actorLogin: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  entityLabel: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface UserWorkspace {
  user: ManagedUserSummary;
  auditTrail: AuditEventItem[];
}

export interface LegalDocVersion {
  id: string;
  docType: "terms" | "privacy" | "dpa";
  version: string;
  contentHash: string;
  effectiveAt: string;
  createdAt: string;
}

export interface LegalAcceptanceStatus {
  terms: boolean;
  privacy: boolean;
  dpa: boolean;
}

export interface RoleCatalogItem {
  code: string;
  displayName: string;
  description: string;
  permissions: string[];
  isSystem: boolean;
  assignedUsersCount: number;
}

export interface RoleWorkspace {
  role: RoleCatalogItem;
  availablePermissions: string[];
  assignedUsers: ManagedUserSummary[];
  auditTrail: AuditEventItem[];
}

export type TrialCaseStatus =
  | "open"
  | "awaiting_report"
  | "successful"
  | "unsuccessful"
  | "inconclusive"
  | "converted"
  | "returned";

export interface TrialCaseListItem {
  id: string;
  caseNo: string;
  status: TrialCaseStatus;
  clientCompanyId: string;
  clientCompanyName: string;
  clientContactName: string | null;
  responsibleUser: string;
  issuedAt: string;
  dueAt: string | null;
  itemsCount: number;
  isOverdue: boolean;
}

export interface TrialItemRecord {
  id: string;
  lineNo: number;
  productId: string | null;
  productName: string;
  quantity: number;
  uomCode: string;
  unitPrice: string | null;
  currencyCode: string | null;
  notes: string | null;
}

export interface TrialCaseWorkspace {
  trialCase: {
    id: string;
    caseNo: string;
    status: TrialCaseStatus;
    clientCompanyId: string;
    clientCompanyName: string;
    clientContactName: string | null;
    responsibleUser: string;
    issuedAt: string;
    dueAt: string | null;
    reportText: string | null;
    reportSubmittedAt: string | null;
    outcomeNote: string | null;
    convertedToOrderId: string | null;
    convertedToOrderNo: string | null;
    notes: string | null;
    isOverdue: boolean;
    nextAction: string;
  };
  items: TrialItemRecord[];
  timeline: Array<{ at: string; label: string; actor: string }>;
}

export interface TrialCasesWorkspace {
  summary: {
    open: number;
    awaitingReport: number;
    overdue: number;
    total: number;
  };
  items: TrialCaseListItem[];
}

export type RateSource =
  | "manual" | "bank_of_israel" | "bank_of_israel_published" | "bank_of_israel_observed"
  | "ecb" | "open_exchange_rates" | "open_exchange_rates_published" | "central_bank_rf" | "central_bank_local";

export interface ExchangeRateRecord {
  id: string;
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  rateDate: string;
  source: RateSource;
  createdAt: string;
}

export interface CurrencyRatesWorkspace {
  baseCurrency: "ILS";
  latestRates: ExchangeRateRecord[];
  availableCurrencies: string[];
}

export interface SetManualRateRequest {
  fromCurrency: string;
  toCurrency: string;
  rate: string;
  rateDate: string;
}

export type ClaimStatus =
  | "open"
  | "under_review"
  | "accepted"
  | "rejected"
  | "resolved";
export type ClaimType = "from_customer" | "to_supplier";
export type ClaimCauseType =
  | "defect"
  | "short_delivery"
  | "wrong_item"
  | "quality"
  | "delay"
  | "other";
export type ClaimResolutionType =
  | "credit_note"
  | "replacement"
  | "full_refund"
  | "partial_credit"
  | "rejection";

export interface ClaimItemRecord {
  id: string;
  lineNo: number;
  productId: string | null;
  productName: string;
  quantity: number;
  uomCode: string;
  unitPrice: string | null;
  currencyCode: string | null;
  notes: string | null;
}

export interface ClaimListItem {
  id: string;
  claimNo: string;
  status: ClaimStatus;
  claimType: ClaimType;
  causeType: ClaimCauseType;
  clientCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string | null;
  claimAmount: string | null;
  currencyCode: string | null;
  dueAt: string | null;
  createdAt: string;
  isOverdue: boolean;
  itemsCount: number;
}

export interface ClaimDetail {
  id: string;
  claimNo: string;
  status: ClaimStatus;
  claimType: ClaimType;
  causeType: ClaimCauseType;
  clientCompanyId: string | null;
  clientCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string | null;
  linkedOrderId: string | null;
  linkedShipmentNo: string | null;
  linkedShipmentId: string | null;
  claimAmount: string | null;
  currencyCode: string | null;
  dueAt: string | null;
  compensationNote: string | null;
  replacementShipmentId: string | null;
  replacementShipmentNo: string | null;
  resolutionType: ClaimResolutionType | null;
  resolutionNote: string | null;
  resolvedAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  isOverdue: boolean;
  nextAction: string;
}

export interface ClaimWorkspace {
  claim: ClaimDetail;
  items: ClaimItemRecord[];
  timeline: Array<{ at: string; label: string; actor: string; inventoryReturn?: ClaimStockReceipt }>;
}

export interface ClaimStockReceipt {
  requested: boolean;
  posted: boolean;
  lines: Array<{
    claimItemId: string;
    quantity: number;
    serialNumber: string | null;
    batchNumber: string | null;
    sourceShipmentLineId: string | null;
    movementId: string | null;
    movementNo: string | null;
    outcome: "posted" | "not_posted";
    reason?: "no_product" | "not_accepted" | "not_requested" | "already_received";
  }>;
}

export interface ClaimReceiptOptions {
  sourceRequired: boolean;
  items: Array<{
    claimItemId: string;
    remainingQuantity: number;
    tracksBatch: boolean;
    tracksSerial: boolean;
    unitMatches: boolean;
    baseUomCode: string;
  }>;
  sources: Array<{
    claimItemId: string;
    sourceShipmentLineId: string;
    shipmentNo: string;
    loadRef: string;
    serialNumber: string | null;
    batchNumber: string | null;
    remainingQuantity: number;
  }>;
}

export interface ClaimsWorkspace {
  summary: {
    open: number;
    underReview: number;
    overdue: number;
    total: number;
  };
  items: ClaimListItem[];
}

// --- Document Generation ---

export type DocumentType =
  | "quotation"
  | "specification"
  | "invoice"
  | "sales_order"
  | "shipment"
  | "cmr"
  | "packing_list"
  | "consignment_note";
export type DocumentLanguage = "ru" | "en" | "he";
export type DocumentSendStatus = "created" | "sent";

export interface GeneratedDocumentSummary {
  id: string;
  entityType: string;
  entityId: string;
  documentType: DocumentType;
  language: DocumentLanguage;
  version: number;
  title: string;
  sendStatus: DocumentSendStatus;
  sentAt: string | null;
  createdByLogin: string;
  createdAt: string;
  sourceRevisionId: string | null;
  sourceRevisionNo: number | null;
  artifactSha256: string | null;
  artifactSize: number | null;
}

export interface DocumentTemplateSummary {
  id: string;
  documentType: DocumentType;
  language: DocumentLanguage;
  name: string;
  isDefault: boolean;
  updatedAt: string;
}

export interface DocumentTemplateDetail extends DocumentTemplateSummary {
  htmlContent: string;
}

export interface ColumnMapping {
  priceTiers?: { layout: 'columns' | 'rows'; mode: SupplierPriceSchedule['mode'] | ''; columns: { quantity: string; price: string }[] };
  supplierCode: string | null;
  productName: string | null;
  unitPrice: string | null;
  currencyCode: string | null;
  moq: string | null;
  leadTimeDays: string | null;
  effectiveFromCol: string | null;
  effectiveUntilCol: string | null;
  headerRow: number;
  dataStartRow: number;
}

export interface PriceListImportRecord {
  id: string;
  supplierCompanyId: string;
  supplierName: string;
  importedAt: string;
  fileName: string;
  status: string;
  totalRows: number;
  processedRows: number;
  progressPercent: number;
  matchedRows: number;
  unmatchedRows: number;
  errorRows: number;
  attemptCount: number;
  startedAt: string | null;
  completedAt: string | null;
  failureMessage: string | null;
}

export interface UnmatchedItem {
  priceSchedule?: SupplierPriceSchedule;
  id: string;
  rowNumber: number;
  supplierCode: string;
  productName: string;
  unitPrice: number;
  currencyCode: string;
  effectiveFrom?: string | null;
  effectiveUntil?: string | null;
}

export interface PaginatedUnmatchedItems {
  items: UnmatchedItem[];
  total: number;
  limit: number;
  offset: number;
  supplierCompanyId: string;
}

export type LandedCostType =
  | "freight"
  | "customs"
  | "insurance"
  | "handling"
  | "other";
export type LandedCostDistributionMethod = "by_value" | "by_weight" | "equal";
export type LandedCostLinkedEntityType = "shipment" | "purchase_order";

export interface DistributedCostLine {
  lineNo: number;
  productName: string;
  quantity: number;
  costShare: string;
  costPerUnit: string;
}

export interface LandedCostEntryRecord {
  id: string;
  linkedEntityType: LandedCostLinkedEntityType;
  linkedEntityId: string;
  linkedEntityNo: string;
  costType: LandedCostType;
  description: string;
  amount: string;
  currencyCode: string;
  distributionMethod: LandedCostDistributionMethod;
  distributedJson: DistributedCostLine[] | null;
  notes: string | null;
  createdBy: string;
  createdAt: string;
}

export interface LandedCostPerLine {
  lineNo: number;
  productName: string;
  poUnitPrice: string;
  totalLandedCostPerUnit: string;
  landedCostAdded: string;
}

export interface LandedCostSummary {
  linkedEntityType: LandedCostLinkedEntityType;
  linkedEntityId: string;
  linkedEntityNo: string;
  entries: LandedCostEntryRecord[];
  totalLandedCost: string;
  perLineSummary: LandedCostPerLine[];
  distributionWarnings: string[];
}

export type PricingScopeType =
  | "global"
  | "manufacturer"
  | "category"
  | "client";
export type PricingRuleType = "markup_pct" | "margin_pct";

export interface PricingRuleRecord {
  id: string;
  name: string;
  scopeType: PricingScopeType;
  scopeValue: string | null;
  ruleType: PricingRuleType;
  ruleValue: string;
  priority: number;
  validFrom: string | null;
  validUntil: string | null;
  isActive: boolean;
  notes: string | null;
  createdBy: string;
  createdAt: string;
}

export interface AppliedPricingRule {
  ruleId: string;
  ruleName: string;
  scopeType: PricingScopeType;
  ruleType: PricingRuleType;
  ruleValue: string;
  computedMarkupPct: number;
}

export interface PricingCalculation {
  costPrice: number;
  sellingPrice: number;
  markupPct: number;
  marginPct: number;
  appliedRule: AppliedPricingRule | null;
  belowMinMargin: boolean;
}

export interface PricingRulesWorkspace {
  rules: PricingRuleRecord[];
  globalRule: PricingRuleRecord | null;
}

export interface MessengerConnectionRecord {
  id: string;
  platform: string;
  webhookUrl: string | null;
  isActive: boolean;
  credentialConfigured: boolean;
}

export interface MessengerUserLink {
  id: string;
  tenantId: string;
  platform: string;
  platformUserId: string;
  displayName: string | null;
  systemUserId: string | null;
  isActive: boolean;
}

export interface MessengerWorkspace {
  connections: MessengerConnectionRecord[];
  userLinks: MessengerUserLink[];
}

export interface CommunicationPolicyRecord {
  id: string;
  roleCode: string;
  channel: "email" | "telegram" | "whatsapp" | "*";
  action: "reply" | "alert" | "approval" | "delegation" | "capture" | "*";
  riskLevel: "normal" | "attention" | "urgent" | "*";
  autonomyMode: "read_only" | "draft_only" | "approval_required" | "autonomous";
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface EmailConnectionRecord {
  id: string;
  accountEmail: string;
  displayName: string | null;
  isActive: boolean;
  tokenExpiresAt: string | null;
}

export interface SendEmailRequest {
  to: string;
  subject: string;
  bodyHtml: string;
  bodyText?: string;
  attachments?: Array<{
    filename: string;
    contentBase64: string;
    mimeType: string;
  }>;
  linkedEntityType?: string;
  linkedEntityId?: string;
  linkedEntityNo?: string;
}

// --- Customer Portal ---

export interface PortalMe {
  portalUserId: string;
  email: string;
  name: string;
  companyId: string | null;
  companyName: string;
  canPlaceOrders: boolean;
  lang: string;
  activeTenantId: string;
  allTenantIds: string[];
}

export interface PortalTenantSummary {
  tenantId: string;
  companyName: string;
  active: boolean;
}

export interface PortalOrder {
  id: string;
  orderNo: string;
  status: string;
  totalAmount: string;
  currencyCode: string;
  promisedDate: string;
  balanceSummary: string;
  nextAction: string;
}

export interface PortalShipment {
  id: string;
  shipmentNo: string;
  status: string;
  etaDate: string | null;
  trackingRef: string;
  carrier: string;
  mode: string;
  fromLocation: string;
  toLocation: string;
  linkedOrderNo: string | null;
}

export interface PortalOrderDetail extends PortalOrder {
  paymentTerms: string;
  incoterm: string;
  shipments: PortalShipment[];
}

export interface PortalRfq {
  id: string;
  rfqNo: string;
  status: string;
  receivedAt: string;
  linesCount: number;
  hasQuotation: boolean;
  subject?: string | null;
  channel?: string | null;
}

export interface PortalAccountManager {
  state: 'available' | 'unavailable';
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface PortalRfqDetail {
  id: string; rfqNo: string; status: string; receivedAt: string; targetResponseAt: string | null;
  lines: Array<{ id: string; lineNo: number; requestedText: string; quantity: string | null; uomCode: string; requestedDueDate: string | null }>;
  quotations: Array<{ id: string; quotationNo: string; status: string }>;
}

export interface PortalTrial {
  id: string; caseNo: string; status: string; issuedAt: string; dueAt: string | null;
  items: Array<{ id: string; productName: string; quantity: string; uomCode: string }>;
}

export interface PortalDocument {
  id: string;
  documentType: string;
  documentNo: string;
  title: string;
  status: string;
  source: "generated_document" | "fiscal_document" | "linked_document";
  sourceUpdatedAt: string;
  hasArtifact: boolean;
  downloadState?: 'check_on_download' | 'provider_artifact_unavailable' | 'linked_artifact_unavailable';
}

export interface PortalBalance {
  totalDebt: string;
  overdueDebt: string;
  currencyCode: string;
  nextPayment?: { amount: string; dueDate: string };
  items: PortalBalanceItem[];
}

export interface PortalBalanceItem {
  orderNo: string;
  totalAmount: string;
  currencyCode: string;
  balanceSummary: string;
  promisedDate: string;
}

// --- Operational Reporting ---

export interface ReportFilter {
  dateFrom?: string;
  dateTo?: string;
  managerName?: string;
  companyId?: string;
  companyName?: string;
}

export interface SalesReportLine {
  orderNo: string;
  customerName: string;
  managerName: string;
  confirmedAt: string;
  totalAmount: string;
  currencyCode: string;
  status: string;
}
export interface SalesReport {
  filter: ReportFilter;
  lines: SalesReportLine[];
  totals: Record<string, string>;
  generatedAt: string;
}

export interface ArReportLine {
  companyName: string;
  totalOwed: string;
  overdueAmount: string;
  oldestDueDate: string;
  currencyCode: string;
  followUpOwner: string | null;
}
export interface ArReport {
  filter: ReportFilter;
  lines: ArReportLine[];
  totalOwed: string;
  totalOverdue: string;
  generatedAt: string;
}

export interface ApReportLine {
  companyName: string;
  totalOwed: string;
  overdueAmount: string;
  oldestDueDate: string;
  currencyCode: string;
}
export interface ApReport {
  filter: ReportFilter;
  lines: ApReportLine[];
  generatedAt: string;
}

export interface ShipmentDelayLine {
  orderNo: string;
  customerName: string;
  managerName: string;
  promisedDate: string;
  daysOverdue: number;
  shipmentStatus: string;
}
export interface ShipmentDelayReport {
  lines: ShipmentDelayLine[];
  generatedAt: string;
}

export interface OpenObligationLine {
  orderNo: string;
  customerName: string;
  productName: string;
  openQty: number;
  uom: string;
  promisedDate: string;
}
export interface OpenObligationsReport {
  lines: OpenObligationLine[];
  generatedAt: string;
}

export interface RfqConversionReport {
  filter: ReportFilter;
  total: number;
  inProgress: number;
  won: number;
  lost: number;
  conversionRate: string;
  averageResponseHours: string;
  generatedAt: string;
}

export interface DashboardWidgets {
  openRfqsCount: number;
  overdueRfqsCount: number;
  openOrdersCount: number;
  overduePaymentsInCount: number;
  overduePaymentsOutCount: number;
  activeAlertsCount: number;
  shipmentsInTransitCount: number;
  totalArIls: number;
  totalApIls: number;
}

export interface MarginReportLine {
  orderNo: string;
  customerName: string;
  managerName: string;
  confirmedAt: string;
  totalAmount: string;
  currencyCode: string;
  baseCurrencyCode: string | null;
  revenueAmount: string | null;
  plannedCostAmount: string | null;
  expectedCostAmount: string | null;
  actualCostAmount: string | null;
  landedCostAmount: string | null;
  currencyEffectAmount: string | null;
  returnCreditAmount: string | null;
  plannedMarginPct: number | null;
  expectedMarginPct: number | null;
  actualMarginPct: number | null;
  deviation: number | null;
  hasLandedCost: boolean;
  calculationState: "available" | "partial" | "unavailable";
  unavailableReasons: string[];
  calculatedAt: string | null;
}

export interface MarginReport {
  filter: {
    dateFrom?: string;
    dateTo?: string;
    managerName?: string;
  };
  lines: MarginReportLine[];
  avgPlannedMarginPct: number | null;
  avgExpectedMarginPct: number | null;
  avgActualMarginPct: number | null;
  partialCount: number;
  unavailableCount: number;
  generatedAt: string;
}

// ── Compliance ────────────────────────────────────────────────────────────────

export type DsarRequestType =
  | "access"
  | "rectification"
  | "erasure"
  | "export"
  | "objection";
export type DsarStatus = "pending" | "in_progress" | "completed" | "rejected";

export interface DsarDto {
  id: string;
  tenantId: string;
  requestType: DsarRequestType;
  subjectEmail: string;
  subjectName?: string;
  status: DsarStatus;
  requestedAt: string;
  dueAt?: string;
  completedAt?: string;
  assignedTo?: string;
  notesJson?: { text: string };
  createdAt: string;
  updatedAt: string;
}

export interface CreateDsarDto {
  requestType: DsarRequestType;
  subjectEmail: string;
  subjectName?: string;
  notes?: string;
}

export type ErasureStatus = "pending" | "in_progress" | "completed" | "failed";
export type ErasureScope = "auth_user" | "crm_contacts" | "audit_actor";

export interface ErasureJobDto {
  id: string;
  tenantId: string;
  dsarId?: string;
  targetUserId?: string;
  targetEmail: string;
  status: ErasureStatus;
  erasureScope: ErasureScope[];
  completedAt?: string;
  errorJson?: unknown;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type IncidentSeverity = "low" | "medium" | "high" | "critical";
export type IncidentStatus = "open" | "contained" | "resolved" | "closed";

export interface SecurityIncidentDto {
  id: string;
  tenantId: string;
  title: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  detectedAt: string;
  containedAt?: string;
  resolvedAt?: string;
  regulatorNotificationDueAt?: string;
  gdpr72hDeadlineAt?: string;
  isIsraeliSevereIncident: boolean;
  affectedDataTypes: string[];
  affectedTenants: string[];
  notesJson?: { text: string };
  createdAt: string;
  updatedAt: string;
}

export type RetentionTrigger =
  | "created_at"
  | "last_login"
  | "order_closed"
  | "document_sent";
export type RetentionLegalBasis =
  | "gdpr_contract"
  | "gdpr_legitimate_interest"
  | "il_financial"
  | "il_security_log";

export interface RetentionPolicyDto {
  id: string;
  tenantId: string;
  entityType: string;
  retentionDays: number;
  retentionTrigger: RetentionTrigger;
  legalBasis: RetentionLegalBasis;
  notes?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type VatRuleType = "standard" | "reduced" | "zero";

export interface VatRuleDto {
  id: string;
  countryCode: string;
  ruleType: VatRuleType;
  rate: number;
  label: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface VatRulesWorkspace {
  rules: VatRuleDto[];
}

// ── Returns / RMA ──────────────────────────────────────────────────────────

export type ReturnStatus =
  | "requested"
  | "approved"
  | "in_transit"
  | "received"
  | "credited"
  | "rejected";

export interface ReturnListItem {
  id: string;
  returnNo: string;
  status: ReturnStatus;
  customerCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string;
  linkedOrderId: string;
  totalAmount: string | null;
  currencyCode: string | null;
  linesCount: number;
  createdAt: string;
}

export interface ReturnWorkspace {
  returnRequest: ReturnListItem;
  lines: Array<{
    id: string;
    productName: string;
    quantity: number;
    uom: string;
    unitPrice: string | null;
    reason: string;
    notes: string | null;
  }>;
  creditNote: {
    issued: boolean;
    amount: string | null;
    issuedAt: string | null;
  };
  timeline: Array<{ at: string; label: string; actor: string }>;
}

// ── Contracts (FEAT-143 step B) ─────────────────────────────────────────────

export type ContractKind = "sales" | "purchase";
export type ContractStatus = "draft" | "active" | "closed" | "voided";

/**
 * `GET /contracts?companyId=` and `GET /contracts/:id` both return this shape
 * (a bare object for the single-contract routes, `{ items: ContractItem[] }`
 * for the list route) — the plan's U1 field table plus `companyName` and the
 * server-computed `isExpired` (D3: expiry is never stored, only derived from
 * `status === 'active' && validUntil < today`).
 */
export interface ContractItem {
  id: string;
  companyId: string;
  companyName: string;
  contractNo: string;
  number: string;
  kind: ContractKind;
  status: ContractStatus;
  signedOn: string | null;
  validFrom: string | null;
  validUntil: string | null;
  ceilingAmount: string | null;
  currencyCode: string | null;
  notes: string | null;
  createdByUserId: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  voidedAt: string | null;
  voidedByUserId: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  isExpired: boolean;
}
export type DocumentArtifactKind = 'fiscal_document' | 'linked_document';
export interface DocumentArtifactSource {
  kind: DocumentArtifactKind; id: string; tenantId: string; updatedAt: string; fingerprint: string;
  parentType: 'sales_order' | 'company'; parentId: string; companyId: string; companyName: string;
  documentNo: string; documentType: string; title: string; provider: string | null; externalId: string | null;
  currencyCode: string | null; totalAmount: string | null; vatAmount: string | null; issuedAt: string | null;
}
export interface DocumentArtifactState {
  source: DocumentArtifactSource; revision: number; state: 'check_on_download' | 'unavailable' | 'unpublished';
  attachmentId: string | null; operationId: string | null; operationState: string | null; publishedAt: string | null;
}
export interface DocumentArtifactRequest {
  operationId: string; expectedRevision: number; sourceUpdatedAt: string; sourceFingerprint: string; confirmed: true;
  attachmentId?: string; attachmentHash?: string; attachmentSize?: number;
}
export interface DocumentArtifactPrepared extends DocumentArtifactState {
  confirmation: Omit<DocumentArtifactRequest, 'operationId' | 'confirmed'>;
  file: { id: string; fileName: string; size: number };
}
