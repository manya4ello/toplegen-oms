import { LogisticsService } from '../logistics/logistics.service';
import { SalesOrdersService } from './sales-orders.service';
import { BillingService } from '../integrations/billing/billing.service';
import { LandedCostService } from '../landed-cost/landed-cost.service';
import { InventoryService } from '../inventory/inventory.service';
import { TasksService } from '../tasks/tasks.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { DocumentGenerationService } from '../document-generation/document-generation.service';
import { ReturnsService } from '../returns/returns.service';
import {
  assertHistoricalSalesOrderPair,
  assertOperationalSalesOrder,
} from './sales-order-history';
import type { AuthUser } from '../auth/auth.types';

const id = '11111111-1111-4111-8111-111111111111';
const actor = {
  id,
  tenantId: 'history-test',
  login: 'author',
  displayName: 'Author',
  permissions: ['sales_order.manage'],
} as AuthUser;
const tenantContext = { getTenantId: () => actor.tenantId };
const historyMarkers = [
  { origin: 'external_history', status: 'historical_executed' },
  { origin: 'external_history', status: 'draft' },
  { origin: 'direct', status: 'historical_executed' },
];
const refusal = { status: 409 };

describe('historical customer order boundaries', () => {
  it('validates the pair and keeps normal orders operational', () => {
    expect(() =>
      assertOperationalSalesOrder({ origin: 'direct', status: 'draft' }),
    ).not.toThrow();
    expect(() =>
      assertHistoricalSalesOrderPair({
        ...historyMarkers[0],
        historicalFacts: { executionAssessment: 'executed' },
      }),
    ).not.toThrow();
    for (const marker of historyMarkers.slice(1)) {
      expect(() => assertHistoricalSalesOrderPair(marker)).toThrow();
    }
  });

  describe.each(historyMarkers)(
    'SO commands with $origin / $status',
    (marker) => {
      const commands: Array<
        [string, (service: SalesOrdersService) => Promise<unknown>]
      > = [
        ['confirm', (s) => s.confirmOrder(id, actor)],
        ['cancel', (s) => s.cancelOrder(id, actor)],
        ['progress', (s) => s.markInProgress(id, actor)],
        ['complete', (s) => s.markCompleted(id, actor)],
        [
          'promise',
          (s) =>
            s.updatePromisedDate(id, { promisedDate: '2026-12-01' }, actor),
        ],
        ['agreed date', (s) => s.updateAgreedShipDate(id, '2026-12-01', actor)],
        ['price approval', (s) => s.approvePriceChange(id, 'Author')],
        ['price request', (s) => s.requestPriceChange(id, 'Author', [])],
        [
          'legal status',
          (s) =>
            s.updateDocumentLegalStatus(
              id,
              { documentStatusLegal: 'issued' },
              actor,
            ),
        ],
        [
          'delivery',
          (s) =>
            s.registerShipmentDelivery(
              id,
              1,
              'line',
              {
                id: 'shipment',
                shipmentNo: 'SHP',
                status: 'delivered',
                etaDate: null,
                trackingRef: '',
              },
              actor,
            ),
        ],
      ];
      it.each(commands)(
        '%s refuses before cache, database or collaborators change',
        async (_name, run) => {
          const record = {
            order: { id, orderNo: 'SO-history', ...marker },
            lines: [],
            timeline: [],
            linkedShipments: [],
          };
          const before = structuredClone(record);
          const write = jest.fn();
          const effect = jest.fn();
          const service = Object.assign(
            Object.create(SalesOrdersService.prototype),
            {
              salesOrdersByTenant: new Map([
                [actor.tenantId, Promise.resolve([record])],
              ]),
              tenantContext,
              persistedBases: new WeakMap(),
              prismaService: {
                connectionEnabled: true,
                $transaction: write,
                salesOrder: {
                  updateMany: write,
                  findMany: jest.fn().mockImplementation(async () => [{
                    ...record.order, tenantId: actor.tenantId,
                    createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01'),
                    linesJson: [], timelineJson: [], linkedShipmentsJson: [],
                    linkedQuotationJson: null, fulfillmentJson: {},
                  }]),
                },
              },
              auditService: { recordEvent: effect },
              alertsService: { createAlert: effect },
              handoffsService: { cancelPendingForEntity: effect },
              landedCostService: { refreshOrderMargins: effect },
            },
          ) as SalesOrdersService;
          await expect(run(service)).rejects.toMatchObject(refusal);
          expect(record).toEqual(before);
          expect(write).not.toHaveBeenCalled();
          expect(effect).not.toHaveBeenCalled();
          expect(
            (await service.getSalesOrderWorkspace(id)).order,
          ).toMatchObject(marker);
        },
      );
    },
  );

  it.each([...historyMarkers, {origin:'direct',status:'draft',poBuyerKey:'unmatched',companyId:null}])(
    'billing refuses $origin / $status before credentials, provider or fiscal reservation',
    async (marker) => {
      const provider = jest.fn();
      const write = jest.fn();
      const service = Object.assign(Object.create(BillingService.prototype), {
        prisma: {
          salesOrder: {
            findUnique: jest
              .fn()
              .mockResolvedValue({ id, tenantId: actor.tenantId, ...marker }),
          },
          $transaction: write,
        },
        configService: { getCredentials: provider },
        icountClient: { authenticate: provider },
      }) as BillingService;
      await expect(
        service.createTaxDocument(
          actor.tenantId,
          { orderId: id, reason: 'paid' },
          actor,
          'history-test-key',
        ),
      ).rejects.toMatchObject(refusal);
      expect(provider).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('normal billing still reaches its provider', async () => {
    const provider = jest
      .fn()
      .mockRejectedValue(new Error('provider boundary reached'));
    const service = Object.assign(Object.create(BillingService.prototype), {
      prisma: {
        salesOrder: {
          findUnique: jest.fn().mockResolvedValue({
            id,
            tenantId: actor.tenantId,
            origin: 'direct',
            totalAmount: 'USD 125.00',
            status: 'confirmed',
          }),
        },
      },
      configService: { getCredentials: jest.fn().mockResolvedValue({}) },
      icountClient: { authenticate: provider },
    }) as BillingService;
    await expect(
      service.createTaxDocument(
        actor.tenantId,
        { orderId: id, reason: 'paid' },
        actor,
        'normal-test-key',
      ),
    ).rejects.toThrow('provider boundary reached');
    expect(provider).toHaveBeenCalledTimes(1);
  });

  it('ordinary draft date edits retain their cache and audit behavior', async () => {
    const record = {
      order: {
        id,
        orderNo: 'SO-active',
        origin: 'direct',
        status: 'draft',
        promisedDate: '',
      },
      lines: [],
      timeline: [],
    };
    const audit = jest.fn();
    const service = Object.assign(Object.create(SalesOrdersService.prototype), {
      salesOrdersByTenant: new Map([
        [actor.tenantId, Promise.resolve([record])],
      ]),
      tenantContext,
      prismaService: { connectionEnabled: false },
      auditService: { recordEvent: audit },
    }) as SalesOrdersService;
    expect(
      (
        await service.updatePromisedDate(
          id,
          { promisedDate: '2026-12-01' },
          actor,
        )
      ).order.promisedDate,
    ).toBe('2026-12-01');
    expect(record.order.promisedDate).toBe('2026-12-01');
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('document send refuses before changing the document cache or database', async () => {
    const doc = {
      id: 'doc',
      entityId: id,
      entityType: 'sales_order',
      sendStatus: 'draft',
    };
    const write = jest.fn();
    const service = Object.assign(
      Object.create(DocumentGenerationService.prototype),
      {
        ensureCache: jest.fn().mockResolvedValue({ generatedDocuments: [doc] }),
        salesOrdersService: {
          getSalesOrderWorkspace: jest
            .fn()
            .mockResolvedValue({ order: historyMarkers[0] }),
        },
        prismaService: {
          connectionEnabled: true,
          docGeneratedDocument: { updateMany: write },
        },
      },
    ) as DocumentGenerationService;
    await expect(service.markAsSent('doc', actor)).rejects.toMatchObject(
      refusal,
    );
    expect(doc.sendStatus).toBe('draft');
    expect(write).not.toHaveBeenCalled();
  });

  it('return creation refuses before creating a return or credit', async () => {
    const records: unknown[] = [];
    const write = jest.fn();
    const service = Object.assign(Object.create(ReturnsService.prototype), {
      getReturns: jest.fn().mockResolvedValue(records),
      salesOrdersService: {
        getSalesOrderWorkspace: jest
          .fn()
          .mockResolvedValue({ order: historyMarkers[0], lines: [] }),
      },
      prismaService: { returnRequest: { create: write } },
      financeLedger: { applyReturnCredit: write },
    }) as ReturnsService;
    await expect(
      service.createReturn(
        { linkedOrderId: id, lines: [{}] } as Parameters<
          ReturnsService['createReturn']
        >[0],
        actor,
      ),
    ).rejects.toMatchObject(refusal);
    expect(records).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });

  it.each(historyMarkers)(
    'margin reads of $origin / $status create no live snapshot',
    async (marker) => {
      const snapshot = jest.fn();
      const write = jest.fn();
      const service = Object.assign(
        Object.create(LandedCostService.prototype),
        {
          tenantContext,
          prisma: {
            connectionEnabled: true,
            salesOrder: {
              findFirst: jest.fn().mockResolvedValue(marker),
              update: write,
              updateMany: write,
            },
            finMarginSnapshot: { findFirst: snapshot, upsert: write },
          },
          logger: { warn: jest.fn() },
        },
      ) as LandedCostService;
      expect(await service.computeActualMargin(id)).toMatchObject({
        plannedMarginPct: null,
        actualMarginPct: null,
        totalRevenue: 0,
      });
      await service.refreshOrderMargins('SO-history');
      expect(snapshot).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('inventory refuses before numbering or writing a shipment movement', async () => {
    const write = jest.fn();
    const service = Object.assign(Object.create(InventoryService.prototype), {
      salesOrdersService: {
        getSalesOrderWorkspace: jest
          .fn()
          .mockResolvedValue({ order: historyMarkers[0] }),
      },
      prismaService: { $transaction: write },
    }) as InventoryService;
    await expect(
      service.createShipmentMovement(
        { linkedSalesOrder: { id } } as Parameters<
          InventoryService['createShipmentMovement']
        >[0],
        actor,
      ),
    ).rejects.toMatchObject(refusal);
    expect(write).not.toHaveBeenCalled();
  });

  it('task creation refuses a historical source before task numbering and writes', async () => {
    const write = jest.fn();
    const service = Object.assign(Object.create(TasksService.prototype), {
      tenantContext,
      prismaService: {
        salesOrder: {
          findFirst: jest.fn().mockResolvedValue(historyMarkers[0]),
        },
        $transaction: write,
        task: { create: write },
      },
    }) as TasksService;
    await expect(
      service.createTask(
        { salesOrderId: id } as Parameters<TasksService['createTask']>[0],
        actor,
      ),
    ).rejects.toMatchObject(refusal);
    expect(write).not.toHaveBeenCalled();
  });

  it('ordinary attachment upload refuses before file storage or reservation', async () => {
    const write = jest.fn();
    const service = Object.assign(Object.create(AttachmentsService.prototype), {
      tenantContext,
      prismaService: {
        connectionEnabled: true,
        salesOrder: {
          findFirst: jest.fn().mockResolvedValue({ id, ...historyMarkers[0] }),
        },
        $transaction: write,
      },
    }) as AttachmentsService;
    await expect(
      service.uploadBinary(
        { entityType: 'sales_order', entityId: id },
        {} as Express.Multer.File,
        actor,
      ),
    ).rejects.toMatchObject(refusal);
    expect(write).not.toHaveBeenCalled();
  });
});


describe('legacy linked shipment packaging history boundary', () => {
  function packagingHarness(marker: { origin: string; status: string }) {
    const record = {
      shipment: { id: 'legacy-shipment', shipmentNo: 'SHP-legacy', status: 'in_transit' },
      linkedSalesOrder: { id, orderNo: 'SO-parent' },
      linkedPurchaseOrder: null,
      packaging: [{ id: 'existing-box', type: 'box', label: 'Existing', parentId: null, items: [] }],
      timeline: [{ at: '2026-10-01', label: 'Existing event', actor: 'Author' }],
      milestones: [], loads: [], receipts: [], summary: {},
    };
    const bucket = Promise.resolve([record]);
    const cache = new Map([[actor.tenantId, bucket]]);
    const write = jest.fn().mockResolvedValue({ count: 1 });
    const parent = jest.fn(async (sourceId: string) => {
      if (sourceId !== id) throw new Error('Unexpected parent');
      return { order: { id, ...marker } };
    });
    const service = Object.assign(Object.create(LogisticsService.prototype), {
      tenantContext, shipmentsByTenant: cache,
      salesOrdersService: { getSalesOrderWorkspace: parent },
      prismaService: {
        connectionEnabled: true,
        $transaction: (work: (tx: unknown) => Promise<unknown>) => work({
          $executeRaw: jest.fn(),
          logShipment: {
            findFirst: jest.fn(async () => ({ timelineJson: record.timeline })),
            updateMany: write,
          },
        }),
      },
    }) as LogisticsService;
    return { service, record, bucket, cache, write, parent };
  }
  const commands = [
    ['add', (s: LogisticsService) => s.addPackagingUnit('legacy-shipment', { type: 'box', label: 'New box' }, actor)],
    ['remove', (s: LogisticsService) => s.removePackagingUnit('legacy-shipment', 'existing-box', actor)],
  ] as const;
  describe.each(historyMarkers)('$origin / $status', marker => {
    it.each(commands)('%s refuses before packaging persistence, timeline or cache mutation', async (_name, command) => {
      const h = packagingHarness(marker);
      const before = structuredClone(h.record);
      await expect(command(h.service)).rejects.toMatchObject({ status: 409 });
      expect(h.parent).toHaveBeenCalledWith(id);
      expect(h.write).not.toHaveBeenCalled();
      expect(h.record).toEqual(before);
      expect(h.cache.get(actor.tenantId)).toBe(h.bucket);
      expect(await h.bucket).toEqual([before]);
    });
  });
  it.each(commands)('%s keeps ordinary parent packaging persistence and timeline behavior', async (name, command) => {
    const h = packagingHarness({ origin: 'direct', status: 'confirmed' });
    const result = await command(h.service);
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(h.write).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'legacy-shipment', tenantId: actor.tenantId },
      data: expect.objectContaining({ packagingJson: h.record.packaging, timelineJson: h.record.timeline }),
    }));
    expect(result.packaging).toHaveLength(name === 'add' ? 2 : 0);
    expect(h.record.timeline).toHaveLength(2);
    expect(h.cache.get(actor.tenantId)).toBe(h.bucket);
  });
});
