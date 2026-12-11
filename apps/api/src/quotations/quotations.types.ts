import type { SupplierTierBasis } from '../procurement/supplier-price-tiers';
import type { TransactionParticipants } from '../common/transaction-participants';
import { BadRequestException } from '@nestjs/common';

export type {
  DocumentLegalStatus,
  DocumentAcceptanceMethod,
  DocumentLegalStatusInfo,
  UpdateDocumentLegalStatusDto,
} from '../common/document-legal-status.types';
import type { DocumentLegalStatusInfo } from '../common/document-legal-status.types';

export type QuotationStatus =
  | 'draft'
  | 'pending_approval'
  | 'approved'
  | 'sent'
  | 'partially_revised'
  | 'accepted'
  | 'expired'
  | 'rejected';

export interface QuotationApprovalRevisionRef {
  revisionId: string;
  revisionNo: number;
}

export interface RequestQuotationApprovalDto extends QuotationApprovalRevisionRef {
  revisionSnapshotHash: string;
  reason?: string;
}

export interface DecideQuotationApprovalDto extends QuotationApprovalRevisionRef {
  reason?: string;
}

export interface QuotationApprovalContext {
  revisionId: string;
  revisionNo: number;
  revisionSnapshotHash: string;
  state: 'requested' | 'approved' | 'rejected';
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

export interface LinkedSalesOrderSummary {
  id: string;
  orderNo: string;
  status:
    | 'draft'
    | 'confirmed'
    | 'partially_sourced'
    | 'fully_sourced'
    | 'partially_fulfilled'
    | 'fulfilled'
    | 'closed'
    | 'cancelled';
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
  type: 'base' | 'discount' | 'override' | 'floor_check';
  value: number;
  runningTotal: number;
  detail?: string;
}

export interface SupplierAwardPricingSnapshot {
  tierPricingBasis?: SupplierTierBasis;
  awardId: string;
  demandGroupId: string;
  demandItemId: string;
  offerId: string;
  offerNo: string;
  offerLineId: string;
  supplierCompanyId: string;
  supplierName: string;
  supplierReference: string | null;
  awardedQuantity: string;
  nativeCurrency: string;
  nativeUnitCost: string;
  baseCurrency: string;
  baseUnitCost: string;
  quotationCurrency: string;
  quotationUnitCost: string;
  nativeToBaseFxRate: string;
  nativeToBaseFxSource: 'identity' | 'proc_demand_award.unitPriceBase';
  nativeToBaseFxCapturedAt: string;
  baseToQuotationFxRate: string;
  baseToQuotationFxSource: 'identity';
  baseToQuotationFxCapturedAt: string;
  supplierValidUntil: string;
}

export interface QuotationLinePricingBasisSnapshot {
  source: 'proc_demand_award';
  capturedAt: string;
  quotationCurrency: string;
  quotationUnitCost: string;
  plannedUnitPrice: string;
  quotedQuantity: string;
  uom: string;
  productName: string | null;
  appliedRule: {
    ruleId: string;
    ruleName: string;
    scopeType: 'global' | 'manufacturer' | 'category' | 'client';
    ruleType: 'markup_pct' | 'margin_pct';
    ruleValue: string;
    computedMarkupPct: number;
  } | null;
  appliedMarkupPct: number;
  plannedMarginPct: number;
  plannedMarginAmount: string;
  awards: SupplierAwardPricingSnapshot[];
}

export interface QuotationLine {
  id: string;
  /** Stable link to the RFQ request line; absent on historical/manual lines. */
  rfqLineId?: string | null;
  /** A copied request has no authorized selling price until a staff override supplies one. */
  requiresExplicitPrice?: true;
  productId?: string;
  requestedText: string;
  productName: string | null;
  quantity: number | null;
  uom: string;
  costPrice: string;
  unitPrice: string;
  lineTotal: string;
  marginBand: 'healthy' | 'watch' | 'thin' | null;
  marginPct?: number;
  floorBreached?: boolean;
  overridePrice?: string;
  overrideBy?: string;
  overrideReason?: string;
  waterfall?: PriceWaterfallStep[];
  moqWarning?: string;
  alternativeProductName?: string | null;
  isSubstitution?: boolean;
  pricingBasisSource?: 'catalog_product' | 'server_estimate';
  pricingBasisSnapshot?: QuotationLinePricingBasisSnapshot;
}

/** RFQ demand intentionally not offered to the customer; never a priced/order line. */
export interface QuotationNotOfferedLine {
  rfqLineId: string;
  requestedText: string;
  reason: string;
}

export interface QuotationRevisionSummary {
  revisionId: string;
  revisionNo: number;
  status: QuotationStatus;
  createdAt: string;
  sentAt: string | null;
}

export interface QuotationProductLayoutRow {
  type: 'product';
  lineId: string;
}

export interface QuotationStructuralLayoutRow {
  id: string;
  type: 'section' | 'note';
  text: string;
}

export type QuotationLayoutRow =
  | QuotationProductLayoutRow
  | QuotationStructuralLayoutRow;

export interface QuotationProductLayoutInputRow {
  type: 'product';
  lineId?: string;
  productId?: string;
  requestedText: string;
  quantity: number | null;
  uom?: string;
  priceOverride?: { unitPrice: number; reason: string };
  /** Explicit customer selling price for a NEW catalog row. Existing/awarded rows use their native guards. */
  customerPrice?: { unitPrice: number; reason: string };
}

/** Internal caller-TX adapter. IDs and commercial facts come from retained review. */
export interface ReviewedQuotationCommand {
  kind: 'quotation.create' | 'quotation.add';
  requesterCompanyId: string;
  currencyCode: string;
  lines: Array<{ originalItemId: string; productId: string; requestedText: string; quantity: number | null; uom: string; customerPrice: { unitPrice: number; reason: string } }>;
  responsibleUserId?: string;
  validUntil?: string;
  incoterm?: string;
  paymentTerms?: string;
  notes?: string;
  linkedRfqId?: string | null;
  target?: { id: string; revisionId: string; revisionNo: number; baseSnapshotHash: string };
}

export interface QuotationStructuralLayoutInputRow {
  id?: string;
  type: 'section' | 'note';
  text: string;
}

export type QuotationLayoutInputRow =
  | QuotationProductLayoutInputRow
  | QuotationStructuralLayoutInputRow;

export interface UpdateQuotationRowsCommand {
  revisionId: string;
  revisionNo: number;
  baseSnapshotHash: string;
  rows: QuotationLayoutInputRow[];
}

/** Select or clear the explicit VAT rule on one editable quotation revision. */
export interface UpdateQuotationVatRuleCommand {
  revisionId: string;
  revisionNo: number;
  baseSnapshotHash: string;
  /** Null clears the override and restores the normal automatic VAT position. */
  vatRuleId: string | null;
}

/**
 * The VAT position of a revision, pinned when it is first worked out (FEAT-141).
 *
 * The rate is a snapshot, not a pointer to a rule: `VatRule` carries no dates,
 * so a rate change — Israel 17% to 18%, Russia 20% to 22% — would otherwise
 * rewrite the tax on every quotation ever issued. What a customer was quoted
 * has to stay what they were quoted.
 */
export interface QuotationVatSnapshot {
  basis:
    | 'rule_override'
    | 'counterparty_rule'
    | 'domestic'
    | 'export'
    | 'undetermined';
  /** The rule this came from, for tracing. Null when no rate could be justified. */
  ruleId: string | null;
  /** The rule's own label, e.g. "VAT 18%". Empty for export or undetermined. */
  label: string;
  /** Percentage a person reads: 18, not 0.18. */
  ratePct: number;
  /** When the rate was pinned. */
  resolvedAt: string;
}

export interface QuotationRevision {
  participants?: TransactionParticipants | null;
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
  /** Net of tax. Kept as the net figure everything downstream already means. */
  totalAmount: string;
  /** Absent on revisions written before FEAT-141; resolved on first read. */
  vat?: QuotationVatSnapshot;
  lines: QuotationLine[];
  /** Customer-visible disposition, separate from financial lines and totals. */
  notOfferedLines?: QuotationNotOfferedLine[];
  layoutRows?: QuotationLayoutRow[];
}

export interface QuotationPricingPreview {
  subtotal: string;
  /** Net of tax, as before FEAT-141. */
  totalAmount: string;
  /** The pinned position; always present so a screen can state it. */
  vat: QuotationVatSnapshot;
  /** Tax on the current subtotal at the pinned rate. */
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
    marginBand: QuotationLine['marginBand'];
    costBaseline: string | null;
    marginPercent: number | null;
  }>;
}

