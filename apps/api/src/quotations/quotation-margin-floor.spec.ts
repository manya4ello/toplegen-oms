import { quotationMarginBreaches } from './quotation-margin-floor';

const line = (id: string, marginPct: number, ...suppliers: string[]) => ({
  id, marginPct, costPrice: String(100 - marginPct), unitPrice: '100.00',
  pricingBasisSnapshot: { awards: suppliers.map((supplierCompanyId) => ({ supplierCompanyId })) },
});

it('uses the selected suppliers on each quotation line and looks up all their floors within one tenant', async () => {
  const supplierMarginFloor = { findMany: jest.fn().mockResolvedValue([
    { supplierCompanyId: 'A', minMarginPct: 25 }, { supplierCompanyId: 'B', minMarginPct: 5 },
  ]) };
  const breaches = await quotationMarginBreaches({ supplierMarginFloor } as never, 'tenant', [
    line('above-general', 20, 'A'), line('exact-floor', 25, 'A'), line('lower-floor', 8, 'B'),
    line('split', 20, 'B', 'A'), line('supplier-without-floor', 9, 'C'), line('unassigned', 10),
    line('unassigned-low', 9), line('split-without-floor', 8, 'B', 'C'),
  ], 10);
  expect(Object.fromEntries(breaches)).toEqual({
    'above-general': 25, split: 25, 'supplier-without-floor': 10, 'unassigned-low': 10, 'split-without-floor': 10,
  });
  expect(supplierMarginFloor.findMany).toHaveBeenCalledTimes(1);
  expect(supplierMarginFloor.findMany.mock.calls[0][0].where).toEqual({
    tenantId: 'tenant', supplierCompanyId: { in: ['A', 'B', 'C'] },
  });
});
