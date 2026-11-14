import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError, apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { dict } from '@/lib/i18n';
import RfqDetailPage from './page';

jest.mock('@/lib/api', () => {
  class MockApiError extends Error {
    constructor(message: string, public status: number) { super(message); }
  }
  return { ApiError: MockApiError, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'test-session' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
  notFound: jest.fn(),
  redirect: jest.fn(),
}));
jest.mock('@/components/tasks-section', () => ({ TasksSection: () => null }));
jest.mock('@/components/entity-attachments', () => ({ EntityAttachments: () => null }));
jest.mock('@/components/compose-email-button', () => ({ ComposeEmailButton: () => null }));
jest.mock('@/components/transaction-participants', () => ({ ParticipantsEditor: () => null }));
jest.mock('./supplier-sourcing-panel', () => ({ SupplierSourcingPanel: () => null }));
jest.mock('./rfq-status-actions', () => ({ RfqStatusActions: () => null }));
jest.mock('./rfq-edit-form', () => ({ RfqEditForm: () => null }));
jest.mock('./rfq-append-lines', () => ({ RfqAppendLines: () => null }));
jest.mock('./create-quotation-button', () => ({ CreateQuotationButton: () => null }));

const comparison = dict.en.pages.rfqDetail.comparison;
const quote = { id: 'quote-linked', quotationNo: 'QT-1', status: 'sent' };
const workspace = (over: Record<string, unknown> = {}, rfq: Record<string, unknown> = {}) => ({
  rfq: { id: 'rfq-1', rfqNo: 'RFQ-1', status: 'quoted', requesterCompanyName: 'Customer', requesterContactName: null,
    responsibleUser: 'Owner', receivedAt: '2026-10-01T00:00:00.000Z', targetResponseAt: null, incotermCode: null, incotermPlace: null,
    notes: null, sourceChannel: 'phone', sourceLabel: 'Phone', ...rfq },
  lines: [{ id: 'line-1', requestedText: 'Cutter', productName: null, quantity: 1, uom: 'pcs', targetPrice: null, requestedDueDate: null }],
  linkedQuotations: [quote], timeline: [], sourceThread: null, ...over,
});

function arrange({ permissions = ['quotation.read'], rfq = workspace(), quotation }: {
  permissions?: string[]; rfq?: unknown; quotation?: () => unknown;
}) {
  jest.mocked(apiFetch).mockImplementation((async (path: string) => {
    if (path === '/auth/me') return { user: { id: 'user-1', permissions } };
    if (path === '/rfqs/rfq-1/workspace') return rfq;
    if (path.startsWith('/documents/') || path.startsWith('/alerts/')) return { items: [] };
    if (path.startsWith('/quotations/')) return quotation?.();
    throw new Error(`Unexpected read: ${path}`);
  }) as typeof apiFetch);
}

async function page(searchParams: { tab?: string; quote?: string }) {
  return renderToStaticMarkup(await RfqDetailPage({
    params: Promise.resolve({ rfqId: 'rfq-1' }), searchParams: Promise.resolve(searchParams),
  }));
}
const quotationReads = () => jest.mocked(apiFetch).mock.calls.map(([path]) => String(path)).filter((path) => path.startsWith('/quotations/'));

