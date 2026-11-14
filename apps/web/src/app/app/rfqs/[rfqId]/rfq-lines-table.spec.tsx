import { renderToStaticMarkup } from 'react-dom/server';
import type { RfqLine } from '@/lib/domain';
import { dict } from '@/lib/i18n';
import { RfqLinesTable } from './rfq-lines-table';

const lines: RfqLine[] = [
  {
    id: 'line-1',
    requestedText: 'Milling cutter 10',
    productId: 'product-1',
    productName: 'Cutter 10',
    quantity: 10,
    uom: 'pcs',
    targetPrice: 'USD 10.00',
    requestedDueDate: '2026-10-10T00:00:00.000Z',
  },
  {
    id: 'line-2',
    requestedText: 'Milling cutter 2',
    productId: 'product-2',
    productName: 'Cutter 2',
    quantity: 2,
    uom: 'pcs',
    targetPrice: null,
    requestedDueDate: null,
  },
];

function render(locale: 'ru' | 'en' | 'he', rows: RfqLine[] = lines) {
  const copy = dict[locale].pages.rfqDetail;
  return renderToStaticMarkup(
    <RfqLinesTable
      lines={rows}
      locale={locale}
      copy={{
        lineNo: copy.lineNo,
        request: copy.request,
        product: copy.product,
        quantity: copy.quantity,
        targetPrice: copy.targetPrice,
        requestedDelivery: copy.requestedDelivery,
        notInCatalog: copy.notInCatalog,
      }}
    />,
  );
}

describe('RFQ lines table', () => {
  it.each(['ru', 'en', 'he'] as const)('renders sortable headers with localized labels in %s', (locale) => {
    const markup = render(locale);
    const copy = dict[locale].pages.rfqDetail;

    for (const label of [copy.request, copy.product, copy.quantity, copy.targetPrice, copy.requestedDelivery]) {
      expect(markup).toContain(`<span>${label}</span>`);
      expect(markup).toContain('aria-sort="none"');
      expect(markup).toContain('>↕</span>');
    }
    expect(markup).toContain('type="button"');
    expect(markup).toContain('min-w-[48rem]');
  });

  it('formats a requested date in UTC so its calendar day cannot shift, and prints a dash when there is none', () => {
    const format = jest.spyOn(Date.prototype, 'toLocaleDateString');
    try {
      const markup = render('en', [
        { ...lines[0]!, requestedDueDate: '2026-10-10T00:00:00.000Z' },
        { ...lines[1]!, requestedDueDate: null },
      ]);
      expect(format).toHaveBeenCalledTimes(1);
      expect(format.mock.calls[0]![1]).toMatchObject({ timeZone: 'UTC' });
      expect(markup).toContain('10/10/2026');
      expect(markup).toContain('—');
    } finally {
      format.mockRestore();
    }
  });

  it('keeps the RFQ line numbers and original order before a sort is chosen', () => {
    const markup = render('en');
    expect(markup.indexOf('Milling cutter 10')).toBeLessThan(markup.indexOf('Milling cutter 2'));
    expect(markup).toContain('>10 pcs</td>');
    expect(markup).toContain('>2 pcs</td>');
  });
});
