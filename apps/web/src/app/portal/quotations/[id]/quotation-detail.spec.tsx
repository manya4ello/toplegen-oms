import { renderToStaticMarkup } from 'react-dom/server';
import { QuotationDetail, type PortalQuotationDetailData } from './quotation-detail';
jest.mock('./quotation-detail.module.css', () => ({ linesScroller: 'linesScroller', linesContent: 'linesContent' }));

jest.mock('@/components/providers', () => ({
  useLocale: () => ({ locale: 'ru' }),
}));

const quotation: PortalQuotationDetailData = {
  id: 'quote-1',
  quotationNo: 'QT-001',
  status: 'accepted',
  currencyCode: 'USD',
  totalAmount: 'USD 100.00',
  validUntil: '2026-12-31',
  responsibleUser: 'Operator',
  customerMessage: null,
  createdAt: '2026-08-01T00:00:00.000Z',
  incoterm: 'FCA Haifa',
  paymentTerms: '30 days',
  lines: [{
    requestedText: 'Widget A',
    quantity: 1,
    uom: 'pcs',
    unitPrice: 'USD 100.00',
    lineTotal: 'USD 100.00',
  }],
  notOfferedLines: [{ requestedText: 'Widget B', reason: 'Недоступно' }],
  canAct: false,
};

describe('portal quotation not-offered lines', () => {
  it('shows the customer the reason without putting the item in the priced rows', () => {
    const html = renderToStaticMarkup(<QuotationDetail quotation={quotation} />);

    expect(html).toContain('Позиции, которые не предлагаем');
    expect(html).toContain('Widget B');
    expect(html).toContain('Причина');
    expect(html).toContain('Недоступно');
    expect(html.match(/USD 100\.00/g)?.length).toBeGreaterThan(0);
    expect(html).not.toContain('USD 0.00');
  });
});