export interface QuotationWorkspace {
  quotation: QuotationListItem & {
    linkedRfqId: string | null;
    /** Set only when a service account created this draft; decides what it may see. */
    createdByServiceUserId?: string;
    /** Persisted explicit VAT override; null/absent means automatic resolution. */
    vatRuleId?: string | null;
    notes: string;
    approvalRequired: boolean;
    approvalState: string;
    approval?: QuotationApprovalContext | null;
    customerMessage: string;
  };
  currentRevision: QuotationRevision;
  /** Latest revision confirmed delivered to the customer; null means none is evidenced. */
  lastSentRevision: QuotationRevision | null;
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

/** Manual drafts may be unpriced internally; public entrypoints retain their price guard. */
export interface CreateQuotationRequest {
  requesterCompanyName: string;
  requesterCompanyId?: string;
  linkedRfqId?: string;
  copyRfqLines?: true;
  responsibleUser?: string;
  currencyCode?: string;
  validUntil?: string;
  notes?: string;
  incoterm?: string;
  paymentTerms?: string;
  lines?: Array<{
    requestedText: string;
    quantity?: number | null;
    uom?: string;
    productName?: string | null;
    unitPrice?: number;
  }>;
  totalAmount?: number | string;
}

/** IDs are opaque; supplied values must be exactly one nonempty string. */
export function normalizeLinkedRfqId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException('linkedRfqId must be one nonempty string');
  }
  return value.trim();
}
