import { renderToStaticMarkup } from 'react-dom/server';
import { dict } from '@/lib/i18n';
import { getServerLocale } from '@/lib/server-locale';
import QuotationDetailPage from './page';
import { loadQuotationPageData } from './quotation-page-loader';

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {},
  apiFetch: jest.fn().mockResolvedValue({ rules: [] }),
}));
jest.mock('@/lib/session', () => ({ getSessionToken: async () => 'test-session' }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
  notFound: jest.fn(),
  redirect: jest.fn(),
}));
jest.mock('./quotation-page-loader', () => ({ loadQuotationPageData: jest.fn() }));
jest.mock('./quotation-lines-grid', () => ({ QuotationLinesGrid: () => null }));
jest.mock('./quotation-delivery-panel', () => ({ QuotationDeliveryPanel: () => null }));
jest.mock('./generated-documents-panel', () => ({ GeneratedDocumentsPanel: () => null }));
jest.mock('./quotation-actions', () => ({ QuotationActions: () => null }));
jest.mock('./quotation-vat-rule-form', () => ({ QuotationVatRuleForm: () => null }));
jest.mock('./convert-to-order-button', () => ({ ConvertToOrderButton: () => null }));
jest.mock('./document-status-form', () => ({ DocumentStatusForm: () => null, QuotationLegalStatusForm: () => null }));
jest.mock('@/components/transaction-participants', () => ({ ParticipantsEditor: () => null, ParticipantsSummary: () => null }));
jest.mock('@/components/tasks-section', () => ({ TasksSection: () => null }));
jest.mock('@/components/entity-attachments', () => ({ EntityAttachments: () => null }));
jest.mock('@/components/compose-email-button', () => ({ ComposeEmailButton: () => null }));

const copy = dict.en.pages.quotationDetail;

function arrange(vat: Record<string, unknown>, money: { vatAmount: string; grandTotal: string }) {
  const revision = {
    revisionId: 'r1', revisionNo: 1, status: 'draft', currencyCode: 'USD', subtotal: 'USD 995.00', totalAmount: 'USD 995.00',
    validUntil: '2099-12-31', paymentTerms: 'Net 30', incoterm: 'EXW', lines: [], layoutRows: [], vat,
    exchangeRateAtQuote: null,
  };
  jest.mocked(loadQuotationPageData).mockResolvedValue({
    kind: 'ok',
    workspace: {
      quotation: { id: 'q1', quotationNo: 'QT-1', status: 'draft', approvalState: 'not_required', requesterCompanyName: 'Customer',
        responsibleUser: 'Owner', vatRuleId: null, documentLegalStatus: null },
      currentRevision: revision, currentRevisionSnapshotHash: 'a'.repeat(64), revisions: [revision], timeline: [],
      linkedRfq: null, linkedSalesOrder: null,
    },
    documents: { items: [] }, alerts: { items: [] }, generatedDocuments: { items: [] },
    pricingPreview: { subtotal: 'USD 995.00', totalAmount: 'USD 995.00', vat, ...money, watchLinesCount: 0, thinLinesCount: 0,
      approvalRequired: false, approvalReason: null, recommendedAction: null, lines: [] },
    deliveryContext: { recipients: [], senderIdentities: [], deliveries: [], quotation: { deliveryState: 'not_sent' } },
    currentUser: { id: 'u1', permissions: ['quotation.read'] },
  } as never);
}

async function render() {
  return renderToStaticMarkup(await QuotationDetailPage({
    params: Promise.resolve({ quotationId: 'q1' }), searchParams: Promise.resolve({}),
  }));
}

describe('quotation totals tax position', () => {
  beforeEach(() => {
    jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en', t: dict.en });
  });

  it('never prints an unknown tax position as VAT 0%', async () => {
    arrange({ basis: 'undetermined', ruleId: null, label: '', ratePct: 0, resolvedAt: '2026-10-01T00:00:00.000Z' },
      { vatAmount: 'USD 0.00', grandTotal: 'USD 995.00' });
    const html = await render();
    expect(html).toContain(copy.vatBasisUndetermined);
    expect(html).toContain(copy.notAvailable);
    expect(html).not.toMatch(/VAT 0%/);
    expect(html).not.toContain('USD 0.00');
  });

  it('states a zero-rated export as an explicit 0% with its reason', async () => {
    arrange({ basis: 'export', ruleId: null, label: '', ratePct: 0, resolvedAt: '2026-10-01T00:00:00.000Z' },
      { vatAmount: 'USD 0.00', grandTotal: 'USD 995.00' });
    const html = await render();
    expect(html).toContain('VAT 0%');
    expect(html).not.toContain(copy.vatBasisUndetermined);
  });

  it('prints the pinned rate and amount for a domestic sale', async () => {
    arrange({ basis: 'domestic', ruleId: null, label: 'Standard', ratePct: 18, resolvedAt: '2026-10-01T00:00:00.000Z' },
      { vatAmount: 'USD 179.10', grandTotal: 'USD 1174.10' });
    const html = await render();
    expect(html).toContain('VAT 18%');
    expect(html).toMatch(/179\.10/);
    expect(html).toMatch(/1,?174\.10/);
  });
});
