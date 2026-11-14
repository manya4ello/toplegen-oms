import { renderToStaticMarkup } from 'react-dom/server';
import type { QuotationRevision, RfqLine } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import { RfqQuotationComparisonView } from './rfq-quotation-comparison-view';

const rfqLines: RfqLine[] = [
  { id: 'rfq-1', requestedText: 'End mill A', productId: null, productName: null, quantity: 4, uom: 'pcs', targetPrice: null, requestedDueDate: null },
  { id: 'rfq-2', requestedText: 'End mill B', productId: null, productName: null, quantity: 2, uom: 'pcs', targetPrice: null, requestedDueDate: null },
];

const revision: QuotationRevision = {
  revisionId: 'quote-r1',
  revisionNo: 1,
  status: 'sent',
  createdAt: '2026-09-01T00:00:00.000Z',
  sentAt: '2026-09-02T10:00:00.000Z',
  currencyCode: 'EUR',
  exchangeRateAtQuote: null,
  validUntil: '2026-10-02',
  incoterm: 'CIP Herzliya',
  paymentTerms: '30 days',
  subtotal: 'EUR 20.00',
  totalAmount: 'EUR 20.00',
  lines: [{
    id: 'qt-1', rfqLineId: 'rfq-1', requestedText: 'End mill A', productName: null,
    quantity: 4, uom: 'pcs', unitPrice: 'EUR 5.00', lineTotal: 'EUR 20.00', marginBand: null,
  }],
  layoutRows: [],
};

function render(revisionValue: QuotationRevision | null, locale: 'ru' | 'en' | 'he' = 'ru') {
  return renderToStaticMarkup(
    <RfqQuotationComparisonView
      rfqLines={rfqLines}
      quotationId="quote-1"
      quotationNo="QT-1"
      revision={revisionValue}
      locale={locale}
      copy={dict[locale].pages.rfqDetail.comparison}
    />,
  );
}

it('shows only a confirmed sent revision as customer-quoted and marks omitted RFQ lines', () => {
  const markup = render(revision);
  expect(markup).toContain('Отправленная ревизия R1');
  expect(markup).toContain('End mill A');
  expect(markup).toContain('Включено');
  expect(markup).toContain('End mill B');
  expect(markup).toContain('Не включено');
  expect(markup).toContain('EUR 20.00');
});

it('does not present a draft as a sent customer quotation', () => {
  const markup = render(null);
  expect(markup).toContain(dict.ru.pages.rfqDetail.comparison.noSentRevision);
  expect(markup).not.toContain('End mill A');
  expect(markup).not.toContain('Включено');
  const inconsistentDraft = render({ ...revision, status: 'draft' });
  expect(inconsistentDraft).toContain(dict.ru.pages.rfqDetail.comparison.noSentRevision);
  expect(inconsistentDraft).not.toContain('End mill A');
});

it('does not guess historical line matches and provides an explanation', () => {
  const markup = render({ ...revision, lines: [{ ...revision.lines[0]!, rfqLineId: undefined }] });
  expect(markup).toContain(dict.ru.pages.rfqDetail.comparison.unknown);
  expect(markup).toContain(dict.ru.pages.rfqDetail.comparison.unknownHint);
  expect(markup).not.toContain('Не включено');
});

it.each(['en', 'he'] as const)('uses %s comparison copy', (locale) => {
  const markup = render(revision, locale);
  expect(markup).toContain(dict[locale].pages.rfqDetail.comparison.quoted);
  expect(markup).toContain(dict[locale].pages.rfqDetail.comparison.notQuoted);
});
