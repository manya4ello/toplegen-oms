import type { TransactionParticipants } from '../common/transaction-participants';
import type { CustomerPoImportInput } from './customer-po-import.types';
export type { DocumentLegalStatus, DocumentAcceptanceMethod, DocumentLegalStatusInfo, UpdateDocumentLegalStatusDto } from '../common/document-legal-status.types';
import type { DocumentLegalStatusInfo } from '../common/document-legal-status.types';

export type SalesOrderStatus =
  | 'draft'
  | 'historical_executed'
  | 'confirmed'
  | 'in_progress'
  | 'completed'
  | 'partially_sourced'
  | 'fully_sourced'
  | 'partially_fulfilled'
  | 'fulfilled'
  | 'closed'
  | 'cancelled';

export type SalesOrderOrigin = 'legacy' | 'quotation' | 'direct' | 'trial' | 'external_history';

export interface HistoricalCustomerOrderFacts {
  executionAssessment: 'executed';
  paymentAssessment: 'paid' | 'unpaid' | 'partial' | 'unknown';
  deliveryAssessment: 'delivered' | 'partial' | 'not_delivered' | 'unknown';
  source: Omit<CustomerPoImportInput, 'files'>;
}

export type DirectSalesOrderSourceType =
  | 'customer_purchase_order'
  | 'contract'
  | 'repeat_order'
  | 'manual_commitment'
  | 'import';

export interface SalesOrderApprovalContext {
  initialScopeHash?: string;
  decision: 'approved' | 'not_required';
  reason: string;
  approvedByUserId?: string | null;
  approvedByName?: string | null;
  acceptedBy?: string | null;
  acceptanceMethod?: string | null;
}

export interface SalesOrderCommitmentAuthorizationScope {
  kind: 'initial' | 'append';
  decision: 'approved' | 'not_required';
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

export interface ReviewedSalesOrderCommand {
  kind: 'sales_order.create' | 'sales_order.add';
  customerCompanyId: string;
  currencyCode: string;
  approvalContext: Pick<SalesOrderApprovalContext, 'decision' | 'reason'>;
  responsibleUserId?: string;
  sourceType?: Exclude<DirectSalesOrderSourceType, 'customer_purchase_order'>;
  sourceReference?: string;
  sourceIssuedAt?: string | null;
  paymentTerms?: string;
  incoterm?: string;
  promisedDate?: string;
  notes?: string;
  target?: { id: string; updatedAt: string; snapshotHash: string };
  lines: Array<{ originalItemId: string; productId: string; requestedText: string;
    quantity: number; uom: string; unitPrice: number; sellingPriceReason: string }>;
}

export interface SalesOrderCommitmentSnapshot {
  authorizationScopes?: SalesOrderCommitmentAuthorizationScope[];
  quotationId?: string;
  quotationNo?: string;
  revisionId?: string;
  revisionNo?: number;
  currencyCode: string;
  totalAmount: string;
  paymentTerms: string;
  incoterm: string;
  lines: SalesOrderLine[];
  acceptedAt?: string | null;
  acceptedBy?: string | null;
  acceptanceMethod?: string | null;
}

export interface CreateDirectSalesOrderInput {
  /** Trusted intake only; never a generic creation option. */
  historicalFacts?: HistoricalCustomerOrderFacts;
  customerCompanyName: string;
  customerCompanyId: string | null;
  /** Server-built from reviewed file-backed PO intake only. */
  poBuyer?: { name: string; taxId: string | null; key: string };
  responsibleUser: string;
  responsibleUserId: string;
  currencyCode: string;
  paymentTerms: string;
  incoterm: string;
  promisedDate?: string;
  notes?: string;
  sourceType: DirectSalesOrderSourceType;
  sourceReference: string;
  /** Original issue date on the external customer document, not our promise date. */
  sourceIssuedAt?: string | null;
  /** SHA-256 of an imported source file; not exposed in API workspaces. */
  sourceDocumentHash?: string | null;
  approvalContext: SalesOrderApprovalContext;
  lines: Array<{
    productId?: string | null;
    requestedText: string;
    quantity: number;
    uom?: string;
    productName?: string | null;
    unitPrice: number;
  }>;
}

export interface ShipmentSummary {
  id: string;
  shipmentNo: string;
  status: string;
  etaDate: string | null;
  trackingRef: string;
}

export interface SalesOrderListItem {
  reviewedAppendTarget?: { id: string; updatedAt: string; snapshotHash: string };
  participants?: TransactionParticipants | null;
  sourceQuotationSnapshotHash?: string | null;
  historicalFacts?: HistoricalCustomerOrderFacts | null;
  id: string;
  orderNo: string;
  status: SalesOrderStatus;
  companyId?: string;
  poBuyer?: { name: string; taxId: string | null; key: string };
  customerCompanyName: string;
  endCustomerName?: string;
  responsibleUser: string;
  responsibleUserId?: string | null;
  origin?: SalesOrderOrigin;
  sourceType?: DirectSalesOrderSourceType | 'accepted_quotation' | 'trial_case' | 'legacy';
  sourceReference?: string | null;
  sourceIssuedAt?: string | null;
  /** Internal persistence/fingerprint field; stripped from returned DTOs. */
  sourceDocumentHash?: string | null;
  approvalContext?: SalesOrderApprovalContext | null;
  commitmentSnapshot?: SalesOrderCommitmentSnapshot | null;
  sourceQuotationRevisionId?: string | null;
  sourceQuotationRevisionNo?: number | null;
  currencyCode: string;
  totalAmount: string;
  promisedDate: string;
  promisedDateConfirmed?: boolean | null;
  agreedShipDate?: string | null;
  createdAt?: string;
  linkedQuotationNo: string;
  documentLegalStatus?: DocumentLegalStatusInfo;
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

export interface UpdateSalesOrderPromisedDateRequest {
  promisedDate: string;
}
