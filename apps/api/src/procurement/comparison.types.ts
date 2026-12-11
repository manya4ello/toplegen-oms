import type { SupplierTierBasis } from './supplier-price-tiers';
/**
 * Procurement comparison matrix types (FEAT-088 / Brief 2).
 *
 * Wire-format types for the matrix endpoint. Frontend consumes these
 * directly; backend Prisma rows are mapped into them in
 * ProcurementComparisonService.
 */

export type DemandGroupStatus = 'open' | 'awarded' | 'closed';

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

/** List endpoint response — summary + denormalised item count for the workspace UI. */
export interface DemandGroupListItem extends DemandGroupSummary {
  itemCount: number;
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
  sourceType: 'rfq_line' | 'sales_order_line' | null;
  sourceId: string | null;
}

export interface ComparisonSupplier {
  supplierCompanyId?: string | null;
  /** Supplier offer id — one entry per (supplier × inquiry) combination. */
  offerId: string;
  inquiryId: string;
  name: string;
  currency: string;
  /** When the offer was received (proxy for response time). */
  respondedAt: string;
  /** Aggregate of all offer lines for this supplier in this comparison. */
  totalOffer: string | null;
  leadTimeAggregate: number | null;
  /** Status pulled through from the offer ('received' / 'under_review' / etc.). */
  status: string;
}

export interface ComparisonCell {
  tierPricingBasis?: SupplierTierBasis | null;
  tierPricingIssue?: string | null;
  qualification?: { allowed: boolean; reason: string };
  /** Durable offer-line identity used by the award command. */
  offerLineId: string;
  demandItemId: string;
  /** Matches `ComparisonSupplier.offerId`. */
  offerId: string;
  unitPrice: number;
  currency: string;
  /** Computed in baseCurrency at offer-receipt time when currency != base. */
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
  /** Sparse cells — missing (item, supplier) pair = "no offer". */
  cells: ComparisonCell[];
}

export interface CreateDemandGroupRequest {
  label: string;
  baseCurrency?: string;
  deadlineAt?: string;
  notes?: string;
  sourceRfqIds?: string[];
  sourceOrderLineIds?: string[];
  items: Array<{
    productId?: string | null;
    sku?: string | null;
    description: string;
    needQty: number;
    uom: string;
    dueDate?: string;
    sourceType?: 'rfq_line' | 'sales_order_line';
    sourceId?: string;
  }>;
}

export interface AwardSplit {
  /** Reviewed supplier-offer line selected for this slice. */
  offerLineId: string;
  /** Quantity awarded to the reviewed line. Must be > 0. */
  qty: number;
}

export interface AwardComparisonRequest {
  awards: AwardSplit[];
}

export interface AwardComparisonResult {
  /** Immutable supplier-award rows. PO conversion is deferred to U16. */
  awardIds: string[];
  /** The demand group's new status post-award. */
  demandGroupStatus: DemandGroupStatus;
}
