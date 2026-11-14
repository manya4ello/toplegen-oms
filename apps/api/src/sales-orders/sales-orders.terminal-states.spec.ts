import { BadRequestException, ConflictException } from '@nestjs/common';
import { SalesOrdersService } from './sales-orders.service';
import type { AuthUser } from '../auth/auth.types';
import type { SalesOrderStatus } from './sales-orders.types';

// Risk С-10: terminal customer orders stay terminal. A fulfilled, completed,
// closed or cancelled order cannot be cancelled, nothing can be shipped against
// a closed order, and only a fully delivered order can be completed.

const ALL_STATUSES = [
  'draft', 'historical_executed', 'confirmed', 'in_progress', 'completed', 'partially_sourced',
  'fully_sourced', 'partially_fulfilled', 'fulfilled', 'closed', 'cancelled',
] as const satisfies readonly SalesOrderStatus[];
// Fails to compile when a status is added to SalesOrderStatus but not to the list above.
type Missing = Exclude<SalesOrderStatus, (typeof ALL_STATUSES)[number]>;
const allListed: [Missing] extends [never] ? true : Missing = true;
void allListed;

const actor = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'default',
  login: 'author',
  displayName: 'Author',
  permissions: ['sales_order.manage'],
} as AuthUser;

const shipment = {
  id: 'shp-1',
  shipmentNo: 'SHP-001',
  status: 'delivered',
  etaDate: null,
  trackingRef: '',
};

function makeHarness(status: string, deliveredQty = 0) {
  const record = {
    order: { id: 'so-1', orderNo: 'SO-TEST-1', status, origin: 'direct' },
    lines: [
      {
        id: 'line-1',
        productName: 'Widget',
        quantity: 10,
        openQty: 10,
        deliveredQty,
      },
    ],
    fulfillment: { reservedQty: 0, procuredQty: 0, deliveredQty, openQty: 10 },
    linkedShipments: [] as unknown[],
    timeline: [] as unknown[],
  };
  const persist = jest.fn().mockResolvedValue(undefined);
  const service = Object.assign(Object.create(SalesOrdersService.prototype), {
    getSalesOrderRecord: jest.fn().mockResolvedValue(record),
    persistSalesOrder: persist,
    getSalesOrderWorkspace: jest
      .fn()
      .mockResolvedValue({ order: record.order }),
    auditService: { recordEvent: jest.fn().mockResolvedValue(undefined) },
  }) as SalesOrdersService;
  return { service, record, persist };
}

describe('sales order terminal states', () => {
  describe('cancelOrder', () => {
    it.each(['fulfilled', 'completed', 'closed', 'cancelled'])(
      'refuses to cancel a %s order and leaves it untouched',
      async (status) => {
        const { service, record, persist } = makeHarness(status);

        await expect(service.cancelOrder('so-1', actor)).rejects.toThrow(
          BadRequestException,
        );
        expect(record.order.status).toBe(status);
        expect(persist).not.toHaveBeenCalled();
      },
    );

    it('still cancels an open confirmed order', async () => {
      const { service, record, persist } = makeHarness('confirmed');

      await service.cancelOrder('so-1', actor);

      expect(record.order.status).toBe('cancelled');
      expect(persist).toHaveBeenCalledTimes(1);
    });
  });

  describe('registerShipmentDelivery', () => {
    it.each(['cancelled', 'completed', 'closed'])(
      'refuses to post a delivery against a %s order',
      async (status) => {
        const { service, record, persist } = makeHarness(status);

        await expect(
          service.registerShipmentDelivery(
            'so-1',
            5,
            'line-1',
            shipment,
            actor,
          ),
        ).rejects.toThrow(BadRequestException);
        expect(record.order.status).toBe(status);
        expect(record.lines[0]!.deliveredQty).toBe(0);
        expect(persist).not.toHaveBeenCalled();
      },
    );
  });

  describe('markCompleted', () => {
    // Every status except fulfilled (SalesOrderStatus), not a hand-picked subset: a guard written as
    // a deny-list of the tested statuses would otherwise pass.
    it.each(ALL_STATUSES.filter((status) => status !== 'fulfilled'))(
      'refuses to complete a %s order that still has an unshipped remainder',
      async (status) => {
        const { service, record, persist } = makeHarness(status, 4);

        // A historical order is refused earlier, as read-only evidence.
        await expect(service.markCompleted('so-1', actor)).rejects.toThrow(
          status === 'historical_executed' ? ConflictException : BadRequestException,
        );
        expect(record.order.status).toBe(status);
        expect(persist).not.toHaveBeenCalled();
      },
    );

    it('completes a fully delivered (fulfilled) order', async () => {
      const { service, record } = makeHarness('fulfilled', 10);

      await service.markCompleted('so-1', actor);

      expect(record.order.status).toBe('completed');
    });
  });
});
