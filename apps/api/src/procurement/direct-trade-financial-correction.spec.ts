import { normalizeFinancialCorrection } from './direct-trade-financial-correction';
const command = { expectedUpdatedAt: '2026-01-01T00:00:00.000Z', reason: 'Correct source evidence', evidenceOnly: true as const, facts: { purchaseTotalAmount: '123.40' } };
describe('historical financial correction input', () => {
  it('normalizes exact money without computing totals or FX', () => {
    expect(normalizeFinancialCorrection({ ...command, facts: { purchaseTotalAmount: '99', purchaseCurrencyCode: 'usd', purchaseGoodsAmount: '100' } }).facts).toEqual({ purchaseTotalAmount: '99.00', purchaseGoodsAmount: '100.00', purchaseCurrencyCode: 'USD' });
  });
  it.each(['1.001','1e3','-1','10000000000000000','',null])('rejects inexact/empty money %s', value => {
    expect(() => normalizeFinancialCorrection({ ...command, facts: { purchaseTotalAmount: value } } as never)).toThrow();
  });
  it('rejects unsupported keys, no acknowledgment, null clearing and invalid line prices', () => {
    for (const raw of [{ ...command, evidenceOnly: false }, { ...command, facts: { notes: 'not financial' } }, { ...command, facts: { supplierCompanyId: null } }, { ...command, facts: { lines: [{ description: 'Part', quantity: 1, uom: 'pcs', purchaseUnitPrice: '1.001' }] } }]) expect(() => normalizeFinancialCorrection(raw as never)).toThrow();
  });
});
