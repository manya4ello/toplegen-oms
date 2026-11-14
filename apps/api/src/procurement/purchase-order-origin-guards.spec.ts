import type { AuthUser } from '../auth/auth.types';
import { ProcurementService } from './procurement.service';
import { LogisticsService } from '../logistics/logistics.service';

const tenantId = 'u4-origin-unit';
const actor = {
  id: 'u4-actor',
  tenantId,
  login: 'author',
  displayName: 'Author',
  roles: [],
  permissions: ['purchase_order.write', 'shipment.write'],
} as AuthUser;

describe('U4 native legacy command and linked-parent origin gates', () => {
  it.each([
    ['external_history', 'sent'],
    ['external_history', 'confirmed_by_supplier'],
    ['sourced', 'historical_executed'],
    ['external_document', 'sent'],
  ])(
    'refuses legacy PO writers for %s / %s before cache or audit',
    async (origin, status) => {
      const record = {
        purchaseOrder: { id: 'po', origin, status },
        lines: [],
        timeline: [],
      };
      const audit = jest.fn();
      const alerts = jest.fn();
      const service = Object.assign(
        Object.create(ProcurementService.prototype),
        {
          prismaService: { connectionEnabled: false },
          tenantContext: { getTenantId: () => tenantId },
          bucketByTenant: new Map([
            [
              tenantId,
              Promise.resolve({
                purchaseOrders: [record],
                offers: [],
                inquiries: [],
              }),
            ],
          ]),
          auditService: { recordEvent: audit },
          alertsService: { createAlert: alerts },
        },
      ) as ProcurementService;
      const before = structuredClone(record);
      await expect(
        service.updatePurchaseOrderStatus('po', 'confirmed_by_supplier', actor),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.confirmPurchaseOrder('po', null, actor),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.setLineSubstitution('po', 'line', 'Substitute', actor),
      ).rejects.toMatchObject({ status: 409 });
      expect(record).toEqual(before);
      expect(audit).not.toHaveBeenCalled();
      expect(alerts).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'history with active display',
      { id: 'po', tenantId, origin: 'external_history', status: 'sent' },
      409,
    ],
    [
      'inverse history marker',
      { id: 'po', tenantId, origin: 'sourced', status: 'historical_executed' },
      409,
    ],
    ['missing parent', null, 404],
    [
      'foreign parent',
      { id: 'po', tenantId: 'foreign', origin: 'sourced', status: 'sent' },
      404,
    ],
  ] as const)(
    'refuses packaging with %s on a pre-existing legacy shipment',
    async (_label, parent, status) => {
      const record = {
        shipment: { id: 'shipment', status: 'planned' },
        linkedPurchaseOrder: { id: 'po' },
        linkedSalesOrder: null,
        packaging: [],
        timeline: [],
      };
      const write = jest.fn();
      const audit = jest.fn();
      const service = Object.assign(Object.create(LogisticsService.prototype), {
        tenantContext: { getTenantId: () => tenantId },
        shipmentsByTenant: new Map([[tenantId, Promise.resolve([record])]]),
        prismaService: {
          connectionEnabled: true,
          logShipment: {
            findFirst: jest.fn().mockResolvedValue({
              id: 'shipment',
              tenantId,
              origin: 'sourced',
              status: 'planned',
              direction: 'legacy',
              linkedPurchaseOrderJson: { id: 'po' },
            }),
            updateMany: write,
          },
          procPurchaseOrder: {
            findFirst: jest.fn(
              async ({ where }: { where: { tenantId: string; id: string } }) =>
                parent?.id === where.id && parent.tenantId === where.tenantId
                  ? parent
                  : null,
            ),
          },
        },
        auditService: { recordEvent: audit },
      }) as LogisticsService;
      const before = structuredClone(record);
      await expect(
        service.addPackagingUnit(
          'shipment',
          { type: 'box', label: 'Must not appear' },
          actor,
        ),
      ).rejects.toMatchObject({ status });
      await expect(
        service.removePackagingUnit('shipment', 'unit', actor),
      ).rejects.toMatchObject({ status });
      expect(record).toEqual(before);
      expect(write).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
    },
  );
});
