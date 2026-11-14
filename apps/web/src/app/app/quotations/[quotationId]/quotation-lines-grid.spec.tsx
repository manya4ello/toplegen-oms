import { renderToStaticMarkup } from 'react-dom/server';
import { dict } from '@/lib/i18n';
import type { QuotationLayoutRow, QuotationLine } from '@/lib/domain';
import { QuotationLinesGrid } from './quotation-lines-grid';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

const lines: QuotationLine[] = [
  {
    id: 'qt-a',
    requestedText: 'ITEM-A',
    productName: 'Product A',
    quantity: 1,
    uom: 'pcs',
    unitPrice: 'USD 10.00',
    lineTotal: 'USD 10.00',
    marginBand: 'healthy',
  },
  {
    id: 'qt-b',
    requestedText: 'ITEM-B',
    productName: 'Product B',
    quantity: 2,
    uom: 'pcs',
    unitPrice: 'USD 20.00',
    lineTotal: 'USD 40.00',
    marginBand: 'watch',
  },
];

const layoutRows: QuotationLayoutRow[] = [
  { id: '20000000-0000-4000-8000-000000000001', type: 'section', text: 'SECTION-X' },
  { type: 'product', lineId: 'qt-b' },
  { id: '20000000-0000-4000-8000-000000000002', type: 'note', text: 'NOTE-X' },
  { type: 'product', lineId: 'qt-a' },
];

describe('quotation lines grid UI', () => {
  it.each(['ru', 'en', 'he'] as const)(
    'renders exact mixed layout with localized controls in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.lineEditor;
      const html = renderToStaticMarkup(
        <QuotationLinesGrid
          quotationId="10000000-0000-4000-8000-000000000001"
          revisionId="10000000-0000-4000-8000-000000000001-r2"
          revisionNo={2}
          baseSnapshotHash={'a'.repeat(64)}
          lines={lines}
          layoutRows={layoutRows}
          isDraft
          locale={locale}
          copy={copy}
        />,
      );

      expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
      expect(html).toContain(copy.edit);
      expect(html).toContain(copy.item);
      expect(html).not.toContain(locale === 'en' ? '__never__' : '>Edit lines<');
      expect(html.indexOf('SECTION-X')).toBeLessThan(html.indexOf('ITEM-B'));
      expect(html.indexOf('ITEM-B')).toBeLessThan(html.indexOf('NOTE-X'));
      expect(html.indexOf('NOTE-X')).toBeLessThan(html.indexOf('ITEM-A'));
      expect(html).toContain(format(copy.lineCount, 2));
    },
  );

  it('blocks editing when layout product projection is partial', () => {
    const copy = dict.en.pages.quotationDetail.lineEditor;
    const html = renderToStaticMarkup(
      <QuotationLinesGrid
        quotationId="10000000-0000-4000-8000-000000000001"
        revisionId="10000000-0000-4000-8000-000000000001-r2"
        revisionNo={2}
        baseSnapshotHash={'a'.repeat(64)}
        lines={lines}
        layoutRows={[{ type: 'product', lineId: 'qt-a' }]}
        isDraft
        locale="en"
        copy={copy}
      />,
    );

    expect(html).toContain(copy.layoutInvariant);
    expect(html).toMatch(new RegExp(`disabled=""[^>]*>${copy.edit}</button>`));
  });

  it.each(['ru', 'en', 'he'] as const)(
    'preserves the read-only grid but hides mutation controls for a viewer in %s',
    (locale) => {
      const copy = dict[locale].pages.quotationDetail.lineEditor;
      const html = renderToStaticMarkup(
        <QuotationLinesGrid
          quotationId="10000000-0000-4000-8000-000000000001"
          revisionId="10000000-0000-4000-8000-000000000001-r2"
          revisionNo={2}
          baseSnapshotHash={'a'.repeat(64)}
          lines={lines}
          layoutRows={layoutRows}
          isDraft
          canEdit={false}
          locale={locale}
          copy={copy}
        />,
      );

      expect(html).toContain('ITEM-A');
      expect(html).toContain(copy.forbidden);
      expect(html).not.toContain(`>${copy.edit}</button>`);
      expect(html).not.toContain(copy.importXlsx);
    },
  );
});

function format(template: string, count: number): string {
  return template.replace('{count}', String(count));
}
