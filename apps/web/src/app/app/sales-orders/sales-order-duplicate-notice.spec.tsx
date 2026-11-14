import { renderToStaticMarkup } from 'react-dom/server';
import { dict, LOCALES } from '@/lib/i18n';
import { SalesOrderDuplicateNotice } from './sales-order-duplicate-notice';

const duplicate = {
  salesOrderId: '33333333-3333-4333-8333-333333333333',
  orderNo: 'SO-2026-0042',
};

describe('SalesOrderDuplicateNotice (BUG-205)', () => {
  const markupFor = (locale: (typeof LOCALES)[number]) =>
    renderToStaticMarkup(
      <SalesOrderDuplicateNotice
        copy={dict[locale].pages.salesOrders.createOrder.duplicate}
        duplicate={duplicate}
      />,
    );

  it.each(LOCALES)('names the existing order and links to it in %s', (locale) => {
    const html = markupFor(locale);

    expect(html).toContain(duplicate.orderNo);
    expect(html).toContain(`/app/sales-orders/${duplicate.salesOrderId}`);
    // The placeholder must be substituted, not printed.
    expect(html).not.toContain('{orderNo}');
    // Screen readers must be told this is a refusal, not decoration.
    expect(html).toContain('role="alert"');
  });

  it.each(LOCALES)('offers no way to create the order anyway in %s', (locale) => {
    const html = markupFor(locale);

    // The owner's decision: show what was found and refuse the second order.
    // A button, a form control or a second link would all be that escape hatch.
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<input');
    expect([...html.matchAll(/<a\b/g)]).toHaveLength(1);
  });

  it('renders each locale in its own words', () => {
    const rendered = LOCALES.map(markupFor);

    expect(new Set(rendered).size).toBe(LOCALES.length);
    // Hebrew is the only right-to-left locale here; its copy must actually be
    // Hebrew rather than a silent fallback to the Russian default.
    expect(markupFor('he')).toMatch(/[֐-׿]/);
    expect(markupFor('ru')).toMatch(/[Ѐ-ӿ]/);
  });
});
