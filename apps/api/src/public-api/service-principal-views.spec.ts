import { serviceDirectTradeMatches, serviceDirectTradeView } from './service-principal-views';
import { OperationalApiController } from './operational-api.controller';

it('a direct-trade view includes coarse customer tracking but no buying data or notes', () => {
  const source = { id: 'trade', recordNo: 'TRD-1', customerCompanyId: 'customer', customerCompanyName: 'Customer',
    saleReference: 'INV-10', saleTotalAmount: '100.00', trackingStage: 'supplier_ordered', expectedArrivalDate: '2026-12-01',
    supplierCompanyName: 'Hidden vendor', purchaseTotalAmount: '54321.00', notes: 'Hidden vendor:54321.00',
    lines: [{ supplierSku: 'hidden' }], sourceMessageId: 'hidden', trackingRef: 'TRACK' };
  const output = serviceDirectTradeView(source as never);
  expect(output).toMatchObject({ recordNo: 'TRD-1', trackingStage: 'supplier_ordered', expectedArrivalDate: '2026-12-01' });
  expect(JSON.stringify(output)).not.toContain('Hidden');
  expect(JSON.stringify(output)).not.toContain('54321');
  expect(output).not.toHaveProperty('lines');
  expect(serviceDirectTradeMatches(output, 'vendor')).toBe(false);
  expect(serviceDirectTradeMatches(output, 'inv-10')).toBe(true);
});

it('task assignees expose exactly the usable identifier, name and role, never login or email', async () => {
  const tasks = { listAssignees: async () => ({ items: [{ id: 'person', displayName: 'Person', roles: ['sales_manager'], login: 'private-login', email: 'private@example.test' }] }) };
  const controller = new OperationalApiController(tasks as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  expect(await controller.listTaskAssignees()).toEqual({ items: [{ id: 'person', displayName: 'Person', roles: ['sales_manager'] }] });
});

it('refuses private sorting for a service account while preserving the native human sort', async () => {
  const trades = { listPage: jest.fn().mockResolvedValue({ items: [] }) };
  const controller = new OperationalApiController({} as never, {} as never, {} as never, {} as never,
    {} as never, {} as never, trades as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  for (const sort of ['supplier_asc', 'purchase_date_asc', 'purchase_date_desc']) {
    await expect(controller.listDirectTradeRecords(undefined, undefined, undefined, sort, undefined, undefined, { principalType: 'service' } as never)).rejects.toThrow('unavailable');
  }
  expect(trades.listPage).not.toHaveBeenCalled();
  await controller.listDirectTradeRecords(undefined, undefined, undefined, 'supplier_asc', undefined, undefined, { principalType: 'human' } as never);
  expect(trades.listPage.mock.calls[0]?.[3]).toBe('supplier_asc');
});
