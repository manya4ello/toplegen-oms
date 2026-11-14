import { renderToStaticMarkup } from 'react-dom/server';
import type { ClaimItemRecord } from '@/lib/domain';
import { ClaimItemsGrid } from './claim-items-grid';

function item(overrides: Partial<ClaimItemRecord> = {}): ClaimItemRecord {
  return {
    id: 'item-1', lineNo: 1, productId: null, productName: 'Tool',
    quantity: 1, uomCode: 'pcs', unitPrice: null, currencyCode: null,
    notes: null, ...overrides,
  };
}

function html(items: ClaimItemRecord[], currencyCode: string | null = 'EUR'): string {
  return renderToStaticMarkup(<ClaimItemsGrid items={items} currencyCode={currencyCode} locale="en" />);
}

describe('claim item-only subtotal', () => {
  // No goods cost nothing (owner decision 2026-11-08): a missing price is never
  // silently counted as zero or skipped.
  it('says prices are not entered instead of a zero total when no item has a price', () => {
    const output = html([item(), item({ id: 'item-2', lineNo: 2, unitPrice: '0.00', currencyCode: 'EUR' })]);
    expect(output).toContain('Claimed items total: prices not entered');
    expect(output).not.toContain('EUR 0');
  });

  it('marks each unpriced line and warns that the total leaves them out', () => {
    const output = html([
      item({ unitPrice: '50', currencyCode: 'EUR' }),
      item({ id: 'item-2', lineNo: 2 }),
      item({ id: 'item-3', lineNo: 3, unitPrice: '20', currencyCode: 'EUR' }),
    ]);
    expect(output).toContain('Claimed items total: EUR 70');
    expect(output).toContain('1 of 3 without a price: total is incomplete');
    expect(output.match(/price not entered/g)).toHaveLength(1);
  });

  it('gives no warning when every line is priced', () => {
    const output = html([item({ unitPrice: '5', currencyCode: 'EUR' })]);
    expect(output).not.toContain('without a price');
    expect(output).not.toContain('price not entered');
  });

  it('multiplies exact item decimals without substituting the parent claim amount', () => {
    const output = html([
      item({ quantity: 0.125, unitPrice: '0.000001', currencyCode: 'EUR' }),
      item({ id: 'item-2', lineNo: 2, quantity: 2, unitPrice: '1.20', currencyCode: 'EUR' }),
    ]);
    expect(output).toContain('Claimed items total: EUR 2.400000125');
  });

  it.each([null, 'USD'] as const)('refuses to combine a %s-priced line into EUR', (lineCurrency) => {
    const output = html([
      item({ unitPrice: '5', currencyCode: 'EUR' }),
      item({ id: 'item-2', lineNo: 2, unitPrice: '6', currencyCode: lineCurrency }),
    ]);
    expect(output).toContain('No single-currency total');
    expect(output).not.toContain('EUR 11');
  });
});
