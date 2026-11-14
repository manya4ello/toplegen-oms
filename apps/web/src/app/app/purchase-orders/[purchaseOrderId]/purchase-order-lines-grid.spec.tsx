import { renderToStaticMarkup } from 'react-dom/server';
import type { ComponentProps } from 'react';
import { PurchaseOrderLinesGrid } from './purchase-order-lines-grid';

type PoLine = ComponentProps<typeof PurchaseOrderLinesGrid>['lines'][number];

function line(lineTotal: string | null | undefined, overrides: Partial<PoLine> = {}): PoLine {
  return {
    id: 'po-line-1',
    requestedText: 'Tool holder',
    productName: 'Tool holder',
    quantity: 2,
    uom: 'pcs',
    unitCost: null,
    lineTotal,
    freightCost: null,
    customsCost: null,
    brokerFee: null,
    otherCost: null,
    landedCostPerUnit: null,
    moq: null,
    moqWarning: null,
    alternativeProductName: null,
    isSubstitution: false,
    ...overrides,
  };
}

function renderLines(lines: PoLine[]): string {
  return renderToStaticMarkup(<PurchaseOrderLinesGrid lines={lines} />);
}

function expectUnknownTotal(html: string): void {
  expect(html).toContain('Total = <strong>—</strong>');
  expect(html).not.toMatch(/Total = <strong>[A-Z]{3} /);
}

describe('active purchase-order line totals', () => {
  it('sums complete amounts in one currency without changing their presentation', () => {
    const html = renderLines([
      line('USD 1,234.50'),
      line('USD 5.50', { id: 'po-line-2' }),
    ]);

    expect(html).toContain('Total = <strong>USD 1,240.00</strong>');
    expect(html).toContain('2 lines');
  });

  it('preserves a genuine explicit zero in its known currency', () => {
    const html = renderLines([line('USD 0.00')]);

    expect(html).toContain('Total = <strong>USD 0.00</strong>');
    expect(html).toContain('1 line');
  });

  it('keeps line, substitution and MOQ notes when cost access redacts every amount', () => {
    const protectedAmount = 'USD 987,654.32';
    const authorizedLine = line(protectedAmount, {
      unitCost: protectedAmount,
      landedCostPerUnit: protectedAmount,
      isSubstitution: true,
      alternativeProductName: 'Replacement holder',
      moqWarning: 'Minimum quantity is 5',
    });
    const html = renderLines([{
      ...authorizedLine,
      unitCost: null,
      lineTotal: null,
      landedCostPerUnit: null,
    }]);

    expectUnknownTotal(html);
    expect(html).toContain('1 line · 1 substitution · 1 MOQ warning');
    expect(html).not.toContain(protectedAmount);
    expect(html).not.toContain('USD 0.00');
  });

  it('does not label a partial visible amount as the whole order total', () => {
    const html = renderLines([
      line('EUR 35.00'),
      line(null, { id: 'po-line-2' }),
    ]);

    expectUnknownTotal(html);
    expect(html).toContain('EUR 35.00');
    expect(html).toContain('2 lines');
    expect(html).not.toContain('USD 0.00');
  });

  it.each([undefined, '', 'unavailable', 'USD -', 'USD 12.34.56', 'USD 1,2'])(
    'shows an unknown aggregate for unavailable or malformed amount %p',
    (amount) => {
      const html = renderLines([line(amount)]);

      expectUnknownTotal(html);
      expect(html).not.toContain('USD 0.00');
    },
  );

  it('does not add different currencies into an invented single-currency total', () => {
    const html = renderLines([
      line('USD 10.00'),
      line('EUR 20.00', { id: 'po-line-2' }),
    ]);

    expectUnknownTotal(html);
    expect(html).not.toContain('USD 30.00');
  });

  it('does not invent a currency or monetary zero without any lines', () => {
    const html = renderLines([]);

    expectUnknownTotal(html);
    expect(html).toContain('0 lines');
    expect(html).not.toContain('USD 0.00');
  });
});
