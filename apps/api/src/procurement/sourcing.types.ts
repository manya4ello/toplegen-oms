import type { evaluateSupplierPrice } from './supplier-price-tiers';
export type SourcingBlocker =
  | 'PRODUCT_UNRESOLVED'
  | 'INVALID_DEMAND'
  | 'NO_ELIGIBLE_SUPPLIER';

/**
 * Blockers that genuinely stop a request from leaving (FEAT-139).
 *
 * `PRODUCT_UNRESOLVED` and `NO_ELIGIBLE_SUPPLIER` describe what the catalog
 * could not answer on its own — not what a buyer is allowed to do. A line whose
 * item is not in our catalog is an ordinary supplier question ("do you carry
 * this?"), and a buyer who names the supplier has answered it. Only demand that
 * cannot be asked for at all — no quantity, no unit — stops the request.
 */
export const FATAL_SOURCING_BLOCKERS: readonly SourcingBlocker[] = [
  'INVALID_DEMAND',
];

export function isRoutableLine(blockers: readonly SourcingBlocker[]): boolean {
  return !blockers.some((blocker) => FATAL_SOURCING_BLOCKERS.includes(blocker));
}

export type SupplierEligibilityCriterion =
  | 'SUPPLIER_PRODUCT_LINK'
  | 'PREFERRED_LINK'
  | 'CURRENT_PRICE'
  /** The buyer named this supplier; the catalog had nothing to say (FEAT-139). */
  | 'OPERATOR_ASSIGNED';

export interface EligibleSupplierCandidate {
  tierPricingBasis?: ReturnType<typeof evaluateSupplierPrice> | null;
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
  quantity: number | null;
  uom: string;
  dueDate: string | null;
  blockers: SourcingBlocker[];
  candidates: EligibleSupplierCandidate[];
}

/**
 * Why a supplier is being proposed for this RFQ (FEAT-139). The screen shows
 * the reason next to the name so the buyer accepts a suggestion knowingly
 * rather than trusting an unexplained list.
 */
export type SupplierSuggestionReason =
  /** The supplier already carries a catalogued product on one of these lines. */
  | 'CATALOG_LINK'
  /** The request itself names the company, in its text or a line. */
  | 'NAMED_IN_REQUEST';

export interface SupplierSuggestion {
  supplierCompanyId: string;
  supplierCompanyName: string;
  reason: SupplierSuggestionReason;
  /** Lines this suggestion would cover if accepted. */
  rfqLineIds: string[];
  /** For NAMED_IN_REQUEST, the name or alias that actually matched. */
  matchedTerm: string | null;
}

export interface ExcludedRfqLineSnapshot {
  rfqLineId: string;
  requestedText: string;
  reason: string;
}

export interface EligibleSuppliersResult {
  rfqId: string;
  rfqNo: string;
  /**
   * Whether this RFQ can be routed at all. Driven by FATAL_SOURCING_BLOCKERS
   * only — it is not a statement about catalog coverage, which
   * `catalogCoverage` reports separately so the screen can say how much it
   * worked out by itself without implying the rest is forbidden.
   */
  readiness: 'ready' | 'blocked';
  catalogCoverage: {
    linesWithCandidates: number;
    totalLines: number;
  };
  /** Proposals only — nothing here is applied until the buyer accepts it. */
  suggestions: SupplierSuggestion[];
  activeCycle: {
    demandGroupId: string;
    excludedLines: ExcludedRfqLineSnapshot[];
    inquiries: Array<{
      inquiryId: string;
      inquiryNo: string;
      supplierCompanyId: string;
      supplierCompanyName: string;
      linesCount: number;
      status: string;
    }>;
  } | null;
  lines: EligibleSupplierLine[];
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
  readiness: 'ready' | 'blocked';
  activeCycle: Omit<
    NonNullable<EligibleSuppliersResult['activeCycle']>,
    'excludedLines'
  > | null;
  lines: EligibleDemandSupplierLine[];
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

export interface CreateDemandSourcingInquiriesRequest {
  selections: Array<{
    supplierCompanyId: string;
    demandItemIds: string[];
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
    status: 'draft';
  }>;
}

export interface CreateRfqSourcingInquiriesResult extends CreateSourcingInquiriesResult {
  excludedLines: ExcludedRfqLineSnapshot[];
}
