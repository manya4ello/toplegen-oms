export const meetingPeriods = ['week', 'month', 'quarter', 'year'] as const;
export const meetingDisplays = ['both', 'original', 'ils'] as const;
export const meetingSections = ['shipments', 'purchases', 'funnel', 'tradeReceipts', 'invoices', 'receipts'] as const;
const funnelStages = ['rfq', 'quote', 'order'] as const;
export const meetingComparisons = ['current', 'previous', 'unallocated'] as const;
export const meetingIssues = ['missing_date', 'missing_amount', 'missing_currency', 'missing_rate', 'review'] as const;
export const meetingPath = '/app/reports/analytics/meeting';
export const meetingPageSize = 25;

type Period = typeof meetingPeriods[number];
export type Display = typeof meetingDisplays[number];
export type Section = typeof meetingSections[number];
export type Comparison = typeof meetingComparisons[number];
export type Issue = typeof meetingIssues[number];
export type Stage = typeof funnelStages[number];
export type Territory = 'israel' | 'abroad' | 'unknown_country' | 'customer_unspecified';

type Window = { from: string; to: string };
type Restricted = { status: 'permission_required' };
type CurrencyAmount = { currency: string; amount: string };
type Coverage = { missingDate: number; missingAmount: number; missingCurrency: number; missingRate: number; review: number };
export type MeetingTotals = { documentCount: number; rowCount: number; currencies: CurrencyAmount[]; ilsAmount: string | null; coverage: Coverage };
export type MeetingGroup = MeetingTotals & { key: string; name: string | null; companyId: string | null; countryCode: string | null; territory: Territory };
export type MeetingSection = FundingState | Restricted | (MeetingTotals & { status: 'available' | 'partial'; coveredThrough?: string; territories: (MeetingTotals & { territory: Territory })[]; groups: MeetingGroup[] });
export type FunnelStage = MeetingTotals & { stage: Stage; groups: (MeetingTotals & { territory: Territory })[] };
export type MeetingFunnel = Restricted | { status: 'available'; stages: FunnelStage[] };
type FundingState = { status: 'source_disconnected' | 'source_unverified' };
type Accounting = Restricted | { status: 'partial'; coveredThrough: string } | { status: 'available' | 'source_disconnected' | 'source_unverified' };
type ReceiptReconciliation = Restricted | FundingState | { status: 'available' | 'partial'; coveredThrough?: string;
  linked: MeetingTotals; additional: MeetingTotals; combined: MeetingTotals | null; overlapStatus: 'reconciled' | 'unresolved' };
type CountryList = { status: 'available' | 'permission_required'; total?: number; rows?: { id: string; name: string; href: string; review: boolean; uat: boolean }[] };

export type MeetingReport = {
  period: Period;
  anchor: string;
  timeZone: string;
  includeUat: boolean;
  current: Window & { shipments: MeetingSection; purchases: MeetingSection; receiptReconciliation: ReceiptReconciliation; tradeReceipts: MeetingSection; invoices: MeetingSection; receipts: MeetingSection; funnel: MeetingFunnel };
  previous: Window & { shipments: MeetingSection; purchases: MeetingSection; receiptReconciliation: ReceiptReconciliation; tradeReceipts: MeetingSection; invoices: MeetingSection; receipts: MeetingSection; funnel: MeetingFunnel };
  unallocated: Record<Section, MeetingSection>;
  invoices: Accounting;
  receipts: Accounting;
  companiesWithoutCountry: CountryList;
  coverageSources: { legacyDirectTradeShipments: 'unverified_dispatch_date' | 'permission_required' };
};

export type MeetingRow = {
  rowId: string;
  documentId: string;
  number: string;
  href: string;
  source: 'shipment' | 'direct_trade' | 'purchase_order' | 'direct_trade_payment' | 'fiscal_document' | 'rfq' | 'quotation' | 'sales_order';
  date: string | null;
  dateBasis?: string | null;
  party: { id: string | null; name: string | null; countryCode: string | null; territory: Territory; review: boolean; uat: boolean };
  currency: string | null;
  amount: string | null;
  ilsAmount: string | null;
  rateDate?: string | null;
  valuationHref?: string | null;
  rateBasis?: 'identity' | 'same_day' | 'prior_day' | null;
  review: boolean;
  uat: boolean;
  issues: Issue[];
  reasons: string[];
};

export type MeetingRows = { coveredThrough?: string; status: 'partial' | 'source_disconnected' | 'source_unverified' | 'available' | 'permission_required'; total: number; offset: number; limit: number; rows: MeetingRow[] };
type Search = Record<string, string | string[] | undefined>;
export type Drilldown = { section: Section; comparison: Comparison; issue?: Issue; stage?: Stage; offset: number };
export type MeetingFilters = { period: Period; anchor?: string; includeUat: boolean; display: Display; drilldown?: Drilldown; invalidDate: boolean };

function option<T extends string>(options: readonly T[], value: Search[string]): T | undefined {
  return options.find(item => item === value);
}

export function calendarDate(value: Search[string]): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function meetingFilters(query: Search): MeetingFilters {
  const section = option(meetingSections, query.section);
  const comparison = option(meetingComparisons, query.comparison);
  const offset = typeof query.offset === 'string' && /^\d+$/.test(query.offset) ? Number(query.offset) : 0;
  const anchor = calendarDate(query.anchor) ? query.anchor : undefined;
  return {
    period: option(meetingPeriods, query.period) ?? 'week',
    anchor,
    includeUat: query.includeUat === 'true',
    display: option(meetingDisplays, query.currency) ?? 'both',
    invalidDate: !!query.anchor && !anchor,
    ...(section && comparison && { drilldown: {
      section, comparison,
      issue: option(meetingIssues, query.issue),
      ...(section === 'funnel' && { stage: option(funnelStages, query.stage) }),
      offset: Number.isSafeInteger(offset) ? offset : 0,
    } }),
  };
}

export function reportParams(filters: Pick<MeetingFilters, 'period' | 'anchor' | 'includeUat'>) {
  const query = new URLSearchParams({ period: filters.period, includeUat: String(filters.includeUat) });
  if (filters.anchor) query.set('anchor', filters.anchor);
  return query;
}

export function drillParams(query: URLSearchParams, drill: Drilldown) {
  const params = new URLSearchParams(query);
  params.set('section', drill.section);
  params.set('comparison', drill.comparison);
  if (drill.issue) params.set('issue', drill.issue);
  if (drill.stage) params.set('stage', drill.stage);
  if (drill.offset) params.set('offset', String(drill.offset));
  return params;
}

export function sourceHref(href: string): string | undefined {
  if (!href.startsWith('/app/') || href.includes('\\')) return undefined;
  return new URL(href, 'http://app.invalid').pathname.startsWith('/app/') ? href : undefined;
}

export function moneyText(amount: string, currency: string, locale: string) {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amount);
  if (!match) return `${currency} ${amount}`;
  const [, sign, whole, fraction = ''] = match;
  const format = new Intl.NumberFormat(locale);
  const separator = format.formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.';
  return `${currency} ${sign}${format.format(BigInt(whole!))}${separator}${fraction.padEnd(2, '0')}`;
}