describe('RFQ page customer-quotation comparison', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
  });

  it('tells a user without quotation access so, instead of implying nothing was sent', async () => {
    arrange({ permissions: [] });
    const html = await page({ tab: 'comparison', quote: quote.id });
    expect(html).toContain(comparison.noReadAccess);
    expect(html).not.toContain(comparison.noSentRevision);
    expect(quotationReads()).toEqual([]);
  });

  it('shows the upstream denial as no access', async () => {
    arrange({ quotation: () => { throw new ApiError('Forbidden', 403); } });
    const html = await page({ tab: 'comparison', quote: quote.id });
    expect(html).toContain(comparison.noReadAccess);
    expect(html).not.toContain(comparison.noSentRevision);
  });

  it('shows an upstream failure as unavailable, never as an empty comparison', async () => {
    arrange({ quotation: () => { throw new ApiError('Bad gateway', 502); } });
    const html = await page({ tab: 'comparison', quote: quote.id });
    expect(html).toContain(comparison.loadFailed);
    expect(html).not.toContain(comparison.noSentRevision);
  });

  it('refuses a quotation that is linked to a different RFQ', async () => {
    arrange({ quotation: () => ({ quotation: { id: quote.id, linkedRfqId: 'rfq-other' }, lastSentRevision: null }) });
    const html = await page({ tab: 'comparison', quote: quote.id });
    expect(html).toContain(comparison.loadFailed);
    expect(html).not.toContain(comparison.noSentRevision);
  });

  it('never reads a quotation id from the address bar that is not linked to this RFQ', async () => {
    arrange({ quotation: () => ({ quotation: { id: quote.id, linkedRfqId: 'rfq-1' }, lastSentRevision: null }) });
    await page({ tab: 'comparison', quote: 'quote-foreign' });
    expect(quotationReads()).toEqual(['/quotations/quote-linked/workspace']);
  });

  const revision = (revisionNo: number, status: string, amount: string) => ({
    revisionId: `r${revisionNo}`, revisionNo, status, sentAt: status === 'sent' ? '2026-10-02T10:00:00.000Z' : null,
    lines: [{ id: `quoted-${amount}`, rfqLineId: 'line-1', requestedText: 'Cutter', productName: null, quantity: 1, uom: 'pcs', unitPrice: amount, lineTotal: amount, marginBand: null }],
  });
  const loaded = (id: string, currentRevision: unknown, lastSentRevision: unknown) => ({ quotation: { id, linkedRfqId: 'rfq-1' }, currentRevision, lastSentRevision });

  it('compares against the revision that was sent, not a newer draft', async () => {
    arrange({ quotation: () => loaded(quote.id, revision(2, 'draft', 'USD 999.00'), revision(1, 'sent', 'USD 111.00')) });
    const html = await page({ tab: 'comparison', quote: quote.id });
    expect(html).toContain(comparison.sentRevision.replace('{number}', '1'));
    expect(html).toContain('USD 111.00');
    expect(html).not.toContain('USD 999.00');
  });

  it('switches the comparison to the sent revision of the quotation chosen in the address', async () => {
    const second = { id: 'quote-second', quotationNo: 'QT-2', status: 'sent' };
    arrange({
      rfq: workspace({ linkedQuotations: [quote, second] }),
      quotation: () => loaded(second.id, revision(1, 'sent', 'USD 222.00'), revision(1, 'sent', 'USD 222.00')),
    });
    const html = await page({ tab: 'comparison', quote: second.id });
    expect(quotationReads()).toEqual(['/quotations/quote-second/workspace']);
    expect(html).toContain('USD 222.00');
    expect(html).toContain('href="/app/quotations/quote-second"');
  });
});

describe('RFQ page source and deadline', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
  });

  it('links an emailed RFQ back to its source thread', async () => {
    arrange({ rfq: workspace({ sourceThread: { id: 'thread-1', subject: 'Request' } }) });
    const html = await page({});
    expect(html).toContain('href="/app/inbox?thread=thread-1"');
    expect(html).toContain(dict.en.pages.rfqDetail.openSourceThread);
  });

  it('prints no deadline when the RFQ has none', async () => {
    arrange({ rfq: workspace() });
    expect(await page({})).not.toContain('<time');
  });

  it('prints the deadline as a machine-readable time when there is one', async () => {
    arrange({ rfq: workspace({}, { targetResponseAt: '2026-10-20T12:00:00.000Z' }) });
    expect(await page({})).toContain('dateTime="2026-10-20T12:00:00.000Z"');
  });
});
