import {
  reconcileTradeDocuments,
  reconcileTradeLines,
  tradeLines,
  type TradeDocument,
} from './trade-facts';

const base: TradeDocument = {
  side: 'sales',
  source: 'SO',
  id: 'order',
  number: 'SO-1',
  date: '2026-01-01',
  companyId: 'client',
  company: 'Buyer',
  manager: null,
  currency: 'ILS',
  total: '1000.00',
  reference: 'client-01',
  lines: [],
};
describe('trade facts', () => {
  it('reads currency-prefixed historical order amounts without rounding', () => {
    const rows = tradeLines([{ quantity: 2, unitPrice: 'USD 617.28', lineTotal: 'USD 1,234.56' }], 'sales', 'SO');
    expect(rows[0].amount).toBe('1234.56');
    expect(reconcileTradeLines({...base,total:'USD 1,234.56',lines:rows})).toEqual(rows);
  });
  it('counts a unique source document once and preserves unrelated transactions of the same value', () => {
    const same = {
      ...base,
      id: 'same',
      source: 'TRD' as const,
      reference: ' CLIENT-01 ',
    };
    const possible = { ...same, id: 'possible', reference: 'invoice-02' };
    const result = reconcileTradeDocuments([base, same, possible]);
    expect(result.documents).toEqual([base, possible]);
    expect([...result.review]).toEqual([possible]);
  });
  it('preserves unknown values and reconciles document-level charges in decimal', () => {
    const lines = tradeLines(
      [{ description: 'Fixture', quantity: 3, saleUnitPrice: '0.10' }],
      'sales',
      'TRD',
    );
    expect(
      reconcileTradeLines({ ...base, total: '0.35', lines }).map(
        (l) => l.amount,
      ),
    ).toEqual(['0.3', '0.05']);
    expect(reconcileTradeLines({ ...base, total: null })[0].amount).toBeNull();
  });
});
