export type BalanceAdjustmentDirection =
  | 'reduces_receivable'
  | 'reduces_payable';

export type BalanceAdjustmentStatus = 'recorded' | 'voided';

export interface CreateBalanceAdjustmentRequest {
  companyId: string;
  direction: BalanceAdjustmentDirection;
  currencyCode: string;
  amount: number;
  documentDate: string;
  documentRef?: string;
  reason: string;
}

export interface VoidBalanceAdjustmentRequest {
  reason: string;
}

export interface BalanceAdjustmentItem {
  id: string;
  companyId: string;
  companyName: string;
  direction: BalanceAdjustmentDirection;
  currencyCode: string;
  amount: string;
  documentDate: string;
  documentRef: string | null;
  reason: string;
  status: BalanceAdjustmentStatus;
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
  /**
   * Per-currency totals of live adjustments. Reported beside the AR/AP roll-up,
   * never folded into it: the roll-up stays a snapshot of issued documents and
   * open orders (FEAT-135 step 1).
   */
  totals: BalanceAdjustmentTotal[];
}
