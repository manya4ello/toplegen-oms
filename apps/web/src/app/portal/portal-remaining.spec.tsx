import { renderToStaticMarkup } from 'react-dom/server';
import { TrialsList } from './trials/trials-list';
import { RfqDetail } from './rfqs/[id]/rfq-detail';
import { DocumentsList } from './documents/documents-list';
import { BalanceView, type PortalBalanceData } from './balance/balance-view';
import { ShipmentDetail, type PortalShipmentDetailData } from './shipments/[id]/shipment-detail';
import { OrderDetail, type PortalOrderDetailData } from './orders/[id]/order-detail';
import { DashboardOverview, type DashboardOverviewData } from './dashboard-overview';
import { RfqsList } from './rfqs/rfqs-list';
import { PortalSidebar } from './portal-sidebar';
import { QuotationDetail, type PortalQuotationDetailData } from './quotations/[id]/quotation-detail';
let mockLocale: 'ru' | 'en' | 'he' = 'ru';
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale, t: (key: string) => key }) }));
jest.mock('next/navigation', () => ({
  usePathname: () => '/portal',
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('./dashboard-overview.module.css', () => ({}));
jest.mock('./portal-sidebar.module.css', () => ({}));
jest.mock('./shipments/[id]/shipment-detail.module.css', () => ({}));
jest.mock('./orders/[id]/order-detail.module.css', () => ({}));
jest.mock('./quotations/[id]/quotation-detail.module.css', () => ({}));

describe('FEAT-106 portal read states', () => {
  beforeEach(() => { mockLocale = 'ru'; });
  it('shows localized empty Trials rather than Coming Soon', () => {
    const html = renderToStaticMarkup(<TrialsList items={[]} />);
    expect(html).toContain('Испытаний пока нет.');
    expect(html).not.toContain('Coming');
  });
  it('renders requested lines and accessible canonical quotation links', () => {
    const html = renderToStaticMarkup(<RfqDetail rfq={{ id: 'rfq', rfqNo: 'RFQ-1', status: 'new', receivedAt: '2026-10-15', targetResponseAt: null, lines: [{ id: 'line', lineNo: 1, requestedText: 'Synthetic tool', quantity: '2', uomCode: 'pcs', requestedDueDate: null }], quotations: [{ id: 'quote', quotationNo: 'QT-1', status: 'sent' }] }} />);
    expect(html).toContain('Synthetic tool');
    expect(html).toContain('/portal/quotations/quote');
    expect(html).toContain('Запрошенные позиции');
  });
  it.each([
    ['ru', 'Новый', 'Отправлено'],
    ['en', 'New', 'Sent'],
    ['he', 'חדש', 'נשלח'],
  ] as const)('localizes RFQ and quotation statuses in %s', (locale, rfqLabel, quoteLabel) => {
    mockLocale = locale;
    const html = renderToStaticMarkup(<RfqDetail rfq={{ id: 'rfq', rfqNo: 'RFQ-1', status: 'new', receivedAt: '2026-10-15', targetResponseAt: null, lines: [], quotations: [{ id: 'quote', quotationNo: 'QT-1', status: 'sent' }] }} />);
    expect(html).toContain(rfqLabel);
    expect(html).toContain(quoteLabel);
    expect(html).not.toContain('>new<');
    expect(html).not.toContain(' sent');
  });
  it('does not present fiscal metadata as downloadable PDF', () => {
    const html = renderToStaticMarkup(<DocumentsList items={[{ id: 'fiscal', documentType: 'tax_invoice', documentNo: 'INV-1', title: 'Invoice', status: 'issued', source: 'fiscal_document', sourceUpdatedAt: '2026-10-15T00:00:00Z', hasArtifact: false, downloadState: 'provider_artifact_unavailable' }]} />);
    expect(html).toContain('Скачивание недоступно');
    expect(html).not.toContain('Скачать PDF');
  });
});

describe('portal screens show what the source says, in the customer language', () => {
  const unavailableSummary = { aggregateState: 'unavailable', totalDebt: null, overdueDebt: null, entryCount: 0, currencyCode: null, currencyGroups: [], sourceUpdatedAt: null } as const;
  const balance = (over: Partial<PortalBalanceData>): PortalBalanceData => ({ state: 'unavailable', reason: 'no_receivable_entries', source: 'finance_ledger', generatedAt: '2026-10-15T00:00:00Z', creditLimit: null, summary: { ...unavailableSummary, currencyGroups: [] }, entries: [], payments: [], ...over });
  const shipment = (over: Partial<PortalShipmentDetailData>): PortalShipmentDetailData => ({ id: 'shipment', shipmentNo: 'SHP-1', status: 'in_transit', etaDate: null, trackingRef: null, carrier: null, mode: null, fromLocation: null, toLocation: null, linkedOrderNo: 'SO-1', linkedOrderId: 'order', receiverName: null, canConfirmDelivery: false, dataState: 'unavailable', source: 'shipment_ledger', sourceUpdatedAt: '2026-10-15T00:00:00Z', contents: [], events: [], ...over });
  const order = (paymentSummary: Partial<PortalOrderDetailData['paymentSummary']>): PortalOrderDetailData => ({ id: 'order', orderNo: 'SO-1', status: 'confirmed', totalAmount: 'USD 100.00', currencyCode: 'USD', promisedDate: '', balanceSummary: '', nextAction: '', paymentTerms: '', incoterm: '', linkedQuotationNo: '', lines: [], pipeline: [{ key: 'paid', label: 'Paid', state: 'pending', hint: null }], shipments: [], documents: [], accountManager: { name: null, email: null, phone: null }, paymentSummary: { state: 'unavailable', source: null, total: null, paid: null, outstanding: null, overdueDays: 0, dueDate: null, currencyCode: 'USD', sourceUpdatedAt: null, ...paymentSummary } });
  const overview = (over: Partial<DashboardOverviewData> = {}): DashboardOverviewData => ({ summary: { openRfqs: 3, pendingQuotations: 0, inTransit: 0, outstandingBalance: null, currencyCode: null }, actionNeeded: [], recentActivity: [], balance: { state: 'unavailable', totalDebt: null, overdueDebt: null, currencyCode: null, entryCount: 0, agingBuckets: [], sourceUpdatedAt: null }, inTransitShipments: [], ...over });
  const dashboard = (data: DashboardOverviewData, canPlaceOrders = true) => renderToStaticMarkup(<DashboardOverview data={data} userFirstName="Synthetic" companyName="Synthetic company" canPlaceOrders={canPlaceOrders} />);
  const rfqs = [
    { id: 'r-open', rfqNo: 'RFQ-OPEN', status: 'new', receivedAt: '2026-10-15T00:00:00Z', linesCount: 1, hasQuotation: false, channel: 'email' },
    { id: 'r-sourcing', rfqNo: 'RFQ-SOURCING', status: 'sourcing', receivedAt: '2026-10-14T00:00:00Z', linesCount: 2, hasQuotation: false, channel: null },
    { id: 'r-quoted', rfqNo: 'RFQ-QUOTED', status: 'new', receivedAt: '2026-10-13T00:00:00Z', linesCount: 1, hasQuotation: true },
    { id: 'r-closed', rfqNo: 'RFQ-CLOSED', status: 'lost', receivedAt: '2026-10-12T00:00:00Z', linesCount: 1, hasQuotation: false },
  ];
  beforeEach(() => { mockLocale = 'en'; });

  it.each([
    ['en', 'No authoritative receivable balance is available yet.'],
    ['ru', 'Подтверждённый баланс дебиторской задолженности пока недоступен.'],
    ['he', 'עדיין אין יתרת לקוח מאומתת.'],
  ] as const)('shows a missing balance as unavailable, never as zero, in %s', (locale, message) => {
    mockLocale = locale;
    const html = renderToStaticMarkup(<BalanceView data={balance({})} />);
    expect(html).toContain(message);
    expect(html).not.toMatch(/\b0[.,]00\b/);
  });

  it('keeps a configured zero credit limit apart from a missing one', () => {
    const limit = (creditLimit: PortalBalanceData['creditLimit']) => renderToStaticMarkup(<BalanceView data={balance({ creditLimit })} />);
    expect(limit({ amount: '0.00', currencyCode: 'EUR' })).toMatch(/EUR (<!-- -->)?0\.00/);
    expect(limit(null)).toContain('Not available');
    expect(limit(null)).not.toContain('0.00');
  });

  it('shows each currency apart with settlements recorded in the ledger and a link to the order', () => {
    const group = (currencyCode: string, totalDebt: string) => ({ currencyCode, totalDebt, overdueDebt: '0.00', entryCount: 1, agingBuckets: [] });
    const html = renderToStaticMarkup(<BalanceView data={balance({
      state: 'available', reason: null,
      summary: { ...unavailableSummary, entryCount: 1, currencyGroups: [group('USD', '75.00'), group('EUR', '50.00')] },
      entries: [{ id: 'entry', referenceType: 'sales_order', referenceNo: 'SO-1', orderId: 'order', dueAt: '2026-10-01', ageDays: 0, originalAmount: '100.00', settledAmount: '25.00', openAmount: '75.00', currencyCode: 'USD', status: 'open', sourceUpdatedAt: '2026-10-15T00:00:00Z' }],
      payments: [{ id: 'pay', at: '2026-10-15T00:00:00Z', method: 'bank_reconciliation', reference: 'PAY-1', amount: '25.00', appliedTo: 'SO-1', currencyCode: 'USD', evidenceDocumentNo: null }],
    })} />);
    expect(html).toMatch(/USD (<!-- -->)?75[.,]00/);
    expect(html).toMatch(/EUR (<!-- -->)?50[.,]00/);
    expect(html).not.toMatch(/125[.,]00/);
    expect(html).toContain('bank_reconciliation');
    expect(html).toContain('href="/portal/orders/order"');
  });

  it.each([
    ['Saved Receiver', 'Saved Receiver'],
    [null, 'Not specified'],
  ])('shows the saved shipment recipient %s without guessing', (receiverName, shown) => {
    const html = renderToStaticMarkup(<ShipmentDetail shipment={shipment({ receiverName })} />);
    expect(html.slice(html.indexOf('shipment-recipient'))).toContain(shown);
    expect(html).toContain('href="/portal/orders/order"');
  });

  it('lists saved shipment contents and events, says so when there are none, and offers no delivery confirmation', () => {
    const empty = renderToStaticMarkup(<ShipmentDetail shipment={shipment({})} />);
    expect(empty).toContain('No contents listed');
    expect(empty).toContain('No events yet');
    const full = renderToStaticMarkup(<ShipmentDetail shipment={shipment({ dataState: 'available', contents: [{ productName: 'Synthetic drill', sku: 'DR-1', quantity: 2, uom: 'pcs' }], events: [{ label: 'Dispatched', hint: 'Loaded', state: 'done', tone: 'info' }] })} />);
    expect(full).toContain('Synthetic drill');
    expect(full).toMatch(/2(<!-- -->)? (<!-- -->)?pcs/);
    expect(full).toContain('Dispatched');
    expect(full).toContain('Loaded');
    for (const html of [empty, full]) expect(html).not.toContain('Confirm delivery');
  });

  it('shows order payment from the ledger and says so when the ledger has nothing', () => {
    const unknown = renderToStaticMarkup(<OrderDetail order={order({})} />);
    expect(unknown).toContain('Authoritative payment status is not available yet.');
    expect(unknown).not.toMatch(/USD (<!-- -->)?0\.00/);
    const known = renderToStaticMarkup(<OrderDetail order={order({ state: 'available', source: 'finance_ledger', total: '100.00', paid: '25.00', outstanding: '75.00' })} />);
    expect(known).not.toContain('Authoritative payment status is not available yet.');
    expect(known).toMatch(/USD (<!-- -->)?100\.00/);
    expect(known).toMatch(/USD (<!-- -->)?75\.00/);
  });

  it('lets a keyboard reach the order stages and the priced quotation lines', () => {
    expect(renderToStaticMarkup(<OrderDetail order={order({})} />)).toMatch(/role="region" aria-label="Order stages" tabindex="0"/i);
    const quotation = { id: 'q', quotationNo: 'QT-1', status: 'sent', currencyCode: 'USD', totalAmount: 'USD 62.50', validUntil: '', responsibleUser: '', customerMessage: null, createdAt: '2026-10-15T00:00:00Z', incoterm: '', paymentTerms: '', lines: [{ requestedText: 'Synthetic cutter', quantity: 2, uom: 'pcs', unitPrice: '12.50', lineTotal: '25.00' }], notOfferedLines: [], canAct: false } as PortalQuotationDetailData;
    const html = renderToStaticMarkup(<QuotationDetail quotation={quotation} />);
    expect(html).toMatch(/role="region" aria-label="Priced items" tabindex="0"/i);
    for (const exact of ['Synthetic cutter', '12.50', '25.00', '62.50']) expect(html).toContain(exact);
  });

  it.each([
    ['en', 'Unavailable'],
    ['ru', 'Недоступно'],
    ['he', 'לא זמין'],
  ] as const)('shows an unknown overview balance as unavailable in %s beside the real request count', (locale, label) => {
    mockLocale = locale;
    const html = dashboard(overview());
    expect(html).toContain(label);
    expect(html).toMatch(/>3</);
    expect(html).not.toMatch(/\b0[.,]00\b/);
  });

  it('names settlement and trial activity in the customer language with their own details', () => {
    mockLocale = 'ru';
    const html = dashboard(overview({ recentActivity: [
      { icon: 'invoice', tone: 'success', title: 'Settlement recorded', meta: 'USD 25.00', at: '2026-10-15T00:00:00Z', messageKey: 'settlement_recorded' },
      { icon: 'box', tone: 'info', title: 'Trial issued', meta: 'OWN-TRIAL', at: '2026-10-15T00:00:00Z', messageKey: 'trial_issued' },
    ] }));
    for (const shown of ['Расчёт учтён', 'Испытание выдано', 'USD 25.00', 'OWN-TRIAL']) expect(html).toContain(shown);
    expect(html).not.toContain('Settlement recorded');
  });

  it('offers a new request only to a company allowed to order', () => {
    expect(dashboard(overview(), true)).toContain('/portal/rfqs/new');
    expect(dashboard(overview(), false)).not.toContain('/portal/rfqs/new');
    const list = (canPlaceOrders: boolean) => renderToStaticMarkup(<RfqsList items={[]} activeFilter="all" canPlaceOrders={canPlaceOrders} />);
    expect(list(false)).toContain('No RFQs yet.');
    expect(list(false)).not.toContain('/portal/rfqs/new');
    expect(list(true)).toContain('/portal/rfqs/new');
  });

  it.each([
    ['open', 'RFQ-OPEN'],
    ['sourcing', 'RFQ-SOURCING'],
    ['quoted', 'RFQ-QUOTED'],
    ['closed', 'RFQ-CLOSED'],
  ])('shows only matching requests on the %s tab', (filter, expected) => {
    const html = renderToStaticMarkup(<RfqsList items={rfqs} activeFilter={filter} canPlaceOrders />);
    expect(html.match(/RFQ-[A-Z]+/g)).toEqual([expected]);
  });

  it('shows every request of the company with its lines and known or unknown channel', () => {
    const html = renderToStaticMarkup(<RfqsList items={rfqs} activeFilter="all" canPlaceOrders />);
    expect(html.match(/RFQ-[A-Z]+/g)).toEqual(rfqs.map((rfq) => rfq.rfqNo));
    expect(html).toContain('2 lines');
    expect(html).toMatch(/Channel(<!-- -->)?: (<!-- -->)?Email/);
    expect(html).toMatch(/Channel(<!-- -->)?: (<!-- -->)?Not specified/);
    expect(renderToStaticMarkup(<RfqsList items={rfqs.slice(0, 1)} activeFilter="closed" canPlaceOrders />)).toContain('Nothing matches the current filter.');
  });

  it('gives the account manager a mail link only when one is really assigned', () => {
    const sidebar = (accountManager: Parameters<typeof PortalSidebar>[0]['accountManager']) => renderToStaticMarkup(<PortalSidebar tenants={[{ tenantId: 't', companyName: 'Synthetic company', active: true }]} canPlaceOrders accountManager={accountManager} />);
    const assigned = sidebar({ state: 'available', name: 'Synthetic Manager', email: 'manager@example.test', phone: null });
    expect(assigned).toContain('Synthetic Manager');
    expect(assigned).toContain('href="mailto:manager@example.test"');
    const missing = sidebar({ state: 'unavailable', name: null, email: null, phone: null });
    expect(missing).toContain('Not assigned');
    expect(missing).not.toContain('mailto:');
  });
});
