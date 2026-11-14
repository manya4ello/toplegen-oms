export type BalanceEntryKind =
  | 'receivable'
  | 'payable'
  | 'advance_received'
  | 'advance_issued'
  | 'goods_obligation';

export type BalanceEntryStatus = 'current' | 'overdue' | 'scheduled' | 'settled' | 'cancelled';
export type BalanceFollowUpPriority = 'normal' | 'attention' | 'critical';
export type BalanceReconciliationState =
  | 'open'
  | 'follow_up'
  | 'evidence_pending'
  | 'resolved';
export type BalanceResolutionOutcome =
  | 'paid'
  | 'written_off'
  | 'credit_note_pending'
  | 'rescheduled_agreement';
export type BalanceResolutionReason =
  | 'customer_payment_received'
  | 'supplier_payment_sent'
  | 'commercial_writeoff'
  | 'credit_note_expected'
  | 'payment_plan_confirmed';

export interface BalanceReconciliationEvent {
  id: string;
  at: string;
  actor: string;
  action:
    | 'seeded'
    | 'obligation_created'
    | 'obligation_cancelled'
    | 'invoice_linked'
    | 'status_updated'
    | 'rescheduled'
    | 'follow_up_updated'
    | 'settled'
    | 'return_credit'
    | 'discrepancy_opened'
    | 'discrepancy_resolved';
  summary: string;
  signedAmount?: string;
  openAmountAfter?: string;
  sourceType?: string;
  sourceId?: string;
  sourceNo?: string | null;
  evidenceDocumentId?: string | null;
  evidenceDocumentNo?: string | null;
}

export interface BalanceDiscrepancySummary {
  id: string;
  discrepancyType: string;
  status: 'open' | 'resolved';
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
}

export interface BalanceResolutionDocumentSummary {
  id: string;
  documentNo: string;
  title: string;
  status: 'draft' | 'issued' | 'received';
  updatedAt: string;
}

export interface BalanceMatchingCandidate {
  id: string;
  documentNo: string;
  title: string;
  status: 'draft' | 'issued' | 'received';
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
  discrepancies?: BalanceDiscrepancySummary[];
}

export interface CompanyBalanceSnapshot {
  companyId: string;
  companyName: string;
  receivables: string;
  payables: string;
  advances: string;
  overdueCount: number;
}

export interface CurrencyBreakdownLine {
  currency: string;
  native: number;
  ils: number;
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
    // BUG-154: entries whose currency had no available rate, excluded from the
    // ILS totals above (so the totals are not silently corrupted at rate≈1.0).
    unconvertibleCount: number;
    arByCurrency: CurrencyBreakdownLine[];
    apByCurrency: CurrencyBreakdownLine[];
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

export interface UpdateBalanceEntryStatusRequest {
  status: Exclude<BalanceEntryStatus, 'cancelled'>;
  note?: string;
  expectedRevision?: number;
}

export interface RescheduleBalanceEntryRequest {
  dueDate: string;
  note?: string;
  expectedRevision?: number;
}

export interface SettleBalanceEntryRequest {
  remainingAmount: string;
  outcome: BalanceResolutionOutcome;
  reason: BalanceResolutionReason;
  resolutionDocumentId?: string;
  note?: string;
  expectedRevision?: number;
}

export interface ConfirmBalanceMatchRequest {
  candidateDocumentId: string;
  remainingAmount: string;
  outcome: BalanceResolutionOutcome;
  reason: BalanceResolutionReason;
  note?: string;
  expectedRevision?: number;
}

export interface UpdateBalanceFollowUpRequest {
  owner: string;
  priority: BalanceFollowUpPriority;
  nextFollowUpAt: string;
  note?: string;
  expectedRevision?: number;
}

export interface OpenBalanceDiscrepancyRequest {
  discrepancyType: 'amount' | 'currency' | 'payment_evidence' | 'document' | 'counterparty' | 'other';
  description: string;
  owner: string;
  expectedRevision?: number;
}

export interface ResolveBalanceDiscrepancyRequest {
  resolution: string;
  evidenceDocumentId: string;
  expectedRevision?: number;
  expectedDiscrepancyRevision?: number;
}

export interface RecordLiquiditySnapshotRequest {
  sourceSnapshotKey: string;
  accountKey: string;
  accountName: string;
  accountType: 'bank' | 'cash';
  currencyCode: string;
  status: 'available' | 'unavailable';
  balanceAmount?: string;
  source: string;
  capturedAt: string;
  sourceFreshAt?: string;
  unavailableReason?: string;
  evidence?: Record<string, unknown>;
}

export interface UpdateVatRecoveryRequest {
  sourceFiscalDocumentId: string;
  sourcePurchaseOrderId?: string;
  status: 'calculated' | 'claimable' | 'submitted' | 'confirmed' | 'expected' | 'received' | 'unavailable';
  sourceFreshAt?: string;
  unavailableReason?: string;
  expectedAt?: string;
  evidence?: Record<string, unknown>;
  expectedRevision?: number;
}
