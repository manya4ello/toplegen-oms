export type MeetingPeriod = 'week' | 'month' | 'quarter' | 'year';
export type MeetingTerritory = 'israel' | 'abroad' | 'unknown_country' | 'customer_unspecified';
export type MeetingComparison = 'current' | 'previous' | 'unallocated';
export type MeetingSection = 'shipments' | 'purchases' | 'funnel' | 'tradeReceipts' | 'invoices' | 'receipts';
export type MeetingIssue = 'missing_date' | 'missing_amount' | 'missing_currency' | 'missing_rate' | 'review';
export type MeetingWindow = { from: string; to: string };
export type MeetingPartyView = { id: string | null; name: string | null; countryCode: string | null; territory: MeetingTerritory; review: boolean; uat: boolean };

export interface MeetingFact {
  rowId: string;
  documentId: string;
  number: string;
  href: string;
  stage?: 'rfq' | 'quote' | 'order';
  source: 'shipment' | 'direct_trade' | 'purchase_order' | 'direct_trade_payment' | 'fiscal_document' | 'rfq' | 'quotation' | 'sales_order';
  date: string | null;
  dateBasis?: string | null;
  party: MeetingPartyView;
  quantity?: string | null;
  uom?: string | null;
  currency: string | null;
  amount: string | null;
  ilsAmount: string | null;
  rate?: string | null;
  rateDate?: string | null;
  rateSource?: string | null;
  amountBasis?: string;
  valuationDate?: string | null;
  valuationHref?: string | null;
  rateBasis?: 'identity' | 'same_day' | 'prior_day' | null;
  review: boolean;
  uat: boolean;
  issues: MeetingIssue[];
  reasons: string[];
}

export interface MeetingTotals {
  documentCount: number;
  rowCount: number;
  currencies: { currency: string; amount: string }[];
  ilsAmount: string | null;
  coverage: { missingDate: number; missingAmount: number; missingCurrency: number; missingRate: number; review: number };
}

export type MeetingGroup = MeetingTotals & { key: string; name: string | null; companyId: string | null; countryCode: string | null; territory: MeetingTerritory };
export type MeetingSectionSummary = { status: 'permission_required' } | (MeetingTotals & { status: 'available'; territories: (MeetingTotals & { territory: MeetingTerritory })[]; groups: MeetingGroup[] });
