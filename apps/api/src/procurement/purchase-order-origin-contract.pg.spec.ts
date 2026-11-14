import { ReportsService } from '../reports/reports.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { ShipmentWorkspaceBuilder } from '../logistics/shipment-workspace-builder.service';
import { LandedCostService } from '../landed-cost/landed-cost.service';
import * as ExcelJS from 'exceljs';
import { PurchaseOrderReceiptImportService } from './purchase-order-receipt-import.service';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TasksService } from '../tasks/tasks.service';
import { ProcurementService } from './procurement.service';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { LogisticsMovementService } from '../logistics/logistics-movement.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ReportsExportService } from '../reports/reports-export.service';
import { DocumentsService } from '../documents/documents.service';

// Required, fail-closed PG suite. Root owns the disposable database and destroys
// it after preserving receipts. Retain this synthetic tenant's immutable evidence.
describe('purchase order origin rules and their native consumers on real PostgreSQL', () => {
  jest.setTimeout(90_000);
  const tenantId = randomUUID();
  const foreignTenant = randomUUID();
  const tenant = new TenantContextService();
  const scoped = <T>(f: () => Promise<T>) => tenant.run(tenantId, f);
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'origin-contract',
    displayName: 'Origin contract',
    roles: ['purchaser'],
    permissions: [
      'purchase_order.read',
      'purchase_order.write',
      'shipment.read',
      'shipment.write',
      'tasks.read',
      'tasks.write',
      'inventory.read',
    ],
  };
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
  };
  let prisma: PrismaService;
  let audit: AuditService;
  let commitment: PurchaseOrderCommitmentService;
  let movement: LogisticsMovementService;
  let supplierId: string;
  let productId: string;
  let sourced: Awaited<ReturnType<typeof sourcingFixture>>;

  const procurement = () =>
    new ProcurementService(
      {} as never,
      prisma,
      audit,
      {} as never,
      tenant,
      {} as never,
      {} as never,
    );
  const poData = (
    origin: string,
    sourceOfferId: string | null = null,
    owner = tenantId,
  ): Prisma.ProcPurchaseOrderUncheckedCreateInput => ({
    tenantId: owner,
    poNo: `PO-${randomUUID()}`,
    origin,
    status: origin === 'external_history' ? 'historical_executed' : 'sent',
    supplierCompanyId: owner === tenantId ? supplierId : null,
    supplierCompanyName: 'Origin supplier',
    responsibleUser: actor.displayName,
    linkedOrderNo: '',
    totalAmount: '20.00',
    currencyCode: 'EUR',
    etaDate: '',
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
    nextAction: 'Await supplier evidence',
    sourceOfferId,
    linesJson: [],
    sourceOfferJson: sourceOfferId
      ? {
          id: sourceOfferId,
          offerNo: 'Native source',
          supplierCompanyName: 'Origin supplier',
        }
      : Prisma.JsonNull,
    linkedSalesOrderJson: Prisma.JsonNull,
    linkedShipmentsJson: [],
    timelineJson: [],
  });
  const lineData = (
    purchaseOrderId: string,
    sources: {
      demandAwardId: string;
      demandItemId: string;
      sourceOfferLineId: string;
    } | null = null,
  ): Prisma.ProcPurchaseOrderLineUncheckedCreateInput => ({
    tenantId,
    purchaseOrderId,
    demandAwardId: sources?.demandAwardId ?? null,
    demandItemId: sources?.demandItemId ?? null,
    sourceOfferLineId: sources?.sourceOfferLineId ?? null,
    description: 'Unmatched literal description',
    productId: null,
    quantity: 2,
    uom: 'pcs',
    unitCost: 10,
    currencyCode: 'EUR',
    lineTotal: 20,
    sourceEvidenceJson: {},
  });
  async function external(origin = 'external_document', matched = false) {
    const po = await prisma.procPurchaseOrder.create({ data: poData(origin) });
    const line = await prisma.procPurchaseOrderLine.create({
      data: { ...lineData(po.id), productId: matched ? productId : null },
    });
    return { po, line };
  }
  async function sourcingFixture() {
    const group = await prisma.procDemandGroup.create({
      data: {
        tenantId,
        label: 'Real sourced fixture',
        status: 'awarded',
        baseCurrency: 'EUR',
      },
    });
    const inquiry = await prisma.procSupplierInquiry.create({
      data: {
        tenantId,
        inquiryNo: `INQ-${randomUUID()}`,
        status: 'answered',
        supplierCompanyId: supplierId,
        supplierCompanyName: 'Origin supplier',
        linkedOrderNo: '',
        responsibleUser: actor.displayName,
        requestedAt: new Date(),
        linesCount: 3,
        demandGroupId: group.id,
      },
    });
    const operation = await prisma.procDemandAwardOperation.create({
      data: {
        tenantId,
        demandGroupId: group.id,
        actorUserId: actor.id,
        operationKeyHash: randomUUID(),
        requestHash: randomUUID(),
        responseJson: {},
      },
    });
    const sources: Array<{
      demandAwardId: string;
      demandItemId: string;
      sourceOfferLineId: string;
      offerId: string;
    }> = [];
    for (let n = 0; n < 3; n++) {
      const item = await prisma.procDemandGroupItem.create({
        data: {
          demandGroupId: group.id,
          description: `Real sourced item ${n}`,
          needQty: 2,
          awardedQty: 2,
          uom: 'pcs',
        },
      });
      const offer = await prisma.procSupplierOffer.create({
        data: {
          tenantId,
          offerNo: `OFF-${randomUUID()}`,
          inquiryId: inquiry.id,
          supplierInquiryId: inquiry.id,
          supplierCompanyName: 'Origin supplier',
          status: 'selected',
          totalAmount: '20.00',
          currencyCode: 'EUR',
          leadTimeDays: 2,
          linkedOrderNo: '',
          paymentTerms: 'Net 30',
          incoterm: 'EXW',
        },
      });
      const offerLine = await prisma.procSupplierOfferLine.create({
        data: {
          offerId: offer.id,
          demandItemId: item.id,
          description: item.description,
          unitPrice: 10,
          currency: 'EUR',
        },
      });
      const award = await prisma.procDemandAward.create({
        data: {
          tenantId,
          operationId: operation.id,
          demandGroupId: group.id,
          demandItemId: item.id,
          offerId: offer.id,
          offerLineId: offerLine.id,
          quantity: 2,
          unitPrice: 10,
          currency: 'EUR',
          baseCurrency: 'EUR',
          supplierName: 'Origin supplier',
          createdByUserId: actor.id,
        },
      });
      sources.push({
        demandAwardId: award.id,
        demandItemId: item.id,
        sourceOfferLineId: offerLine.id,
        offerId: offer.id,
      });
    }
    const po = await prisma.procPurchaseOrder.create({
      data: {
        ...poData('sourced', sources[0].offerId),
        sourceDemandGroupId: group.id,
      },
    });
    return { po, sources };
  }
  const evidence = (lineId: string) => ({
    expectedRevision: 1,
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
    channel: 'email' as const,
    counterparty: 'supplier@example.test',
    occurredAt: '2026-10-01T12:00:00Z',
    externalRef: `EVIDENCE-${randomUUID()}`,
    lines: [{ lineId, confirmedQty: 2 }],
  });
  async function legacyShipment(
    po: { id: string; poNo: string },
    lineId: string,
    origin = 'external_document',
  ) {
    const row = await prisma.logShipment.create({
      data: {
        tenantId,
        shipmentNo: `SHP-${randomUUID()}`,
        origin,
        direction: 'incoming',
        status:
          origin === 'external_history' ? 'historical_executed' : 'planned',
        sourcePurchaseOrderId: po.id,
        linkedPurchaseOrderJson: { id: po.id, poNo: po.poNo },
        routeLabel: 'Supplier to warehouse',
        logisticsOwner: actor.displayName,
        trackingRef: '',
        mode: 'road',
        carrierName: '',
        fromLocation: 'Supplier',
        toLocation: 'Warehouse',
        customsState: '',
        completionSummary: '',
        nextAction: '',
        milestonesJson: [],
        loadsJson: [],
        receiptsJson: [],
        packagingJson: [],
        summaryJson: {},
        timelineJson: [],
      },
    });
    const line = await prisma.logShipmentLine.create({
      data: {
        tenantId,
        shipmentId: row.id,
        purchaseOrderLineId: lineId,
        productId: null,
        description: 'Not a product ID',
        quantity: 2,
        uom: 'pcs',
        sourceEvidenceJson: {},
      },
    });
    return { row, line };
  }
  // A copy of an existing shipment row without any source PO column; each test states the parent JSON.
  function shipmentCopy(
    template: Awaited<ReturnType<typeof legacyShipment>>['row'],
    data: Partial<Prisma.LogShipmentUncheckedCreateInput> &
      Pick<
        Prisma.LogShipmentUncheckedCreateInput,
        'shipmentNo' | 'origin' | 'linkedPurchaseOrderJson'
      >,
  ) {
    const { id, createdAt, updatedAt, ...base } = template;
    void [id, createdAt, updatedAt];
    return prisma.logShipment.create({
      data: {
        ...base,
        externalSourceJson: Prisma.DbNull,
        sourcePurchaseOrderId: null,
        ...data,
      } as Prisma.LogShipmentUncheckedCreateInput,
    });
  }
  const linkedDocument = (
    entityType: string,
    entityId: string,
    documentNo: string,
    title: string,
  ) =>
    prisma.docLinkedDocument.create({
      data: {
        tenantId,
        entityType,
        entityId,
        documentType: 'invoice',
        documentNo,
        title,
        status: 'draft',
        fileCount: 1,
        updatedAtText: '2026-10-01',
      },
    });
  const movementCommand = (
    loadId: string,
    location: string,
    quantity = 1,
    expectedRevision = 1,
  ) => ({
    loadId,
    quantity,
    location,
    expectedRevision,
  });
  const failureOf = (work: Promise<unknown>) =>
    work.then(
      () => null,
      (error) => error,
    );
  const documentUpdate = {
    status: 'issued' as const,
    title: 'After',
    fileCount: 9,
  };
  async function effects(poId: string) {
    return {
      po: await prisma.procPurchaseOrder.findUnique({
        where: { id: poId },
        include: { lines: true },
      }),
      movements: await prisma.logInventoryMovement.count({
        where: { tenantId },
      }),
      events: await prisma.logShipmentEvent.count({ where: { tenantId } }),
      shipments: await prisma.logShipment.count({ where: { tenantId } }),
      operations: await prisma.logShipmentOperation.count({
        where: { tenantId },
      }),
      poOperations: await prisma.procPurchaseOrderOperation.count({
        where: { tenantId },
      }),
      payables: await prisma.finBalanceEntry.count({ where: { tenantId } }),
      audits: await prisma.authAuditEvent.count({ where: { tenantId } }),
    };
  }
  beforeAll(async () => {
    if (
      process.env.FEAT136_PO_SOURCING_PG_TESTS !== 'true' ||
      !process.env.TEST_POSTGRES_URL
    )
      throw new Error('Requires its PG flag and disposable TEST_POSTGRES_URL');
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenant);
    expect(await prisma.connectIfConfigured()).toBe(true);
    audit = new AuditService(prisma, tenant, { get: () => undefined } as never);
    const tasks = new TasksService(prisma, tenant, audit, {
      createHandoff: jest.fn(),
      cancelPendingForEntity: jest.fn(),
    } as never);
    commitment = new PurchaseOrderCommitmentService(
      prisma,
      tenant,
      audit,
      tasks,
      { createAlert: jest.fn().mockResolvedValue(undefined) } as never,
    );
    movement = new LogisticsMovementService(
      prisma,
      tenant,
      audit,
      tasks,
      { createAlert: jest.fn().mockResolvedValue(undefined) } as never,
      { invalidateCache: jest.fn() } as never,
    );
    await scoped(async () => {
      await prisma.authUser.create({
        data: {
          id: actor.id,
          tenantId,
          login: actor.login,
          displayName: actor.displayName,
          // Native capture assignment reads this persisted role array (no UserRole model).
          rolesJson: [...actor.roles, 'logistician'],
          isActive: true,
          permissionsJson: actor.permissions,
        },
      });
      supplierId = (
        await prisma.crmCompany.create({
          data: {
            tenantId,
            legalName: 'Origin supplier',
            displayName: 'Origin supplier',
          },
        })
      ).id;
      productId = (
        await prisma.catalogProduct.create({
          data: {
            tenantId,
            defaultName: 'Matched part',
            baseUomCode: 'pcs',
            lifecycleStatus: 'active',
          },
        })
      ).id;
      sourced = await sourcingFixture();
    });
  });
  afterAll(async () => {
    try {
      if (prisma) await prisma.$disconnect();
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  // Match database semantics, not Prisma wrapper classes; retain full row snapshots.
  async function rejectDatabaseWrite(
    write: () => Promise<unknown>,
    reason: string,
  ) {
    const rows = async () => ({
      orders: await prisma.procPurchaseOrder.findMany({
        where: { tenantId: { in: [tenantId, foreignTenant] } },
        orderBy: { id: 'asc' },
      }),
      lines: await prisma.procPurchaseOrderLine.findMany({
        where: { tenantId: { in: [tenantId, foreignTenant] } },
        orderBy: { id: 'asc' },
      }),
    });
    const before = await rows();
    let failure: unknown;
    try {
      await write();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeDefined();
    const details = String(failure) + JSON.stringify(failure);
    expect(details).toContain('23514');
    expect(details).toContain(reason);
    expect(await rows()).toEqual(before);
  }
  async function rejectReparenting(write: () => Promise<unknown>) {
    const rows = async () => ({
      po: await prisma.procPurchaseOrder.findMany({
        where: { tenantId },
        orderBy: { id: 'asc' },
      }),
      poLines: await prisma.procPurchaseOrderLine.findMany({
        where: { tenantId },
        orderBy: { id: 'asc' },
      }),
      shipments: await prisma.logShipment.findMany({
        where: { tenantId },
        orderBy: { id: 'asc' },
      }),
      shipmentLines: await prisma.logShipmentLine.findMany({
        where: { tenantId },
        orderBy: { id: 'asc' },
      }),
    });
    const before = await rows();
    const error = await write().then(
      () => null,
      (e) => e,
    );
    // Either CHECK/trigger rejection or a protecting FK is a valid invariant implementation.
    expect({
      databaseRejection: /23514|23503/.test(
        String(error) + JSON.stringify(error),
      ),
      rows: await rows(),
    }).toEqual({ databaseRejection: true, rows: before });
  }

  describe('database boundary', () => {
    it('rejects missing parent sourcing, mixed source links, cross-origin and cross-tenant lines', async () =>
      scoped(async () => {
        const ext = await external();
        await rejectDatabaseWrite(
          () => prisma.procPurchaseOrder.create({ data: poData('sourced') }),
          'po_origin_sourcing_check',
        );
        // BEFORE triggers can reject mixed IDs before the table CHECK runs.
        const rejected = async (
          data: Prisma.ProcPurchaseOrderLineUncheckedCreateInput,
          reason = 'Sourced PO requires complete line sourcing',
        ) => {
          const before = await prisma.procPurchaseOrderLine.count({
            where: { tenantId },
          });
          await rejectDatabaseWrite(
            () => prisma.procPurchaseOrderLine.create({ data }),
            reason,
          );
          expect(
            await prisma.procPurchaseOrderLine.count({ where: { tenantId } }),
          ).toBe(before);
        };
        await rejected(lineData(sourced.po.id));
        await rejected({
          ...lineData(sourced.po.id, sourced.sources[0]),
          demandItemId: null,
        });
        await rejected(
          lineData(ext.po.id, sourced.sources[0]),
          'External PO cannot carry sourcing links',
        );
        await rejected(
          {
            ...lineData(sourced.po.id, sourced.sources[0]),
            tenantId: foreignTenant,
          },
          'PO line parent tenant mismatch',
        );
        await rejected(
          {
            ...lineData(sourced.po.id, sourced.sources[0]),
            demandItemId: sourced.sources[1].demandItemId,
          },
          'PO line sourcing identity or tenant mismatch',
        );
        const foreign = await prisma.procPurchaseOrder.create({
          data: poData('external_document', null, foreignTenant),
        });
        await rejected(lineData(foreign.id), 'PO line parent tenant mismatch');
        await rejectDatabaseWrite(
          () =>
            prisma.procPurchaseOrder.create({
              data: {
                ...poData('external_document'),
                sourceOfferId: sourced.sources[0].offerId,
              },
            }),
          'po_origin_sourcing_check',
        );
      }));
    it('keeps award uniqueness under concurrent inserts and accepts several real offers in one sourced PO', async () =>
      scoped(async () => {
        const results = await Promise.allSettled(
          [1, 2].map(() =>
            prisma.procPurchaseOrderLine.create({
              data: lineData(sourced.po.id, sourced.sources[0]),
            }),
          ),
        );
        expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
        expect(results.filter((x) => x.status === 'rejected')).toHaveLength(1);
        const failure = results.find(
          (x) => x.status === 'rejected',
        ) as PromiseRejectedResult;
        expect(failure.reason.code).toBe('P2002');
        await prisma.procPurchaseOrderLine.create({
          data: lineData(sourced.po.id, sourced.sources[1]),
        });
        const rows = await prisma.procPurchaseOrderLine.findMany({
          where: { purchaseOrderId: sourced.po.id },
        });
        expect(new Set(rows.map((r) => r.sourceOfferLineId))).toEqual(
          new Set(sourced.sources.slice(0, 2).map((s) => s.sourceOfferLineId)),
        );
        expect(
          (
            await prisma.procPurchaseOrder.findUniqueOrThrow({
              where: { id: sourced.po.id },
            })
          ).origin,
        ).toBe('sourced');
      }));
    it('makes origin immutable and rejects history status mismatches, updates and current quantities', async () =>
      scoped(async () => {
        const active = await external();
        const history = await external('external_history');
        for (const [id, data] of [
          [
            active.po.id,
            { origin: 'sourced', sourceOfferId: sourced.sources[0].offerId },
          ],
          [
            active.po.id,
            { origin: 'external_history', status: 'historical_executed' },
          ],
          [history.po.id, { status: 'sent' }],
          [history.po.id, { nextAction: 'Activate' }],
        ] as const)
          await rejectDatabaseWrite(
            () => prisma.procPurchaseOrder.update({ where: { id }, data }),
            id === history.po.id
              ? 'Historical PO is read-only'
              : 'PO origin and tenant are immutable',
          );
        await rejectDatabaseWrite(
          () =>
            prisma.procPurchaseOrder.create({
              data: {
                ...poData('external_document'),
                status: 'historical_executed',
              },
            }),
          'po_history_pair_check',
        );
        await rejectDatabaseWrite(
          () =>
            prisma.procPurchaseOrderLine.update({
              where: { id: history.line.id },
              data: { receivedQty: 1 },
            }),
          'Historical PO line is read-only',
        );
        await rejectDatabaseWrite(
          () =>
            prisma.procPurchaseOrderLine.create({
              data: { ...lineData(history.po.id), confirmedQty: 1 },
            }),
          'Historical line cannot project operational quantities',
        );
        expect(
          (
            await prisma.procPurchaseOrder.findUniqueOrThrow({
              where: { id: active.po.id },
            })
          ).origin,
        ).toBe('external_document');
      }));
    it('defaults a PO to sourced and refuses a real offer from another tenant', async () =>
      scoped(async () => {
        const { origin, ...data } = poData(
          'sourced',
          sourced.sources[2].offerId,
        );
        void origin;
        const row = await prisma.procPurchaseOrder.create({ data });
        expect(row.origin).toBe('sourced');
        await rejectDatabaseWrite(
          () =>
            prisma.procPurchaseOrder.create({
              data: poData(
                'sourced',
                sourced.sources[2].offerId,
                foreignTenant,
              ),
            }),
          'PO source offer tenant mismatch',
        );
      }));
    it('rejects changing the sourced group below existing awarded lines', async () =>
      scoped(async () => {
        const graph = await sourcingFixture();
        await prisma.procPurchaseOrderLine.create({
          data: lineData(graph.po.id, graph.sources[0]),
        });
        const group = await prisma.procDemandGroup.create({
          data: {
            tenantId,
            label: 'Another real group',
            status: 'draft',
            baseCurrency: 'EUR',
          },
        });
        await rejectReparenting(() =>
          prisma.procPurchaseOrder.update({
            where: { id: graph.po.id },
            data: { sourceDemandGroupId: group.id },
          }),
        );
      }));
    it('rejects changing the shipment PO below an existing line', async () =>
      scoped(async () => {
        const first = await external();
        const second = await external();
        const child = await legacyShipment(first.po, first.line.id);
        await rejectReparenting(() =>
          prisma.logShipment.update({
            where: { id: child.row.id },
            data: { sourcePurchaseOrderId: second.po.id },
          }),
        );
      }));
    it('rejects moving a referenced PO line to a different real PO', async () =>
      scoped(async () => {
        const first = await external();
        const second = await external();
        await legacyShipment(first.po, first.line.id);
        await rejectReparenting(() =>
          prisma.procPurchaseOrderLine.update({
            where: { id: first.line.id },
            data: { purchaseOrderId: second.po.id },
          }),
        );
      }));
    it.each([false, true])(
      'rejects an offer line naming a different demand item than its award (foreign item: %s)',
      async (foreign) =>
        scoped(async () => {
          const graph = await sourcingFixture();
          let wrongItem = graph.sources[1].demandItemId;
          if (foreign) {
            const group = await prisma.procDemandGroup.create({
              data: {
                tenantId: foreignTenant,
                label: 'Real foreign demand',
                status: 'draft',
                baseCurrency: 'EUR',
              },
            });
            wrongItem = (
              await prisma.procDemandGroupItem.create({
                data: {
                  demandGroupId: group.id,
                  description: 'Real foreign item',
                  needQty: 2,
                  uom: 'pcs',
                },
              })
            ).id;
          }
          // No PO line exists yet. All FK targets are real; the award still names the first item.
          // Ordinary comparison excludes demandItemId=null, so this is an awarded chain, not ad-hoc sourcing.
          await prisma.procSupplierOfferLine.update({
            where: { id: graph.sources[0].sourceOfferLineId },
            data: { demandItemId: wrongItem },
          });
          await rejectReparenting(() =>
            prisma.procPurchaseOrderLine.create({
              data: lineData(graph.po.id, graph.sources[0]),
            }),
          );
        }),
    );
  });

  describe('external documents in native flows', () => {
    it('cold-loads honest absent sources and products, native currency, and leaves history out of the current bill export', async () =>
      scoped(async () => {
        const ext = await external();
        const history = await external('external_history');
        for (const service of [procurement(), procurement()]) {
          const ws = await service.getPurchaseOrderWorkspace(ext.po.id);
          expect(ws.purchaseOrder).toMatchObject({
            origin: 'external_document',
            currencyCode: 'EUR',
          });
          expect(ws.sourceOffer).toBeNull();
          expect(ws.linkedSalesOrder).toBeNull();
          expect(ws.lines).toEqual([
            expect.objectContaining({
              id: ext.line.id,
              productId: null,
              demandAwardId: null,
              demandItemId: null,
              sourceOfferLineId: null,
            }),
          ]);
        }
        const ws = await commitment.getWorkspace(ext.po.id, actor);
        expect(ws.sourceOffers).toEqual([]);
        expect(ws.sourceOffer).toBeNull();
        expect(ws.linkedSalesOrder).toBeNull();
        expect(ws.sourceCoverage).toEqual([]);
        const historyWs = await commitment.getWorkspace(history.po.id, actor);
        expect(Object.values(historyWs.actions!)).toEqual([
          false,
          false,
          false,
          false,
          false,
        ]);
        expect(historyWs.payableIntent).toBeNull();
        expect(historyWs.controlledWork).toBeNull();
        const exporter = new ReportsExportService({} as never, prisma, tenant, {
          getQbMapping: async () => null,
        } as never);
        const csv = await exporter.getQbExportCsv({ type: 'bill' });
        expect(
          csv
            .split('\n')
            .find((r) => r.includes(ext.po.poNo))
            ?.split(',')[5],
        ).toBe('EUR');
        expect(csv).not.toContain(history.po.poNo);
      }));
    it('allows explicit external confirmation exactly once; unmatched lines refuse shipment creation, dispatch and receipt with zero movements', async () =>
      scoped(async () => {
        const { po, line } = await external();
        const request = evidence(line.id);
        const key = randomUUID();
        const [first, replay] = await Promise.all([
          commitment.confirm(po.id, request, actor, key),
          commitment.confirm(po.id, request, actor, key),
        ]);
        expect(first.purchaseOrder.status).toBe('confirmed_by_supplier');
        expect(replay.purchaseOrder.status).toBe('confirmed_by_supplier');
        expect(
          await prisma.finBalanceEntry.count({
            where: { sourcePurchaseOrderId: po.id },
          }),
        ).toBe(1);
        expect(
          await prisma.finBalanceEvent.count({
            where: {
              tenantId,
              sourceId: po.id,
              eventType: 'obligation_created',
            },
          }),
        ).toBe(1);
        const beforeCreate = await effects(po.id);
        await expect(
          movement.createInboundShipment(po.id, {}, actor, randomUUID()),
        ).rejects.toMatchObject({ status: 409 });
        expect(await effects(po.id)).toEqual(beforeCreate);
        // A pre-existing linked child must also be gated, not merely new creation.
        const child = await legacyShipment(po, line.id);
        const before = await effects(po.id);
        for (const command of [
          'registerDispatch',
          'registerReceipt',
        ] as const) {
          await expect(
            movement[command](
              child.row.id,
              movementCommand(child.line.id, 'Warehouse'),
              actor,
              randomUUID(),
            ),
          ).rejects.toMatchObject({ status: 409 });
        }
        expect(await effects(po.id)).toEqual(before);
        expect(
          (
            await prisma.logShipmentLine.findUniqueOrThrow({
              where: { id: child.line.id },
            })
          ).receivedQty.toNumber(),
        ).toBe(0);
      }));
    it('runs a matched external PO from confirmation through inbound, dispatch and receipt with no sales order link', async () =>
      scoped(async () => {
        const { po, line } = await external('external_document', true);
        await commitment.confirm(po.id, evidence(line.id), actor, randomUUID());
        const shipment = await movement.createInboundShipment(
          po.id,
          {},
          actor,
          randomUUID(),
        );
        expect(shipment.shipment.origin).toBe('external_document');
        expect(shipment.linkedSalesOrder).toBeNull();
        const loadId = shipment.loads[0].id;
        const dispatched = await movement.registerDispatch(
          shipment.shipment.id,
          movementCommand(loadId, 'Supplier', 2, shipment.shipment.revision),
          actor,
          randomUUID(),
        );
        await movement.registerReceipt(
          shipment.shipment.id,
          movementCommand(loadId, 'Warehouse', 2, dispatched.shipment.revision),
          actor,
          randomUUID(),
        );
        const movements = await prisma.logInventoryMovement.findMany({
          where: { tenantId, purchaseOrderId: po.id },
        });
        expect(movements).toHaveLength(2);
        expect(
          movements.every(
            (m) => m.productId === productId && m.salesOrderId === null,
          ),
        ).toBe(true);
        expect(
          (
            await prisma.procPurchaseOrderLine.findUniqueOrThrow({
              where: { id: line.id },
            })
          ).receivedQty.toNumber(),
        ).toBe(2);
      }));
    it('keeps sourced confirmation authoritative across several real offers', async () =>
      scoped(async () => {
        const graph = await sourcingFixture();
        const lines = [
          await prisma.procPurchaseOrderLine.create({
            data: lineData(graph.po.id, graph.sources[0]),
          }),
          await prisma.procPurchaseOrderLine.create({
            data: lineData(graph.po.id, graph.sources[1]),
          }),
        ];
        const request = {
          ...evidence(lines[0].id),
          lines: lines.map((line) => ({ lineId: line.id, confirmedQty: 2 })),
        };
        const result = await commitment.confirm(
          graph.po.id,
          request,
          actor,
          randomUUID(),
        );
        expect(result.purchaseOrder).toMatchObject({
          origin: 'sourced',
          status: 'confirmed_by_supplier',
        });
        expect(result.sourceOffer?.id).toBe(graph.sources[0].offerId);
        expect(result.lines).toHaveLength(2);
        expect(
          await prisma.finBalanceEntry.count({
            where: { sourcePurchaseOrderId: graph.po.id },
          }),
        ).toBe(1);
      }));
  });

  describe('history stays read-only', () => {
    it.each(['external_document', 'external_history'])(
      'refuses generic status, confirm and receipt commands on %s with no effects',
      async (origin) =>
        scoped(async () => {
          const { po, line } = await external(origin);
          const service = procurement();
          const child = await legacyShipment(po, line.id, origin);
          const before = await effects(po.id);
          await expect(
            service.updatePurchaseOrderStatus(
              po.id,
              'confirmed_by_supplier',
              actor,
            ),
          ).rejects.toMatchObject({ status: 409 });
          await expect(
            service.confirmPurchaseOrder(po.id, null, actor),
          ).rejects.toMatchObject({ status: 409 });
          await expect(
            service.registerShipmentReceipt(
              po.id,
              1,
              line.id,
              {
                id: child.row.id,
                shipmentNo: child.row.shipmentNo,
                status: 'received',
                etaDate: null,
                trackingRef: '',
              },
              actor,
            ),
          ).rejects.toMatchObject({ status: 409 });
          expect(await effects(po.id)).toEqual(before);
        }),
    );
    it('refuses authoritative confirmation of history and changes to its linked documents, with no effects', async () =>
      scoped(async () => {
        const { po, line } = await external('external_history');
        const document = await linkedDocument(
          'purchase_order',
          po.id,
          po.poNo,
          'Legacy',
        );
        const before = await effects(po.id);
        await expect(
          commitment.confirm(po.id, evidence(line.id), actor, randomUUID()),
        ).rejects.toMatchObject({ status: 409 });
        const documents = new DocumentsService(prisma, audit, tenant);
        await expect(
          documents.updateDocumentStatus(
            document.id,
            { status: 'issued' },
            actor,
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(
          await prisma.docLinkedDocument.findUnique({
            where: { id: document.id },
          }),
        ).toEqual(document);
        expect(await effects(po.id)).toEqual(before);
      }));
    it('refuses packaging on an old child of a history PO before database, cache or audit changes', async () =>
      scoped(async () => {
        const { po, line } = await external('external_history');
        const historyChild = await legacyShipment(
          po,
          line.id,
          'external_history',
        );
        const legacyRow = await shipmentCopy(historyChild.row, {
          shipmentNo: 'LEGACY-' + randomUUID(),
          origin: 'sourced',
          status: 'planned',
          direction: 'legacy',
          linkedPurchaseOrderJson: { id: po.id },
        });
        const child = { row: legacyRow };
        // Keep a stale operational display in cache: the persisted parent remains authoritative.
        const record = {
          shipment: { id: child.row.id, status: 'planned' },
          linkedPurchaseOrder: { id: po.id },
          linkedSalesOrder: null,
          packaging: [],
          timeline: [],
        };
        const service = Object.assign(
          Object.create(LogisticsService.prototype),
          {
            prismaService: prisma,
            tenantContext: tenant,
            shipmentsByTenant: new Map([[tenantId, Promise.resolve([record])]]),
          },
        ) as LogisticsService;
        const before = structuredClone(record);
        const effectsBefore = await effects(po.id);
        await expect(
          service.addPackagingUnit(
            child.row.id,
            { type: 'box', label: 'No effect' },
            actor,
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(record).toEqual(before);
        expect(await effects(po.id)).toEqual(effectsBefore);
        expect(
          await prisma.logShipment.findUnique({ where: { id: child.row.id } }),
        ).toEqual(child.row);
      }));
    it('refuses an Excel receipt preview on history before storage, ledger or audit effects', async () =>
      scoped(async () => {
        const { po } = await external('external_history');
        const workbook = new ExcelJS.Workbook();
        workbook.addWorksheet('Receipt').addRows([
          ['SKU', 'Quantity'],
          ['Part', 1],
        ]);
        const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
        const upload = jest.fn();
        const receipt = new PurchaseOrderReceiptImportService(
          prisma,
          tenant,
          { upload: upload } as never,
          audit,
          { invalidateCache: jest.fn() } as never,
        );
        const before = await effects(po.id);
        await expect(
          receipt.preview(
            po.id,
            {
              buffer,
              size: buffer.length,
              originalname: 'history.xlsx',
              mimetype:
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            } as Express.Multer.File,
            {
              supplierCode: null,
              internalSku: 'A',
              quantity: 'B',
              serialNumber: null,
              batchNumber: null,
              headerRow: 1,
              dataStartRow: 2,
            },
            actor,
            randomUUID(),
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(upload).not.toHaveBeenCalled();
        expect(await effects(po.id)).toEqual(before);
        expect(
          await prisma.procPurchaseOrderReceiptImport.count({
            where: { tenantId, purchaseOrderId: po.id },
          }),
        ).toBe(0);
      }));
    it('refuses creating a cost on history and voiding its old cost before provider or audit effects', async () =>
      scoped(async () => {
        const { po } = await external('external_history');
        const fx = { getRateEvidenceForDate: jest.fn() };
        const costs = new LandedCostService(prisma, tenant, fx as never, audit);
        const input = {
          linkedEntityType: 'purchase_order' as const,
          linkedEntityId: po.id,
          linkedEntityNo: po.poNo,
          costType: 'freight' as const,
          description: 'Legacy history cost',
          amount: '10.00',
          currencyCode: 'EUR',
          distributionMethod: 'equal' as const,
        };
        const old = await prisma.landedCostEntry.create({
          data: { ...input, tenantId, createdBy: actor.login },
        });
        const before = await effects(po.id);
        await expect(
          costs.addEntry(input, actor, randomUUID()),
        ).rejects.toMatchObject({ status: 409 });
        await expect(
          costs.deleteEntry(old.id, actor, randomUUID()),
        ).rejects.toMatchObject({ status: 409 });
        expect(
          await prisma.landedCostEntry.findUnique({ where: { id: old.id } }),
        ).toEqual(old);
        expect(
          await prisma.landedCostEntry.count({
            where: { tenantId, linkedEntityId: po.id },
          }),
        ).toBe(1);
        expect(await effects(po.id)).toEqual(before);
        expect(fx.getRateEvidenceForDate).not.toHaveBeenCalled();
      }));
    it('refuses updating a document on a history shipment before database, cache or audit effects', async () =>
      scoped(async () => {
        const parent = await external('external_history');
        const child = await legacyShipment(
          parent.po,
          parent.line.id,
          'external_history',
        );
        const document = await linkedDocument(
          'shipment',
          child.row.id,
          'DOC-' + randomUUID(),
          'Before',
        );
        const documents = new DocumentsService(prisma, audit, tenant);
        const cache = structuredClone(await documents.listDocuments());
        const before = await effects(parent.po.id);
        const error = await failureOf(
          documents.updateDocumentStatus(document.id, documentUpdate, actor),
        );
        expect({
          status: error?.getStatus?.(),
          row: await prisma.docLinkedDocument.findUnique({
            where: { id: document.id },
          }),
          cache: await documents.listDocuments(),
          effects: await effects(parent.po.id),
        }).toEqual({ status: 409, row: document, cache, effects: before });
      }));
    it('keeps archived shipments in list and detail while excluding them from the current shipment KPI', async () =>
      scoped(async () => {
        const logistics = () => {
          const procurementService = procurement();
          return new LogisticsService(
            new ShipmentWorkspaceBuilder(procurementService, {} as never),
            procurementService,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
            prisma,
            audit,
            {} as never,
            {} as never,
            tenant,
            {} as never,
          );
        };
        // Unrelated report inputs are empty; shipment list/detail/cache and report composition are native.
        const report = async () =>
          new ReportsService(
            {
              getBalancesWorkspace: async () => ({
                receivables: [],
                payables: [],
                advances: [],
                goodsObligations: [],
                followUpQueue: [],
                overdueItems: [],
              }),
            } as never,
            {} as never,
            logistics(),
            {
              getAlertsWorkspace: async () => ({ summary: { open: 0 } }),
            } as never,
            { listRfqs: async () => [] } as never,
            { listQuotations: async () => [] } as never,
            { listSalesOrders: async () => [] } as never,
            prisma,
            tenant,
          ).getReportsWorkspace();
        const initial = (await report()).operations.activeShipmentsCount;
        const graph = await sourcingFixture();
        const line = await prisma.procPurchaseOrderLine.create({
          data: lineData(graph.po.id, graph.sources[0]),
        });
        const ordinary = await legacyShipment(graph.po, line.id, 'sourced');
        const afterOrdinary = (await report()).operations.activeShipmentsCount;
        const history = await external('external_history');
        const archived = await legacyShipment(
          history.po,
          history.line.id,
          'external_history',
        );
        const cold = logistics();
        const list = await cold.listShipments();
        const detail = await cold.getShipmentWorkspace(archived.row.id);
        expect(list.map((x) => x.id)).toEqual(
          expect.arrayContaining([ordinary.row.id, archived.row.id]),
        );
        expect(detail.shipment).toMatchObject({
          id: archived.row.id,
          origin: 'external_history',
        });
        expect({
          afterOrdinary,
          afterHistory: (await report()).operations.activeShipmentsCount,
        }).toEqual({ afterOrdinary: initial + 1, afterHistory: initial + 1 });
      }));
  });

  describe('shipments with no provable PO parent', () => {
    it('refuses movements on old inbound children whose PO JSON parent is missing or foreign', async () =>
      scoped(async () => {
        const anchor = await external();
        const template = await legacyShipment(anchor.po, anchor.line.id);
        for (const owner of [tenantId, foreignTenant]) {
          const parent = await prisma.procPurchaseOrder.create({
            data: poData('external_document', null, owner),
          });
          const child = await shipmentCopy(template.row, {
            shipmentNo: 'ORPHAN-' + randomUUID(),
            origin: 'sourced',
            linkedPurchaseOrderJson: { id: parent.id },
          });
          if (owner === tenantId)
            await prisma.procPurchaseOrder.delete({ where: { id: parent.id } });
          const before = await effects(anchor.po.id);
          await expect(
            movement.registerDispatch(
              child.id,
              movementCommand(template.line.id, 'Supplier'),
              actor,
              randomUUID(),
            ),
          ).rejects.toMatchObject({ status: 404 });
          expect(await effects(anchor.po.id)).toEqual(before);
        }
      }));
    it('refuses movements on a source-less external incoming shipment before operation or stock effects', async () =>
      scoped(async () => {
        const anchor = await external('external_document', true);
        const template = await legacyShipment(anchor.po, anchor.line.id);
        const child = await shipmentCopy(template.row, {
          shipmentNo: 'NO-PO-' + randomUUID(),
          origin: 'external_document',
          linkedPurchaseOrderJson: Prisma.JsonNull,
        });
        const line = await prisma.logShipmentLine.create({
          data: {
            tenantId,
            shipmentId: child.id,
            productId,
            description: 'Matched external part',
            quantity: 2,
            uom: 'pcs',
            sourceEvidenceJson: {},
          },
        });
        const before = await effects(anchor.po.id);
        for (const command of [
          'registerDispatch',
          'registerReceipt',
        ] as const) {
          await expect(
            movement[command](
              child.id,
              movementCommand(line.id, 'Warehouse'),
              actor,
              randomUUID(),
            ),
          ).rejects.toMatchObject({ status: 404 });
        }
        expect(await effects(anchor.po.id)).toEqual(before);
        expect(
          await prisma.logShipment.findUnique({ where: { id: child.id } }),
        ).toEqual(child);
        expect(
          await prisma.logShipmentLine.findUnique({ where: { id: line.id } }),
        ).toEqual(line);
      }));
    it.each([
      'external_orphan',
      'sourced_orphan',
      'missing_parent',
      'foreign_parent',
    ] as const)(
      'applies landed costs only to shipments with a usable parent: %s',
      async (kind) =>
        scoped(async () => {
          const anchor = await external();
          const template = await legacyShipment(anchor.po, anchor.line.id);
          let parentId: string | null = null;
          if (kind === 'missing_parent' || kind === 'foreign_parent') {
            const parent = await prisma.procPurchaseOrder.create({
              data: poData(
                'external_document',
                null,
                kind === 'foreign_parent' ? foreignTenant : tenantId,
              ),
            });
            parentId = parent.id;
            if (kind === 'missing_parent')
              await prisma.procPurchaseOrder.delete({
                where: { id: parent.id },
              });
          }
          const child = await shipmentCopy(template.row, {
            shipmentNo: 'COST-' + randomUUID(),
            origin:
              kind === 'external_orphan' ? 'external_document' : 'sourced',
            linkedPurchaseOrderJson: parentId
              ? { id: parentId }
              : Prisma.JsonNull,
          });
          await prisma.logShipmentLine.create({
            data: {
              tenantId,
              shipmentId: child.id,
              productId,
              description: 'Actual matched product',
              quantity: 2,
              uom: 'pcs',
              sourceEvidenceJson: {},
            },
          });
          const today = new Date().toISOString().slice(0, 10);
          await prisma.exchangeRate.upsert({
            where: {
              tenantId_fromCurrency_toCurrency_rateDate_source: {
                tenantId,
                fromCurrency: 'EUR',
                toCurrency: 'ILS',
                rateDate: new Date(today),
                source: 'manual',
              },
            },
            create: {
              tenantId,
              fromCurrency: 'EUR',
              toCurrency: 'ILS',
              rateDate: new Date(today),
              source: 'manual',
              rate: '4.00',
            },
            update: {},
          });
          const currencies = new CurrenciesService(prisma, audit, tenant);
          const fx = jest.spyOn(currencies, 'getRateEvidenceForDate'); // call-through, no desired-result stub
          const costs = new LandedCostService(
            prisma,
            tenant,
            currencies,
            audit,
          );
          const input = {
            linkedEntityType: 'shipment' as const,
            linkedEntityId: child.id,
            linkedEntityNo: child.shipmentNo,
            costType: 'freight' as const,
            description: 'Landed cost',
            amount: '10.00',
            currencyCode: 'EUR',
            distributionMethod: 'equal' as const,
          };
          const existing = await prisma.landedCostEntry.create({
            data: { ...input, tenantId, createdBy: actor.login },
          });
          const snapshot = async () => ({
            entries: await prisma.landedCostEntry.findMany({
              where: { tenantId, linkedEntityId: child.id },
              include: { allocations: true },
              orderBy: { id: 'asc' },
            }),
            effects: await effects(anchor.po.id),
          });
          const before = await snapshot();
          const key = randomUUID();
          if (kind === 'sourced_orphan') {
            const created = await costs.addEntry(input, actor, key);
            expect(created).toMatchObject({
              linkedEntityId: child.id,
              amount: '10',
            });
            expect(created.baseAmount).toBe('40');
            await costs.deleteEntry(existing.id, actor, randomUUID());
            expect(
              (
                await prisma.landedCostEntry.findUniqueOrThrow({
                  where: { id: existing.id },
                })
              ).status,
            ).toBe('voided');
            expect(fx).toHaveBeenCalled();
          } else {
            const status = (e: unknown) =>
              (e as { getStatus?: () => number })?.getStatus?.();
            const add = await failureOf(costs.addEntry(input, actor, key));
            const replay = await failureOf(costs.addEntry(input, actor, key));
            const remove = await failureOf(
              costs.deleteEntry(existing.id, actor, randomUUID()),
            );
            expect({
              status: [add, replay, remove].map(status),
              snapshot: await snapshot(),
              providerCalls: fx.mock.calls,
            }).toEqual({
              status: [404, 404, 404],
              snapshot: before,
              providerCalls: [],
            });
          }
          fx.mockRestore();
        }),
    );
    async function documentFixture(
      kind: 'external_orphan' | 'sourced_orphan' | 'external_parent',
    ) {
      const anchor = await external();
      const template = await legacyShipment(anchor.po, anchor.line.id);
      const shipment =
        kind === 'external_parent'
          ? template.row
          : await shipmentCopy(template.row, {
              shipmentNo: 'ORPHAN-DOC-' + randomUUID(),
              origin:
                kind === 'external_orphan' ? 'external_document' : 'sourced',
              linkedPurchaseOrderJson: Prisma.JsonNull,
            });
      const document = await linkedDocument(
        'shipment',
        shipment.id,
        'DOC-' + randomUUID(),
        'Before',
      );
      return {
        anchor,
        shipment,
        document,
        documents: new DocumentsService(prisma, audit, tenant),
      };
    }

    it('refuses updating a document on an external orphan shipment before database, cache or audit effects', async () =>
      scoped(async () => {
        const f = await documentFixture('external_orphan');
        expect(f.shipment.sourcePurchaseOrderId).toBeNull();
        expect(f.shipment.linkedPurchaseOrderJson).toBeNull();
        const snapshot = async () => ({
          document: await prisma.docLinkedDocument.findUnique({
            where: { id: f.document.id },
          }),
          shipment: await prisma.logShipment.findUnique({
            where: { id: f.shipment.id },
          }),
          cache: structuredClone(await f.documents.listDocuments()),
          audits: await prisma.authAuditEvent.findMany({
            where: { tenantId },
            orderBy: { id: 'asc' },
          }),
          effects: await effects(f.anchor.po.id),
        });
        const before = await snapshot();
        const error = await failureOf(
          f.documents.updateDocumentStatus(
            f.document.id,
            documentUpdate,
            actor,
          ),
        );
        expect({
          status: error?.getStatus?.(),
          snapshot: await snapshot(),
        }).toEqual({ status: 404, snapshot: before });
      }));

    it.each(['sourced_orphan', 'external_parent'] as const)(
      'keeps the ordinary document update working for %s',
      async (kind) =>
        scoped(async () => {
          const f = await documentFixture(kind);
          const auditsBefore = await prisma.authAuditEvent.count({
            where: { tenantId },
          });
          const result = await f.documents.updateDocumentStatus(
            f.document.id,
            documentUpdate,
            actor,
          );
          expect(result.document).toMatchObject({
            id: f.document.id,
            status: 'issued',
            title: 'After',
            fileCount: 9,
          });
          expect(
            await prisma.docLinkedDocument.findUnique({
              where: { id: f.document.id },
            }),
          ).toMatchObject({ status: 'issued', title: 'After', fileCount: 9 });
          expect(
            (await f.documents.listDocuments()).find(
              (row) => row.id === f.document.id,
            ),
          ).toEqual(result.document);
          expect(
            await prisma.authAuditEvent.count({ where: { tenantId } }),
          ).toBe(auditsBefore + 1);
        }),
    );
  });
});
