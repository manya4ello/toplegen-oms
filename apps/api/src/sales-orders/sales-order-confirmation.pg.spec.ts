import { randomUUID } from 'node:crypto';
import { Prisma, type SalesOrder } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { SalesOrdersService } from './sales-orders.service';

jest.setTimeout(60_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = testPostgresUrl ? describe : describe.skip;

describePostgres('sales-order commitment PostgreSQL contract', () => {
  const tenantId = `u6-sales-order-pg-${randomUUID()}`;
  const companyId = randomUUID();
  const orderId = randomUUID();
  const lineId = randomUUID();
  const productId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u6-sales-owner@example.test',
    displayName: 'U6 Sales Owner',
    roles: ['sales_manager'],
    permissions: ['sales_order.read', 'sales_order.manage'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let connected = false;
  let originalDraft: SalesOrder;

  function createService(): SalesOrdersService {
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    return new SalesOrdersService(
      prisma,
      {} as never,
      audit,
      { refreshOrderMargins: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      tenantContext as never,
      { notifyOrderStatusChange: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
    );
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;

    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: 'Disposable U6 Customer Ltd',
        displayName: 'Disposable U6 Customer',
      },
    });
    await prisma.catalogProduct.create({
      data: {
        id: productId,
        tenantId,
        internalCode: `U6-PG-${productId}`,
        defaultName: 'Disposable U6 product',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
      },
    });
    await prisma.salesOrder.create({
      data: {
        id: orderId,
        tenantId,
        orderNo: `SO-U6-PG-${orderId}`,
        status: 'draft',
        companyId,
        customerCompanyName: 'Disposable U6 Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 250.00',
        promisedDate: '2099-08-15',
        linkedQuotationNo: '',
        linkedQuotationId: null,
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        balanceSummary: 'No customer payment recorded yet.',
        nextAction: 'Confirm order.',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'PO-U6-PG-001',
        approvalContextJson: {
          decision: 'approved',
          reason: 'Disposable PostgreSQL commitment proof',
          approvedByUserId: actor.id,
          approvedByName: actor.displayName,
        },
        commitmentSnapshotJson: {
          currencyCode: 'USD',
          totalAmount: 'USD 250.00',
          paymentTerms: 'Net 30',
          incoterm: 'EXW',
        },
        linesJson: [
          {
            id: lineId,
            productId,
            requestedText: 'Disposable U6 committed line',
            productName: 'Disposable U6 product',
            quantity: 2,
            uom: 'pcs',
            unitPrice: 'USD 125.00',
            lineTotal: 'USD 250.00',
            reservedQty: 0,
            procuredQty: 0,
            shippedQty: 0,
            deliveredQty: 0,
            openQty: 2,
            backOrderQty: 2,
          },
        ],
        fulfillmentJson: {
          reservedQty: 0,
          procuredQty: 0,
          deliveredQty: 0,
          openQty: 2,
        },
        linkedQuotationJson: null,
        linkedShipmentsJson: [],
        timelineJson: [],
      },
    });
  });

  async function freshDraft(): Promise<string> {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...base } = originalDraft;
    const id = randomUUID();
    await prisma.salesOrder.create({ data: {
      ...base, id, orderNo: 'SO-U5-CAS-' + id, sourceReference: 'U5-' + id,
      approvalContextJson: base.approvalContextJson as Prisma.InputJsonValue,
      commitmentSnapshotJson: base.commitmentSnapshotJson as Prisma.InputJsonValue,
      linesJson: base.linesJson as Prisma.InputJsonValue,
      fulfillmentJson: base.fulfillmentJson as Prisma.InputJsonValue,
      linkedQuotationJson: Prisma.JsonNull,
      linkedShipmentsJson: base.linkedShipmentsJson as Prisma.InputJsonValue,
      timelineJson: base.timelineJson as Prisma.InputJsonValue,
      participantsJson: Prisma.DbNull, historicalFactsJson: Prisma.DbNull,
      lockedPricesJson: Prisma.DbNull,
    } });
    return id;
  }

  function latch() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, release };
  }

  afterAll(async () => {
    if (connected) {
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.task.deleteMany({ where: { tenantId } });
      await prisma.finBalanceDiscrepancy.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEvent.deleteMany({ where: { tenantId } });
      await prisma.finBalanceOperation.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEntry.deleteMany({ where: { tenantId } });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
      await prisma.catalogProduct.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.$disconnect();
      connected = false;
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  beforeAll(async () => { originalDraft = await prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId } }); });

  it('confirms once under concurrency and creates one complete commitment projection', async () => {
    const service = createService();

    const confirmations = await Promise.all([
      service.confirmOrder(orderId, actor),
      service.confirmOrder(orderId, actor),
    ]);

    expect(confirmations).toHaveLength(2);
    expect(confirmations.every((item) => item.order.status === 'confirmed')).toBe(true);

    const [persistedOrder, demands, receivables, tasks, auditEvents] =
      await Promise.all([
        prisma.salesOrder.findUniqueOrThrow({ where: { id: orderId } }),
        prisma.procDemandGroup.findMany({
          where: { tenantId, sourceSalesOrderId: orderId },
          include: { items: true },
        }),
        prisma.finBalanceEntry.findMany({
          where: { tenantId, sourceSalesOrderId: orderId },
        }),
        prisma.task.findMany({
          where: { tenantId, sourceType: 'sales_order', sourceId: orderId },
          include: { events: true },
        }),
        prisma.authAuditEvent.findMany({
          where: {
            tenantId,
            entityId: orderId,
            action: 'sales_order.confirmed',
          },
        }),
      ]);

    expect(persistedOrder).toMatchObject({
      status: 'confirmed',
      responsibleUserId: actor.id,
      confirmedByUserId: actor.id,
    });
    expect(persistedOrder.confirmedAt).toBeInstanceOf(Date);
    expect(persistedOrder.pricesLockedAt).toBeInstanceOf(Date);
    expect(demands).toHaveLength(1);
    expect(demands[0].sourceSalesOrderNoSnapshot).toBe(persistedOrder.orderNo);
    expect(demands[0].items).toHaveLength(1);
    expect(demands[0].items[0]).toMatchObject({
      productId,
      sourceType: 'sales_order_line',
      sourceId: lineId,
      description: 'Disposable U6 product',
    });
    expect(demands[0].items[0].needQty.toString()).toBe('2');
    expect(receivables).toHaveLength(1);
    expect(receivables[0]).toMatchObject({
      companyId,
      kind: 'receivable',
      referenceType: 'sales_order',
      referenceNo: persistedOrder.orderNo,
      currencyCode: 'USD',
      amount: '250.00',
      status: 'current',
    });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      assigneeId: actor.id,
      processKey: 'sales_order_fulfilment',
      responsibleRoleCode: 'sales_manager',
      controlVersion: 1,
    });
    expect(tasks[0].events).toHaveLength(1);
    expect(auditEvents).toHaveLength(1);
  });

  it('ordinary warm list and workspace read committed state without action recovery', async () => {
    const id = await freshDraft();
    const service = createService();
    await service.listSalesOrders();
    await service.getSalesOrderWorkspace(id);
    await prisma.salesOrder.update({ where: { id }, data: { promisedDate: '2099-10-20', totalAmount: 'USD 375.00' } });
    expect((await service.listSalesOrders()).find(row => row.id === id)).toMatchObject({ promisedDate: '2099-10-20', totalAmount: 'USD 375.00' });
    expect((await service.getSalesOrderWorkspace(id)).order.totalAmount).toBe('USD 375.00');
    expect((await createService().getSalesOrderWorkspace(id)).order.totalAmount).toBe('USD 375.00');
    const failure = jest.spyOn(prisma.salesOrder, 'findMany').mockRejectedValueOnce(new Error('read unavailable'));
    await expect(service.listSalesOrders()).rejects.toThrow('read unavailable');
    failure.mockRestore();
  });

  it.each(['date', 'cancel'] as const)('rejects a stale %s candidate without erasing newer lines or reporting success', async kind => {
    const id = await freshDraft();
    const service = createService();
    const captured = latch(); const resume = latch();
    const nativeWrite = (service as any).writeSalesOrder.bind(service);
    const write = jest.spyOn(service as any, 'writeSalesOrder').mockImplementation(async (candidate: unknown) => {
      captured.release(); await resume.promise; return nativeWrite(candidate);
    });
    const pending = kind === 'date'
      ? service.updatePromisedDate(id, { promisedDate: '2099-11-30' }, actor)
      : service.cancelOrder(id, actor);
    const rejected = expect(pending).rejects.toThrow('Sales order changed');
    await captured.promise;
    try {
      const row = await prisma.salesOrder.findUniqueOrThrow({ where: { id } });
      const lines = row.linesJson as Prisma.JsonArray;
      await prisma.salesOrder.update({ where: { id }, data: {
        linesJson: [...lines, { ...(lines[0] as Prisma.JsonObject), id: randomUUID() }] as Prisma.InputJsonValue,
        totalAmount: 'USD 500.00', updatedAt: row.updatedAt, // hash catches even a same-timestamp replacement
      } });
    } finally { resume.release(); }
    await rejected;
    write.mockRestore();
    const workspace = await service.getSalesOrderWorkspace(id);
    expect(workspace.lines).toHaveLength(2);
    expect(workspace.order.status).toBe('draft');
    expect(workspace.order.promisedDate).toBe(originalDraft.promisedDate);
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: id } })).toBe(0);
  });

  it('propagates a failed date write and leaves ordinary reads unchanged', async () => {
    const id = await freshDraft(); const service = createService();
    await service.getSalesOrderWorkspace(id);
    const fail = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('write unavailable'));
    await expect(service.updatePromisedDate(id, { promisedDate: '2099-11-30' }, actor)).rejects.toThrow('write unavailable');
    fail.mockRestore();
    expect((await service.getSalesOrderWorkspace(id)).order.promisedDate).toBe(originalDraft.promisedDate);
  });

  it('confirms the full aggregate committed while confirmation waited on the order lock', async () => {
    const id = await freshDraft(); const service = createService();
    const locked = latch(); const read = latch(); const release = latch();
    const nativeRead = (service as any).getSalesOrderRecord.bind(service);
    const readSpy = jest.spyOn(service as any, 'getSalesOrderRecord').mockImplementationOnce(async (key: unknown) => {
      const result = await nativeRead(key); read.release(); return result;
    });
    const additionalId = randomUUID();
    const append = prisma.$transaction(async tx => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${'sales-order-confirm:' + tenantId + ':' + id}, 0::bigint))`);
      locked.release(); await release.promise;
      const row = await tx.salesOrder.findUniqueOrThrow({ where: { id } });
      const lines = row.linesJson as Prisma.JsonArray;
      await tx.salesOrder.update({ where: { id }, data: {
        linesJson: [...lines, { ...(lines[0] as Prisma.JsonObject), id: additionalId }] as Prisma.InputJsonValue,
        totalAmount: 'USD 500.00', fulfillmentJson: { reservedQty: 0, procuredQty: 0, deliveredQty: 0, openQty: 4 },
        commitmentSnapshotJson: { currencyCode: 'USD', totalAmount: 'USD 500.00', paymentTerms: 'Net 30', incoterm: 'EXW' },
      } });
    }, { timeout: 15000 });
    await locked.promise;
    const confirmation = service.confirmOrder(id, actor);
    await read.promise; release.release();
    await append;
    const result = await confirmation;
    readSpy.mockRestore();
    expect(result.lines).toHaveLength(2);
    expect(result.order.totalAmount).toBe('USD 500.00');
    expect(result.order.lockedPricesJson).toHaveLength(2);
    const demand = await prisma.procDemandGroup.findUniqueOrThrow({ where: { sourceSalesOrderId: id }, include: { items: true } });
    expect(demand.items).toHaveLength(2);
    expect(demand.items.some(item => item.sourceId === additionalId)).toBe(true);
    const receivable = await prisma.finBalanceEntry.findUniqueOrThrow({ where: { sourceSalesOrderId: id } });
    expect(receivable.amount).toBe('500.00');
  });

});
