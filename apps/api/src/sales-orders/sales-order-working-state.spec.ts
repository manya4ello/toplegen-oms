import { isOpenConfirmedOrder, isOverdueDraft, summarizeOrderWork } from './sales-order-working-state';
import { SalesOrdersService } from './sales-orders.service';
import { SalesOrdersController } from './sales-orders.controller';
describe('order workload separates drafts from commitments', () => {
  afterEach(() => jest.useRealTimers());
  it('counts each order in its own operational category and keeps overdue drafts visible', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-04T12:00:00.000Z'));
    const orders = [
      { status: 'draft', promisedDate: '2026-09-01' },
      { status: 'draft', promisedDate: '2026-12-01' },
      { status: 'confirmed', promisedDate: '2026-09-01' },
      { status: 'closed', promisedDate: '2026-09-01' },
      { status: 'cancelled', promisedDate: '2026-09-01' },
      { status: 'historical_executed', promisedDate: '2026-09-01' },
    ];
    expect(summarizeOrderWork(orders)).toEqual({ open: 1, drafts: 2, overdueDrafts: 1 });
    expect(isOverdueDraft({ status: 'confirmed', promisedDate: '2026-09-01' })).toBe(false);
    expect(isOverdueDraft({ status: 'draft', promisedDate: '' })).toBe(false);
    expect(isOverdueDraft({ status: 'draft', promisedDate: '2026-02-30' })).toBe(false);
    expect(isOverdueDraft({ status: 'draft', promisedDate: '2026-11-04' })).toBe(false);
    expect(isOpenConfirmedOrder({ status: 'fulfilled' })).toBe(false);
  });
  it('filters before pagination and calculates counts over the same customer and search scope', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-04T12:00:00.000Z'));
    const orders = [
      { id: 'old-draft', orderNo: 'SO-1', status: 'draft', companyId: 'client', customerCompanyName: 'Client', promisedDate: '2026-09-01' },
      { id: 'confirmed', orderNo: 'SO-2', status: 'confirmed', companyId: 'client', customerCompanyName: 'Client', promisedDate: '2026-09-01' },
      { id: 'foreign', orderNo: 'SO-3', status: 'draft', companyId: 'other', customerCompanyName: 'Other', promisedDate: '2026-09-01' },
    ];
    const service = { getSalesOrders: async () => orders.map(order => ({ order, lines: [] })) };
    const listSalesOrders = jest.fn((q?: string, status?: string, companyId?: string) =>
      SalesOrdersService.prototype.listSalesOrders.call(service as never, q, status, companyId));
    const controller = new SalesOrdersController({ listSalesOrders } as never);
    const response = await controller.listSalesOrders('Client', 'draft_overdue', 'client', undefined, '1', '0');
    expect(response.items.map(order => order.id)).toEqual(['old-draft']);
    expect(response.summary).toEqual({ open: 1, drafts: 1, overdueDrafts: 1 });
    expect(await listSalesOrders(undefined, 'open', 'client')).toEqual([expect.objectContaining({ id: 'confirmed' })]);
  });
});
