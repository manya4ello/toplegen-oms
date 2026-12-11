import type { DirectTradeSourceMail, DirectTradeSourceMailView } from './direct-trade-source-mail';
export type DirectTradeRecordMode = 'historical_completed' | 'direct_active';
export const DIRECT_TRADE_TRACKING_STAGES = ['quoted', 'client_confirmed', 'supplier_ordered', 'shipped', 'delivered', 'closed'] as const;
export type DirectTradeTrackingStage = typeof DIRECT_TRADE_TRACKING_STAGES[number];

export type DirectTradeRecordStatus =
  | 'recorded'
  | 'needs_follow_up'
  | 'cancelled'
  | 'voided';

export interface VoidDirectTradeRecordRequest {
  reason: string;
}

export interface RestoreDirectTradeRecordRequest {
  reason: string;
}

export interface DirectTradeRecordLineInput {
  productId?: string;
  description: string;
  quantity: number;
  uom: string;
  supplierSku?: string;
  customerSku?: string;
  purchaseUnitPrice?: number;
  saleUnitPrice?: number;
}

export interface CreateDirectTradeRecordRequest {
  contractId?: string;
  shipmentIds?: string[];
  mode: DirectTradeRecordMode;
  supplierCompanyId?: string;
  supplierCompanyName?: string;
  customerCompanyId?: string;
  customerCompanyName?: string;
  purchaseReference?: string;
  purchaseDate?: string;
  purchaseCurrencyCode: string;
  purchaseGoodsAmount?: number;
  purchaseAdditionalCost?: number;
  purchaseTotalAmount?: number;
  saleReference?: string;
  saleDate?: string;
  saleCurrencyCode?: string;
  saleTotalAmount?: number;
  incoterm?: string;
  carrierName?: string;
  trackingRef?: string;
  lines: DirectTradeRecordLineInput[];
  notes?: string;
  sourceMail?: DirectTradeSourceMail;
  sourceThreadId?: string;
  sourceMessageId?: string;
  sourceActivityId?: string;
}

export type DirectTradeDraftInput = Omit<CreateDirectTradeRecordRequest, 'purchaseCurrencyCode'> & {
  purchaseCurrencyCode?: string;
};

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
  mode: DirectTradeRecordMode;
  status: DirectTradeRecordStatus;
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
  trackingStage?: DirectTradeTrackingStage | null;
  lines: DirectTradeRecordLineInput[];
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

export interface DirectTradeRecordPage {
  items: DirectTradeRecordItem[];
  total: number;
  limit: number;
  offset: number;
  /** Follow nextOffset until hasMore is false; maximum page size is 200. */
  hasMore: boolean;
  nextOffset: number | null;
  /** Number of voided records matching the same search and mode filters. */
  voidedTotal: number;
}
