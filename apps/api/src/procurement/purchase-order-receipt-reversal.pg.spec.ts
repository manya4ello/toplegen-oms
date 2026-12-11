import { DirectTradeDraftService } from './direct-trade-draft.service';
import { createHash, randomUUID } from 'node:crypto';
import { ProductsService } from '../products/products.service';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import request from 'supertest';
import * as ExcelJS from 'exceljs';
import { AuthService } from '../auth/auth.service';
import { signToken, verifyToken } from '../auth/auth.token';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { InventoryService } from '../inventory/inventory.service';
import { LogisticsMovementService } from '../logistics/logistics-movement.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { OperationalApiController } from '../public-api/operational-api.controller';
import { QuotationsService } from '../quotations/quotations.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { LogisticsService } from '../logistics/logistics.service';
import { BalancesService } from '../balances/balances.service';
import { ReportsService } from '../reports/reports.service';
import { IdempotencyService } from '../common/idempotency.service';
import { SalesOrderStatusService } from '../public-api/sales-order-status.service';
import { ProcurementController } from './procurement.controller';
import { ProcurementService } from './procurement.service';
import { ProcurementComparisonService } from './comparison.service';
import { ProcurementSourcingService } from './sourcing.service';
import { SupplierInquiryDeliveryService } from './supplier-inquiry-delivery.service';
import { DirectTradeRecordService } from './direct-trade-record.service';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { PurchaseOrderReceiptImportService } from './purchase-order-receipt-import.service';
import { PurchaseOrderReceiptReversalService } from './purchase-order-receipt-reversal.service';
import { createReceiptReversalFixture, cleanupReceiptReversalFixtures } from '../../test/fixtures/purchase-order-receipt-reversal.fixture';
import type { PurchaseOrderReceiptImportHistory, PurchaseOrderReceiptImportPreview, PurchaseOrderReceiptImportResult } from './purchase-order-receipt-import.types';

jest.setTimeout(90_000);
const describePostgres = process.env.U230_RECEIPT_REVERSAL_PG_TESTS === 'true' && process.env.TEST_POSTGRES_URL ? describe : describe.skip;

describePostgres('BUG-230 receipt reversal PostgreSQL HTTP and concurrency contract', () => {
  const tenantId = `bug230-${randomUUID()}`;
  const foreignTenantId = `bug230-foreign-${randomUUID()}`;
  const actor: AuthUser = { id: randomUUID(), tenantId, login: `receipt-${randomUUID()}@example.test`, displayName: 'Disposable Receipt Operator', roles: ['purchaser', `receipt-writer-${randomUUID()}`], permissions: ['purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write', 'tasks.read', 'tasks.write'] };
  const reader: AuthUser = { ...actor, id: randomUUID(), login: `reader-${randomUUID()}@example.test`, roles: [`receipt-reader-${randomUUID()}`], permissions: ['purchase_order.read', 'inventory.read'] };
  const poWriter: AuthUser = { ...reader, id: randomUUID(), login: `po-writer-${randomUUID()}@example.test`, roles: [`receipt-po-writer-${randomUUID()}`], permissions: [...reader.permissions, 'purchase_order.write'] };
  const inventoryWriter: AuthUser = { ...reader, id: randomUUID(), login: `stock-writer-${randomUUID()}@example.test`, roles: [`receipt-stock-writer-${randomUUID()}`], permissions: [...reader.permissions, 'inventory.write'] };
  const noPoRead: AuthUser = { ...reader, id: randomUUID(), login: `no-po-read-${randomUUID()}@example.test`, roles: [`receipt-no-po-read-${randomUUID()}`], permissions: ['inventory.read'] };
  const foreign: AuthUser = { ...actor, id: randomUUID(), tenantId: foreignTenantId, login: `foreign-${randomUUID()}@example.test`, roles: [`receipt-foreign-writer-${randomUUID()}`] };
  const context = new TenantContextService();
  const requestContext = new RequestContextService();
  const originalEnv = { DATABASE_URL: process.env.DATABASE_URL, DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT, AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET };
  const secret = `disposable-test-secret-${randomUUID()}`;
  let base: PrismaService;
  let prisma: PrismaService;
  let inventory: InventoryService;
  let audit: AuditService;
  let importer: PurchaseOrderReceiptImportService;
  let reversal: PurchaseOrderReceiptReversalService;
  let commitment: PurchaseOrderCommitmentService;
  let procurement: ProcurementService;
  let logistics: LogisticsMovementService;
  let app: INestApplication;
  // The blob port double retains independent byte copies and removes them
  // if the importer deletes an attachment. Domain rows, reads and writes stay real.
  const workbookBlobs = new Map<string, Buffer>();
  const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const inTenant = <T>(fn: () => T) => context.run(tenantId, fn);

  beforeAll(async () => {
    if (process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Receipt PG contract requires TENANT_GUARD_GLOBAL=true');
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.AUTH_SESSION_SECRET = secret;
    base = new PrismaService(context);
    await base.connectIfConfigured();
    prisma = wrapPrismaServiceWithTenantGuard(base);
    audit = new AuditService(prisma, context, requestContext);
    const tasks = new TasksService(prisma, context, audit, { createHandoff: jest.fn(), cancelPendingForEntity: jest.fn() } as never);
    commitment = new PurchaseOrderCommitmentService(prisma, context, audit, tasks, { createAlert: jest.fn() } as never);
    inventory = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    logistics = new LogisticsMovementService(prisma, context, audit, tasks, { createAlert: jest.fn() } as never, inventory);
    importer = new PurchaseOrderReceiptImportService(prisma, context, {
      uploadBinary: async (input: { entityId: string; entityLabel: string }, file: Express.Multer.File) => {
        const attachment = await prisma.attachment.create({ data: { tenantId: context.getTenantId(), id: randomUUID(), entityType: 'purchase_order', entityId: input.entityId, entityLabel: input.entityLabel, fileName: file.originalname, fileSize: file.size, mimeType: file.mimetype, uploadedBy: actor.displayName, uploadedByUserId: actor.id } });
        await audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'attachment.uploaded', entityType: 'purchase_order', entityId: input.entityId, entityLabel: input.entityLabel, detail: { attachmentId: attachment.id } }, randomUUID(), prisma);
        workbookBlobs.set(attachment.id, Buffer.from(file.buffer));
        return attachment;
      },
      deleteAttachment: async (id: string) => { const deleted = await prisma.attachment.delete({ where: { id } }); workbookBlobs.delete(id); return deleted; },
    } as never, audit, inventory);
    reversal = new PurchaseOrderReceiptReversalService(prisma, context, audit, inventory);
    procurement = new ProcurementService({} as never, prisma, audit, {} as never, context, {} as never, {} as never);
    for (const user of [actor, reader, poWriter, inventoryWriter, noPoRead, foreign]) {
      await base.authRole.create({ data: { code: user.roles.at(-1)!, tenantId: user.tenantId, displayName: 'Disposable receipt role', description: 'Synthetic PG permission fixture', permissionsJson: user.permissions, isSystem: false } });
      await base.authUser.create({ data: { id: user.id, tenantId: user.tenantId, login: user.login, email: user.login, displayName: user.displayName, rolesJson: user.roles, permissionsJson: user.permissions } });
    }
    const auth = new AuthService(prisma, audit, {} as never, context, {} as never, {} as never, undefined, new DeploymentProfileService({ NODE_ENV: 'test', DEPLOYMENT_PROFILE: 'legacy_saas' }));
    await auth.reloadFromDb();
    const module = await Test.createTestingModule({ controllers: [ProcurementController, OperationalApiController], providers: [
      { provide: AuthService, useValue: { authenticateBearerToken: auth.authenticateBearerToken.bind(auth) } },
      { provide: RequestContextService, useValue: requestContext },
      // Bind the real tenant cache port, omitting only its unrelated startup demo
      // seeding hook. No workspace/list response or invalidation is mocked.
      { provide: ProcurementService, useValue: {
        listPurchaseOrders: procurement.listPurchaseOrders.bind(procurement),
        invalidateCurrentTenantBucket: procurement.invalidateCurrentTenantBucket.bind(procurement),
      } },
      { provide: DirectTradeDraftService, useValue: {} },
      { provide: ProcurementComparisonService, useValue: {} },
      { provide: ProcurementSourcingService, useValue: {} },
      { provide: SupplierInquiryDeliveryService, useValue: {} },
      { provide: DirectTradeRecordService, useValue: {} },
      { provide: PurchaseOrderCommitmentService, useValue: commitment },
      { provide: PurchaseOrderReceiptImportService, useValue: importer },
      { provide: PurchaseOrderReceiptReversalService, useValue: reversal },
      { provide: TasksService, useValue: tasks },
      ...[QuotationsService, SalesOrdersService, LogisticsService, BalancesService, ReportsService, IdempotencyService, SalesOrderStatusService].map((provide) => ({ provide, useValue: {} })),
    ] }).compile();
    app = module.createNestApplication();
    app.use((req: { headers: { authorization?: string } }, _res: unknown, next: () => void) => {
      let requestTenant = tenantId;
      try { requestTenant = verifyToken(req.headers.authorization?.slice(7) ?? '', secret).tenantId; } catch { /* The actual AuthGuard rejects invalid tokens. */ }
      context.run(requestTenant, () => requestContext.run({ requestId: randomUUID() }, next));
    });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (base?.connectionEnabled) {
      await cleanupReceiptReversalFixtures(base, tenantId);
      await cleanupReceiptReversalFixtures(base, foreignTenantId);
      await base.$disconnect();
    }
    for (const [key, value] of Object.entries(originalEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });

  const token = (user = actor) => `Bearer ${signToken(user, secret)}`;
  const route = (poId: string, importId: string) => `/purchase-orders/${poId}/receipt-imports/${importId}/reverse`;
  it('routes the new retained-evidence model through the actual global tenant guard', async () => {
    const f = await fixture(); const applied = await apply(f);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(f.purchaseOrderId)).expect(201);
    const count = await inTenant(async () => await prisma.procPurchaseOrderReceiptReversal.count());
    const injection = prisma.lastGuardInjection;
    expect(count).toBeGreaterThan(0);
    expect(count).toBe(await base.procPurchaseOrderReceiptReversal.count({ where: { tenantId } }));
    expect(injection).toEqual({ model: 'ProcPurchaseOrderReceiptReversal', operation: 'count', tenantId });
    expect(await context.run(foreignTenantId, async () => await prisma.procPurchaseOrderReceiptReversal.count())).toBe(0);
  });
  async function history(poId: string): Promise<PurchaseOrderReceiptImportHistory> {
    const response = await request(app.getHttpServer()).get(`/purchase-orders/${poId}/receipt-imports`).set('Authorization', token()).expect(200);
    return response.body;
  }
  async function fixture(entries?: Parameters<typeof createReceiptReversalFixture>[2]) {
    return inTenant(async () => {
      const result = await createReceiptReversalFixture(prisma, actor, entries);
      await commitment.send(result.purchaseOrderId, { expectedRevision: 1, channel: 'email', counterparty: 'synthetic-supplier@example.test', occurredAt: new Date().toISOString(), externalRef: `synthetic-send-${randomUUID()}`, note: 'Disposable test evidence' }, actor, randomUUID());
      // Direct disposable setup precedes the HTTP proof; discard any bucket
      // left by another scenario before warming this order's pre-action state.
      procurement.invalidateCurrentTenantBucket();
      return result;
    });
  }
  async function prepareReceipt(f: Awaited<ReturnType<typeof fixture>>, quantities = ['1'], identities = [{ serial: `SER-${randomUUID()}`, batch: `LOT-${randomUUID()}` }], conditions?: string[]) {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Receipt');
    sheet.addRow(['SKU', 'Quantity', 'Serial', 'Batch', ...(conditions ? ['Condition'] : [])]);
    quantities.forEach((quantity, index) => sheet.addRow([f.lines[Math.min(index, f.lines.length - 1)]!.sku, quantity, identities[index]?.serial ?? '', identities[index]?.batch ?? '', ...(conditions ? [conditions[index]] : [])]));
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const file: Express.Multer.File = { fieldname: 'file', originalname: `synthetic-${randomUUID()}.xlsx`, encoding: '7bit', mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: buffer.length, buffer, destination: '', filename: '', path: '', stream: null as never };
    const mapping = { supplierCode: null, internalSku: 'A', quantity: 'B', serialNumber: 'C', batchNumber: 'D', headerRow: 1, dataStartRow: 2 };
    const response = await request(app.getHttpServer()).post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/preview`).set('Authorization', token()).set('Idempotency-Key', randomUUID()).field('mappingJson', JSON.stringify(mapping)).attach('file', file.buffer, { filename: file.originalname, contentType: file.mimetype }).expect(201);
    const preview = response.body as PurchaseOrderReceiptImportPreview;
    const body = { previewHash: preview.previewHash, acknowledgeExcludedRows: false, location: 'Synthetic warehouse' };
    return { preview, file, mapping, body };
  }
  async function apply(f: Awaited<ReturnType<typeof fixture>>, quantities?: string[], identities?: Array<{ serial: string; batch: string }>) {
    const prepared = await prepareReceipt(f, quantities, identities);
    const response = await request(app.getHttpServer()).post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/${prepared.preview.importId}/confirm`).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(prepared.body).expect(201);
    const result = response.body as PurchaseOrderReceiptImportResult;
    return { ...prepared, result };
  }
  async function bodyFor(poId: string) { const current = await history(poId); return { reason: 'Wrong synthetic workbook', expectedRevision: current.revision, expectedStateToken: current.stateToken }; }
  async function snapshot(poId: string) { return { po: await base.procPurchaseOrder.findFirst({ where: { id: poId }, include: { lines: true } }), movements: await base.logInventoryMovement.findMany({ where: { tenantId, purchaseOrderId: poId }, orderBy: { movementNo: 'asc' } }), reversals: await base.procPurchaseOrderReceiptReversal.findMany({ where: { tenantId, sourceImport: { purchaseOrderId: poId } } }), operations: await base.procPurchaseOrderOperation.findMany({ where: { tenantId, purchaseOrderId: poId }, orderBy: { createdAt: 'asc' } }), audits: await base.authAuditEvent.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }), tasks: await base.task.findMany({ where: { tenantId, sourceType: 'purchase_order', sourceId: poId }, orderBy: { id: 'asc' } }), taskEvents: await base.taskEvent.findMany({ where: { tenantId, task: { sourceType: 'purchase_order', sourceId: poId } }, orderBy: { id: 'asc' } }), imports: await base.procPurchaseOrderReceiptImport.findMany({ where: { tenantId, purchaseOrderId: poId }, orderBy: { id: 'asc' } }), attachments: await base.attachment.findMany({ where: { tenantId, entityType: 'purchase_order', entityId: poId }, orderBy: { id: 'asc' } }) }; }

  it('posts mixed conditions for one lot and reverses each original bucket', async () => {
    const f = await fixture([{quantity:'4', tracksBatch:true}]);
    const ids = [{serial:'',batch:'LOT-MIX'},{serial:'',batch:'LOT-MIX'}];
    const invalid = await prepareReceipt(f, ['1'], ids, ['unknown']);
    expect(invalid.preview.rows[0]).toMatchObject({status:'invalid'});
    const p = await prepareReceipt(f, ['1','3'], ids, ['OK','Damaged']);
    expect(p.preview.rows.map(row => [row.status,row.condition])).toEqual([['matched','OK'],['matched','Damaged']]);
    await request(app.getHttpServer()).post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/${p.preview.importId}/confirm`).set('Authorization',token()).set('Idempotency-Key',randomUUID()).send(p.body).expect(201);
    const posted = await base.logInventoryMovement.findMany({where:{tenantId,purchaseOrderId:f.purchaseOrderId},orderBy:{movementNo:'asc'}});
    expect(posted.map(m=>[m.toBucket,m.quantity.toString(),m.batchNumber])).toEqual([['main_warehouse_on_hand','1','LOT-MIX'],['quarantine','3','LOT-MIX']]);
    const body = await bodyFor(f.purchaseOrderId);
    const result = await inTenant(()=>reversal.reverse(f.purchaseOrderId,p.preview.importId,body,actor,randomUUID()));
    expect(result.stock).toEqual([expect.objectContaining({onHandQuantity:'0',availableQuantity:'0',quarantineQuantity:'0',batchNumber:'LOT-MIX'})]);
    expect(result.purchaseOrder.lines[0]?.receivedQuantity).toBe('0');
  });

  it('reads live product stock and open orders under separate permissions', async () => {
    const f = await fixture([{ quantity: '4', tracksBatch: true }]);
    const id = f.lines[0]!.productId;
    const catalog = new ProductsService(prisma, audit, context);
    const read = (permissions: AuthUser['permissions']) => inTenant(() => catalog.getProductWorkspace(id, { ...actor, permissions }));
    await base.catalogProduct.update({ where: { id }, data: { availabilityJson: { onHand: 99 }, procurementContextJson: { openPurchaseOrders: 99 } } });
    const permitted: AuthUser['permissions'] = ['products.read', 'inventory.read', 'purchase_order.read'];
    expect(await read(permitted)).toMatchObject({ availability: { onHand: 0, identities: [] }, procurementContext: { openPurchaseOrders: 1 } });
    const p = await prepareReceipt(f, ['4'], [{ serial: '', batch: 'LOT-Q' }], ['Damaged']);
    await request(app.getHttpServer()).post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/${p.preview.importId}/confirm`).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(p.body).expect(201);
    expect(await read(permitted)).toMatchObject({ availability: { onHand: 0, available: 0, quarantine: 4, identities: [{ batchNumber: 'LOT-Q', quarantine: 4 }] }, procurementContext: { openPurchaseOrders: 0 } });
    expect(await read(['products.read'])).toMatchObject({ availability: { onHand: null, identities: null }, procurementContext: { openPurchaseOrders: null } });
    expect(await read(['products.read', 'inventory.read'])).toMatchObject({ availability: { quarantine: 4 }, procurementContext: { openPurchaseOrders: null } });
  });

  const inspector: AuthUser = { ...actor, permissions: [...actor.permissions, 'inventory.dispose_quarantine'] };

  it('freezes the server inspection rule per preview and keeps strict receipt stock held across policy changes', async () => {
    const previous = process.env.PO_RECEIPT_INSPECTION_REQUIRED;
    const f = await fixture([{quantity: '5', tracksBatch: true}]);
    try {
      process.env.PO_RECEIPT_INSPECTION_REQUIRED = 'false';
      const old = await prepareReceipt(f, ['1'], [{serial: '', batch: 'POLICY'}]);
      expect(old.preview.rows[0]?.condition).toBe('OK');
      process.env.PO_RECEIPT_INSPECTION_REQUIRED = 'true';
      const confirm = (prepared: typeof old, status: number) => request(app.getHttpServer())
        .post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/${prepared.preview.importId}/confirm`)
        .set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(prepared.body).expect(status);
      expect((await confirm(old, 409)).body.code).toBe('PO_RECEIPT_INSPECTION_CHANGED');
      const missingColumn = await prepareReceipt(f, ['1'], [{serial: '', batch: 'POLICY'}]);
      expect(missingColumn.preview.rows[0]).toMatchObject({condition: 'PendingInspection', status: 'matched'});
      const ids = Array.from({length: 3}, () => ({ serial: '', batch: 'POLICY' }));
      const strict = await prepareReceipt(f, ['1','1','1'], ids, ['', 'OK', 'Damaged']);
      expect(strict.preview.mapping.inspectionRequired).toBe(true);
      expect(strict.preview.rows.map(row => row.condition)).toEqual(['PendingInspection', 'OK', 'Damaged']);
      const posted = (await confirm(strict, 201)).body as PurchaseOrderReceiptImportResult;
      expect(posted.appliedRows).toBe(3);
      const rows = await base.logInventoryMovement.findMany({where: {tenantId, id: {in: posted.movementIds}}});
      expect(rows.map(row => row.toBucket)).toEqual(['quarantine','quarantine','quarantine']);
      process.env.PO_RECEIPT_INSPECTION_REQUIRED = 'false';
      expect((await confirm(strict, 201)).body.movementIds).toEqual(posted.movementIds);
      const body = await bodyFor(f.purchaseOrderId);
      const reversed = await inTenant(() => reversal.reverse(f.purchaseOrderId, strict.preview.importId, body, actor, randomUUID()));
      expect(reversed.stock[0]?.quarantineQuantity).toBe('0');
    } finally {
      if (previous === undefined) delete process.env.PO_RECEIPT_INSPECTION_REQUIRED;
      else process.env.PO_RECEIPT_INSPECTION_REQUIRED = previous;
    }
  });

  async function damagedReceipt() {
    const f = await fixture([{ quantity: '2', tracksBatch: true }]);
    const batchNumber = 'INSPECTION-LOT';
    const p = await prepareReceipt(f, ['2'], [{ serial: '', batch: batchNumber }], ['Damaged']);
    const applied = await request(app.getHttpServer()).post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/${p.preview.importId}/confirm`)
      .set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(p.body).expect(201);
    return { f, batchNumber, sourceId: (applied.body as PurchaseOrderReceiptImportResult).movementIds[0]!, importId: p.preview.importId };
  }

  it('only releases the inspected row, preserves the rest of the lot and rejects an Excel reversal after partial release', async () => {
    const { f, batchNumber, sourceId, importId } = await damagedReceipt();
    const productId = f.lines[0]!.productId;
    const other = await inTenant(() => inventory.createClaimMovement({
      claimId: randomUUID(), claimNo: 'SYNTHETIC-CLAIM', claimItemId: randomUUID(), productId,
      productName: 'Synthetic component', quantity: 2, uomCode: 'pcs', batchNumber,
      eventType: 'return_from_customer', actorName: actor.displayName,
    }));
    const release = { operationId: randomUUID(), decision: 'release' as const, quantity: 1, reason: 'Inspected one unit' };
    expect(await freshStock(productId)).toMatchObject({ onHandQty: 0, availableQty: 0 });
    await expect(inTenant(() => inventory.disposeQuarantine(sourceId, release, actor))).rejects.toMatchObject({ status: 403 });
    const [first, retry] = await inTenant(() => Promise.all([
      inventory.disposeQuarantine(sourceId, release, inspector), inventory.disposeQuarantine(sourceId, release, inspector),
    ]));
    expect(retry).toEqual(first);
    expect(await freshStock(productId)).toMatchObject({ onHandQty: 1, availableQty: 1 });
    const order = await customerOrder(f, 2);
    const beforeMovements = await base.logInventoryMovement.count({ where: { tenantId, productId } });
    await expect(inTenant(() => logistics.allocateInventory({
      salesOrderId: order.id, salesOrderLineId: order.lineId, productId,
      quantity: 2, uom: 'pcs', batchNumber,
    }, actor, randomUUID()))).rejects.toThrow(/Insufficient free stock.*available 1/);
    expect(await base.logInventoryAllocation.count({ where: { tenantId, salesOrderId: order.id } })).toBe(0);
    expect(await base.logInventoryMovement.count({ where: { tenantId, productId } })).toBe(beforeMovements);
    await expect(inTenant(() => inventory.disposeQuarantine(sourceId, { ...release, decision: 'write_off' }, inspector)))
      .rejects.toMatchObject({ response: { code: 'QUARANTINE_OPERATION_CONFLICT' } });
    await expect(inTenant(() => inventory.disposeQuarantine(sourceId, { ...release, quantity: 2, operationId: randomUUID() }, inspector)))
      .rejects.toMatchObject({ response: { code: 'QUARANTINE_QUANTITY_UNAVAILABLE' } });
    expect((await inTenant(() => inventory.getMovementWorkspace(sourceId))).quarantineDisposition?.remainingQuantity).toBe(1);
    expect((await inTenant(() => inventory.getMovementWorkspace(other.id))).quarantineDisposition?.remainingQuantity).toBe(2);
    const body = await bodyFor(f.purchaseOrderId);
    await expect(inTenant(() => reversal.reverse(f.purchaseOrderId, importId, body, actor, randomUUID())))
      .rejects.toMatchObject({ response: { code: 'PO_RECEIPT_STOCK_UNAVAILABLE' } });
    expect(await base.logInventoryMovement.count({ where: { tenantId, sourceMovementId: sourceId } })).toBe(1);
  });

  it('blocks release when a legacy quarantine debit could belong to this lot', async () => {
    const f = await fixture([{ quantity: '4', tracksBatch: true }]);
    const receipt = await prepareReceipt(f, ['2', '2'], [{ serial: '', batch: 'INSPECTION-LOT' },
      { serial: '', batch: 'OTHER-EXCEL-LOT' }], ['Damaged', 'Damaged']);
    const applied = await request(app.getHttpServer()).post(`/purchase-orders/${f.purchaseOrderId}/receipt-imports/${receipt.preview.importId}/confirm`)
      .set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(receipt.body).expect(201);
    const [sourceId, otherExcelId] = (applied.body as PurchaseOrderReceiptImportResult).movementIds as [string, string];
    const source = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: sourceId } });
    const debit = await base.logInventoryMovement.create({ data: {
      tenantId, movementNo: 'SYN-' + randomUUID(), movementType: 'purchase_order_receipt_import_reversal',
      productId: source.productId, productName: source.productName, uom: source.uom, quantity: 1,
      batchNumber: 'DIFFERENT-LOT', fromBucket: 'quarantine', toBucket: 'receipt_reversed',
      referenceLabel: 'Synthetic historical reversal', note: 'Legacy compensation', actor: actor.displayName, inventoryEffect: 'Quarantine decreased',
      productBalanceJson: {}, timelineJson: [], effectiveAt: new Date(),
    } });
    const workspace = () => inTenant(() => inventory.getMovementWorkspace(sourceId));
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(2);
    await base.logInventoryMovement.update({ where: { id: debit.id }, data: { batchNumber: null } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    const release = { operationId: randomUUID(), decision: 'release' as const, quantity: 1, reason: 'Inspection complete' };
    await expect(inTenant(() => inventory.disposeQuarantine(sourceId, release, inspector)))
      .rejects.toMatchObject({ response: { code: 'QUARANTINE_QUANTITY_UNAVAILABLE' } });
    expect(await base.logInventoryMovement.count({ where: { tenantId, sourceMovementId: sourceId } })).toBe(0);
    await base.logInventoryMovement.update({ where: { id: debit.id },
      data: { linkedPurchaseOrderJson: { originalMovementId: randomUUID() } } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    const other = await inTenant(() => inventory.createClaimMovement({
      claimId: randomUUID(), claimNo: 'SYN-OTHER', claimItemId: randomUUID(), productId: source.productId,
      productName: source.productName, quantity: 1, uomCode: source.uom, batchNumber: 'OTHER-LOT',
      eventType: 'return_from_customer', actorName: actor.displayName,
    }));
    await base.logInventoryMovement.update({ where: { id: debit.id },
      data: { linkedPurchaseOrderJson: { originalMovementId: other.id } } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    expect((await inTenant(() => inventory.getMovementWorkspace(other.id))).quarantineDisposition?.remainingQuantity).toBe(0);

    const link = { id: f.purchaseOrderId, importId: receipt.preview.importId };
    await base.logInventoryMovement.update({ where: { id: debit.id },
      data: { linkedPurchaseOrderJson: { ...link, id: randomUUID(), originalMovementId: otherExcelId } } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    await base.logInventoryMovement.update({ where: { id: debit.id },
      data: { linkedPurchaseOrderJson: { ...link, originalMovementId: otherExcelId.toUpperCase() } } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(2);
    await base.logInventoryMovement.update({ where: { id: debit.id }, data: { quantity: 3 } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    await expect(inTenant(() => inventory.disposeQuarantine(sourceId, release, inspector)))
      .rejects.toMatchObject({ response: { code: 'QUARANTINE_QUANTITY_UNAVAILABLE' } });
    await base.logInventoryMovement.update({ where: { id: debit.id }, data: { quantity: 1 } });
    const repeat = await base.logInventoryMovement.create({ data: {
      ...debit, id: randomUUID(), movementNo: 'SYN-' + randomUUID(), batchNumber: null, quantity: 2,
      linkedPurchaseOrderJson: { ...link, originalMovementId: otherExcelId },
      linkedShipmentJson: Prisma.JsonNull, linkedSalesOrderJson: Prisma.JsonNull,
      productBalanceJson: {}, timelineJson: [],
    } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    // The linked disposition names the other lot's batch, so it is outside the first lot's balance query.
    await base.logInventoryMovement.update({ where: { id: repeat.id }, data: {
      movementType: 'quarantine_write_off', sourceMovementId: otherExcelId, batchNumber: 'OTHER-EXCEL-LOT',
      toBucket: 'written_off', linkedPurchaseOrderJson: Prisma.JsonNull,
    } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    await base.logInventoryMovement.delete({ where: { id: repeat.id } });

    // A legacy Excel reversal can still identify its own receipt without a batch if the import matches.
    await base.logInventoryMovement.update({ where: { id: debit.id },
      data: { linkedPurchaseOrderJson: { ...link, importId: randomUUID(), originalMovementId: sourceId } } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
    await base.logInventoryMovement.update({ where: { id: debit.id },
      data: { linkedPurchaseOrderJson: { ...link, originalMovementId: sourceId } } });
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(1);
    await inTenant(() => inventory.disposeQuarantine(sourceId, release, inspector));
    expect((await workspace()).quarantineDisposition?.remainingQuantity).toBe(0);
  });

  it('serializes Excel reversal and inspection, and an audit failure rolls inspection back', async () => {
    const { f, sourceId, importId } = await damagedReceipt();
    const decision = { operationId: randomUUID(), decision: 'write_off' as const, quantity: 1, reason: 'Damaged sample' };
    const fail = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('Synthetic audit failure'));
    try {
      await expect(inTenant(() => inventory.disposeQuarantine(sourceId, decision, inspector))).rejects.toThrow('Synthetic audit failure');
    } finally { fail.mockRestore(); }
    expect(await base.logInventoryMovement.count({ where: { tenantId, sourceMovementId: sourceId } })).toBe(0);
    const body = await bodyFor(f.purchaseOrderId);
    const results = await inTenant(() => Promise.allSettled([
      inventory.disposeQuarantine(sourceId, decision, inspector),
      reversal.reverse(f.purchaseOrderId, importId, body, actor, randomUUID()),
    ]));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const remaining = (await inTenant(() => inventory.getMovementWorkspace(sourceId))).quarantineDisposition?.remainingQuantity;
    expect(remaining).toBe(results[0].status === 'fulfilled' ? 1 : 0);
  });

  const detailPaths = (poId: string) => [`/purchase-orders/${poId}/workspace`, `/api/v1/purchase-orders/${poId}`];
  async function details(poId: string) {
    const responses = await Promise.all(detailPaths(poId).map((path) => request(app.getHttpServer()).get(path).set('Authorization', token(reader)).expect(200)));
    expect(responses[1]!.body).toEqual(responses[0]!.body);
    return responses[0]!.body;
  }
  async function cachedPo(poId: string) {
    const cached = (await inTenant(() => procurement.listPurchaseOrders())).find((po) => po.id === poId);
    expect(cached).toBeDefined();
    return cached!;
  }
  async function expectCurrent(poId: string, status: string, receivedQty: number, taskStatus: string) {
    const durable = await base.procPurchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { lines: true } });
    const workspace = await details(poId);
    expect(workspace.purchaseOrder).toMatchObject({ id: poId, status, revision: durable.revision });
    expect(workspace.lines).toEqual(expect.arrayContaining(durable.lines.map((line) => expect.objectContaining({ id: line.id, productId: line.productId, quantity: line.quantity.toNumber(), receivedQty }))));
    expect(durable.lines.every((line) => line.receivedQty.toNumber() === receivedQty)).toBe(true);
    expect(workspace.controlledWork).toMatchObject({ status: taskStatus });
    expect(await cachedPo(poId)).toMatchObject({ status, revision: durable.revision });
    return workspace;
  }
  async function freshStock(productId: string) {
    const fresh = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    const balance = (await inTenant(() => fresh.getInventoryWorkspace())).balances.find((row) => row.productId === productId);
    return { onHandQty: balance?.onHandQty ?? 0, availableQty: balance?.availableQty ?? 0 };
  }

  it('characterizes tenant-owned internal/public detail, unsupported plain route and denied reads without durable writes', async () => {
    const f = await fixture();
    const before = await snapshot(f.purchaseOrderId);
    const cacheBefore = structuredClone(await cachedPo(f.purchaseOrderId));
    const workspace = await expectCurrent(f.purchaseOrderId, 'sent', 0, 'waiting');
    expect(workspace.purchaseOrder.poNo).toBe(f.poNo);
    expect(workspace.controlledWork.id).toBe(before.tasks[0]!.id);
    for (const path of detailPaths(f.purchaseOrderId)) {
      await request(app.getHttpServer()).get(path).expect(401);
      await request(app.getHttpServer()).get(path).set('Authorization', token(noPoRead)).expect(403);
      await request(app.getHttpServer()).get(path).set('Authorization', token(foreign)).expect(404);
    }
    for (const path of detailPaths(randomUUID())) await request(app.getHttpServer()).get(path).set('Authorization', token(reader)).expect(404);
    await request(app.getHttpServer()).get(`/purchase-orders/${f.purchaseOrderId}`).set('Authorization', token()).expect(404);
    expect(await snapshot(f.purchaseOrderId)).toEqual(before);
    expect(await cachedPo(f.purchaseOrderId)).toEqual(cacheBefore);
  });
  async function expectBlocked(poId: string, importId: string, code: string) {
    const before = await snapshot(poId);
    const invalidate = jest.spyOn(inventory, 'invalidateCache');
    const response = await request(app.getHttpServer()).post(route(poId, importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(poId)).expect(409);
    expect(response.body.code).toBe(code);
    expect(await snapshot(poId)).toEqual(before);
    expect(invalidate).not.toHaveBeenCalled();
    invalidate.mockRestore();
  }
  async function correction(f: Awaited<ReturnType<typeof fixture>>, quantity: string, identity: { serialNumber?: string | null; batchNumber?: string | null } = {}) {
    return base.logInventoryMovement.create({ data: { id: randomUUID(), tenantId, movementNo: `SYN-${randomUUID()}`, movementType: 'manual_adjustment', productId: f.lines[0]!.productId, productName: 'Synthetic correction', quantity, uom: 'pcs', serialNumber: identity.serialNumber, batchNumber: identity.batchNumber, fromBucket: 'main_warehouse_on_hand', toBucket: null, effectiveAt: new Date(), referenceLabel: 'Synthetic guard test', note: 'Synthetic', actor: actor.displayName, inventoryEffect: 'decrease', productBalanceJson: {}, timelineJson: [] } });
  }

  async function customerOrder(f: Awaited<ReturnType<typeof fixture>>, quantity = 1) {
    const id = randomUUID(); const lineId = randomUUID();
    await base.salesOrder.create({ data: { id, tenantId, orderNo: `SO-SYN-${id}`, status: 'confirmed', companyId: f.supplierId, customerCompanyName: 'Disposable Receipt Customer', responsibleUserId: actor.id, responsibleUserName: actor.displayName, currencyCode: 'USD', totalAmount: 'USD 10', promisedDate: '', linkedQuotationNo: '', linkedRfqNo: '', paymentTerms: 'Net 30', incoterm: 'EXW', balanceSummary: '', nextAction: 'Allocate synthetic stock', linesJson: [{ id: lineId, productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', quantity, deliveredQty: 0 }], fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [] } });
    return { id, lineId };
  }

  it('HTTP restores sent/zero stock, preserves originals, then separate cancel resumes and completes waiting source work', async () => {
    const f = await fixture(); const poId = f.purchaseOrderId;
    const baseline = await expectCurrent(poId, 'sent', 0, 'waiting');
    const stockBaseline = await freshStock(f.lines[0]!.productId);
    expect(stockBaseline).toEqual({ onHandQty: 0, availableQty: 0 });
    // The baseline read warmed the real tenant bucket before HTTP confirmation.
    const applied = await apply(f);
    await expectCurrent(poId, 'partially_received', 1, 'waiting');
    expect(await freshStock(f.lines[0]!.productId)).toEqual({ onHandQty: 1, availableQty: 1 });
    const before = await snapshot(poId);
    const originalImport = before.imports.find((row) => row.id === applied.result.importId)!;
    const originalAttachment = before.attachments.find((row) => row.id === originalImport.attachmentId)!;
    const originalBytes = Buffer.from(applied.file.buffer);
    const originalHash = sha256(originalBytes);
    expect(originalImport.contentHash).toBe(originalHash);
    expect(workbookBlobs.get(originalAttachment.id)).toEqual(originalBytes);
    async function expectRetainedEvidence() {
      expect(await base.procPurchaseOrderReceiptImport.findUniqueOrThrow({ where: { id: originalImport.id } })).toEqual(originalImport);
      expect(await base.attachment.findUniqueOrThrow({ where: { id: originalAttachment.id } })).toEqual(originalAttachment);
      const retainedBytes = workbookBlobs.get(originalAttachment.id);
      expect(retainedBytes).toEqual(originalBytes);
      expect(sha256(retainedBytes!)).toBe(originalHash);
      expect(await base.logInventoryMovement.findMany({ where: { id: { in: applied.result.movementIds } }, orderBy: { movementNo: 'asc' } })).toEqual(before.movements);
      expect(await base.authAuditEvent.findMany({ where: { id: { in: before.audits.map((row) => row.id) } }, orderBy: { id: 'asc' } })).toEqual(before.audits);
    }
    const response = await request(app.getHttpServer()).post(route(poId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(poId)).expect(201);
    expect(response.body.purchaseOrder.status).toBe('sent');
    expect(response.body.purchaseOrder.lines[0].receivedQuantity).toBe('0');
    expect(response.body.stock[0]).toMatchObject({ onHandQuantity: '0', availableQuantity: '0' });
    expect(response.body.compensationMovementIds).toHaveLength(1);
    const current = await history(poId); expect(current.imports[0]?.reversal).toMatchObject({ id: response.body.reversalId });
    const restored = await expectCurrent(poId, baseline.purchaseOrder.status, 0, 'waiting');
    expect(restored.purchaseOrder.nextAction).toBe(baseline.purchaseOrder.nextAction);
    expect(await freshStock(f.lines[0]!.productId)).toEqual(stockBaseline);
    await expectRetainedEvidence();
    expect(await base.procPurchaseOrderReceiptReversal.count({ where: { tenantId, importId: applied.result.importId } })).toBe(1);
    expect(await base.logInventoryMovement.count({ where: { tenantId, purchaseOrderId: poId, movementType: 'purchase_order_receipt_import_reversal' } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: poId, action: 'purchase_order.receipt_import_reversed' } })).toBe(1);
    const taskBefore = await base.task.findFirstOrThrow({ where: { tenantId, sourceType: 'purchase_order', sourceId: poId } }); expect(taskBefore.status).toBe('waiting');
    expect(restored.purchaseOrder.revision).toBe(current.revision);
    // Fresh detail is the revision authority for the separate cancellation.
    await request(app.getHttpServer()).post(`/purchase-orders/${poId}/cancel`).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send({ expectedRevision: restored.purchaseOrder.revision, reason: 'Synthetic order no longer needed' }).expect(201);
    await expectCurrent(poId, 'cancelled', 0, 'done');
    expect(await freshStock(f.lines[0]!.productId)).toEqual(stockBaseline);
    await expectRetainedEvidence();
    expect((await base.procPurchaseOrder.findUniqueOrThrow({ where: { id: poId } })).status).toBe('cancelled');
    expect((await base.task.findUniqueOrThrow({ where: { id: taskBefore.id } })).status).toBe('done');
    const events = await base.taskEvent.findMany({ where: { tenantId, taskId: taskBefore.id } });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventType: 'status_changed', detailJson: expect.objectContaining({ transition: 'resumed', status: 'in_progress' }) }),
      expect.objectContaining({ eventType: 'status_changed', detailJson: expect.objectContaining({ previousStatus: 'in_progress', status: 'done' }) }),
    ]));
  });

  it('commits one compensation under concurrent same-key and different-key retries; rejects changed request and key reuse on another PO', async () => {
    const f = await fixture(); const applied = await apply(f); const body = await bodyFor(f.purchaseOrderId); const key = randomUUID();
    const responses = await Promise.all([key, key, randomUUID()].map((operationKey) => request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', operationKey).send(body)));
    expect(responses.map((response) => response.status)).toEqual([201, 201, 201]); expect(responses.filter((response) => !response.body.replayed)).toHaveLength(1);
    expect(await base.procPurchaseOrderReceiptReversal.count({ where: { tenantId, importId: applied.result.importId } })).toBe(1);
    expect(await base.logInventoryMovement.count({ where: { tenantId, purchaseOrderId: f.purchaseOrderId, movementType: 'purchase_order_receipt_import_reversal' } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: f.purchaseOrderId, action: 'purchase_order.receipt_import_reversed' } })).toBe(1);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', key).send({ ...body, reason: 'Changed reason' }).expect(409);
    const other = await fixture(); const otherApplied = await apply(other);
    await request(app.getHttpServer()).post(route(other.purchaseOrderId, otherApplied.result.importId)).set('Authorization', token()).set('Idempotency-Key', key).send(await bodyFor(other.purchaseOrderId)).expect(409);
    const reupload = await inTenant(() => importer.preview(f.purchaseOrderId, applied.file, applied.mapping, actor, randomUUID()));
    expect(reupload.alreadyApplied).toBe(true); expect(reupload.appliedResult?.reversal?.id).toBe(responses[0]!.body.reversalId);
    const reconfirm = await inTenant(() => importer.confirm(f.purchaseOrderId, applied.result.importId, applied.body, actor, randomUUID())); expect(reconfirm.reversal?.id).toBe(responses[0]!.body.reversalId);
  });

  it('enforces LIFO and exact fractional multi-product/duplicate identity quantities, then accepts a distinct later workbook', async () => {
    const f = await fixture([{ quantity: '1' }, { quantity: '1' }]);
    const first = await apply(f, ['0.1', '0.2'], [{ serial: '', batch: '' }, { serial: '', batch: '' }]);
    const second = await apply(f, ['0.3', '0.4'], [{ serial: '', batch: '' }, { serial: '', batch: '' }]);
    await expectBlocked(f.purchaseOrderId, first.result.importId, 'PO_RECEIPT_REVERSAL_LIFO_REQUIRED');
    const reverseSecond = await request(app.getHttpServer()).post(route(f.purchaseOrderId, second.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(f.purchaseOrderId)).expect(201);
    expect(reverseSecond.body.purchaseOrder.status).toBe('partially_received'); expect(reverseSecond.body.purchaseOrder.lines.map((line: { receivedQuantity: string }) => line.receivedQuantity).sort()).toEqual(['0.1', '0.2']);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, first.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(f.purchaseOrderId)).expect(201);
    const third = await apply(f, ['0.5', '0.6'], [{ serial: '', batch: '' }, { serial: '', batch: '' }]); expect(third.result.replayed).toBe(false);
  });

  it('rejects aggregate shortage despite a positive serial ledger and rejects borrowing another serial/batch', async () => {
    const f = await fixture(); const applied = await apply(f);
    await correction(f, '1'); await expectBlocked(f.purchaseOrderId, applied.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
    const g = await fixture(); const original = await apply(g); const movement = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: original.result.movementIds[0]! } });
    await correction(g, '1', { serialNumber: movement.serialNumber, batchNumber: movement.batchNumber });
    await base.logInventoryMovement.create({ data: { ...movement, id: randomUUID(), movementNo: `SYN-${randomUUID()}`, movementType: 'opening_balance', serialNumber: 'OTHER-SERIAL', batchNumber: 'OTHER-BATCH', purchaseOrderId: null, purchaseOrderLineId: null, linkedPurchaseOrderJson: Prisma.JsonNull, linkedShipmentJson: Prisma.JsonNull, linkedSalesOrderJson: Prisma.JsonNull, productBalanceJson: {}, timelineJson: [], fromBucket: null, quantity: '1' } });
    await expectBlocked(g.purchaseOrderId, original.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
  });

  it('rejects an unidentified debit with enough aggregate/exact stock, and permits a proven different identity debit', async () => {
    const f = await fixture([{ quantity: '2' }]);
    const applied = await apply(f, ['1'], [{ serial: `SER-${randomUUID()}`, batch: `LOT-${randomUUID()}` }]);
    const source = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: applied.result.movementIds[0]! } });
    const other = { serialNumber: `OTHER-${randomUUID()}`, batchNumber: `OTHER-${randomUUID()}` };
    await inTenant(() => inventory.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'manual_adjustment', direction: 'increase', quantity: 1, uom: 'pcs', ...other }, actor));
    await inTenant(() => inventory.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'write_off', quantity: 1, uom: 'pcs' }, actor));
    const fresh = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    expect((await inTenant(() => fresh.getInventoryWorkspace())).balances.find((row) => row.productId === f.lines[0]!.productId)?.availableQty).toBe(1);
    expect(await base.logInventoryMovement.count({ where: { tenantId, productId: source.productId, serialNumber: source.serialNumber, batchNumber: source.batchNumber } })).toBe(1);
    await expectBlocked(f.purchaseOrderId, applied.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');

    const g = await fixture([{ quantity: '2' }]);
    const own = await apply(g, ['1'], [{ serial: `SER-${randomUUID()}`, batch: `LOT-${randomUUID()}` }]);
    const distinctOther = { serialNumber: `OTHER-${randomUUID()}`, batchNumber: `OTHER-${randomUUID()}` };
    await inTenant(() => inventory.createManualMovement({ productId: g.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'manual_adjustment', direction: 'increase', quantity: 1, uom: 'pcs', ...distinctOther }, actor));
    await inTenant(() => inventory.createManualMovement({ productId: g.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'write_off', quantity: 1, uom: 'pcs', ...distinctOther }, actor));
    await request(app.getHttpServer()).post(route(g.purchaseOrderId, own.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(g.purchaseOrderId)).expect(201);
  });

  it.each(['trial_out', 'customer_dispatch', 'damage_quarantine', 'write_off'])('rejects downstream %s even when unrelated replacement stock exists', async (movementType) => {
    const f = await fixture(); const applied = await apply(f); const original = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: applied.result.movementIds[0]! } });
    await base.logInventoryMovement.create({ data: { ...original, id: randomUUID(), movementNo: `SYN-${randomUUID()}`, movementType, purchaseOrderId: null, purchaseOrderLineId: null, linkedPurchaseOrderJson: Prisma.JsonNull, linkedShipmentJson: Prisma.JsonNull, linkedSalesOrderJson: Prisma.JsonNull, productBalanceJson: {}, timelineJson: [], fromBucket: 'main_warehouse_on_hand', toBucket: null } });
    await expectBlocked(f.purchaseOrderId, applied.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
  });

  it('rejects missing, contradictory legacy baseline and restores a proven legacy sent history including attachment upload', async () => {
    const f = await fixture(); const applied = await apply(f);
    await base.procPurchaseOrderReceiptImport.update({ where: { id: applied.result.importId }, data: { baselineJson: Prisma.JsonNull, workflowStateHash: null } });
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(f.purchaseOrderId)).expect(201);
    const unknown = await fixture(); const u = await apply(unknown);
    await base.procPurchaseOrderReceiptImport.update({ where: { id: u.result.importId }, data: { baselineJson: Prisma.JsonNull, workflowStateHash: null } });
    await base.authAuditEvent.deleteMany({ where: { tenantId, entityId: unknown.purchaseOrderId, action: 'purchase_order.sent' } });
    await expectBlocked(unknown.purchaseOrderId, u.result.importId, 'PO_RECEIPT_BASELINE_UNKNOWN');
    const contradictory = await fixture(); const c = await apply(contradictory);
    await base.procPurchaseOrderReceiptImport.update({ where: { id: c.result.importId }, data: { baselineJson: Prisma.JsonNull, workflowStateHash: null } });
    await base.authAuditEvent.create({ data: { id: randomUUID(), tenantId, actorUserId: actor.id, action: 'purchase_order.supplier_confirmed', entityType: 'purchase_order', entityId: contradictory.purchaseOrderId } });
    await expectBlocked(contradictory.purchaseOrderId, c.result.importId, 'PO_RECEIPT_BASELINE_UNKNOWN');
  });

  it('returns 400/401/403/404 and stale 409 with zero receipt state changes', async () => {
    const f = await fixture(); const applied = await apply(f); const body = await bodyFor(f.purchaseOrderId); const before = await snapshot(f.purchaseOrderId);
    const cacheBefore = structuredClone(await cachedPo(f.purchaseOrderId));
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).send(body).expect(401);
    for (const limited of [reader, poWriter, inventoryWriter]) {
      await request(app.getHttpServer()).get(`/purchase-orders/${f.purchaseOrderId}/receipt-imports`).set('Authorization', token(limited)).expect(200);
      await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token(limited)).set('Idempotency-Key', randomUUID()).send(body).expect(403);
    }
    await request(app.getHttpServer()).get(`/purchase-orders/${f.purchaseOrderId}/receipt-imports`).set('Authorization', token(foreign)).expect(404);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token(foreign)).set('Idempotency-Key', randomUUID()).send(body).expect(404);
    for (const invalid of [{ ...body, reason: '  ' }, { ...body, reason: 7 }, { ...body, expectedRevision: '1' }, { ...body, expectedStateToken: null }]) await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(invalid).expect(400);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).send(body).expect(400);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, randomUUID())).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(body).expect(404);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send({ ...body, expectedStateToken: 'a'.repeat(64) }).expect(409);
    expect(await snapshot(f.purchaseOrderId)).toEqual(before);
    expect(await cachedPo(f.purchaseOrderId)).toEqual(cacheBefore);
  });

  it('rejects source substitution, negative line quantity, and changed supplier commitment', async () => {
    const f = await fixture(); const applied = await apply(f); const other = await fixture(); const o = await apply(other);
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, o.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(await bodyFor(f.purchaseOrderId)).expect(404);
    await base.logInventoryMovement.update({ where: { id: applied.result.movementIds[0]! }, data: { purchaseOrderLineId: other.lines[0]!.id } });
    await expectBlocked(f.purchaseOrderId, applied.result.importId, 'PO_RECEIPT_SOURCE_INVALID');
    const negative = await fixture(); const n = await apply(negative); await base.procPurchaseOrderLine.update({ where: { id: negative.lines[0]!.id }, data: { receivedQty: '0.1' } }); await expectBlocked(negative.purchaseOrderId, n.result.importId, 'PO_RECEIPT_SOURCE_INVALID');
    const changed = await fixture(); const c = await apply(changed); await base.procPurchaseOrder.update({ where: { id: changed.purchaseOrderId }, data: { supplierConfirmedAt: new Date() } }); await expectBlocked(changed.purchaseOrderId, c.result.importId, 'PO_RECEIPT_WORKFLOW_CONFLICT');
  });

  it('fails closed on malformed stored baseline and receipt quantities without changing durable state', async () => {
    for (const baselineJson of [{ status: 'cancelled', nextAction: 'Synthetic', receivedQuantity: '0' }, { status: 'sent', nextAction: 'Synthetic', receivedQuantity: 'invalid' }]) {
      const f = await fixture(); const applied = await apply(f);
      await base.procPurchaseOrderReceiptImport.update({ where: { id: applied.result.importId }, data: { baselineJson } });
      await expectBlocked(f.purchaseOrderId, applied.result.importId, 'PO_RECEIPT_BASELINE_UNKNOWN');
    }
    const f = await fixture(); const applied = await apply(f);
    const source = await base.procPurchaseOrderReceiptImport.findUniqueOrThrow({ where: { id: applied.result.importId } });
    const rows = source.rowsJson as unknown as Array<Record<string, unknown>>;
    await base.procPurchaseOrderReceiptImport.update({ where: { id: source.id }, data: { rowsJson: rows.map((row) => ({ ...row, quantity: 'invalid' })) as Prisma.InputJsonValue } });
    await expectBlocked(f.purchaseOrderId, source.id, 'PO_RECEIPT_SOURCE_INVALID');
    await base.procPurchaseOrderReceiptImport.update({ where: { id: source.id }, data: { rowsJson: source.rowsJson as Prisma.InputJsonValue, responseJson: { ...applied.result, appliedQuantity: 'invalid' } as unknown as Prisma.InputJsonValue } });
    await expectBlocked(f.purchaseOrderId, source.id, 'PO_RECEIPT_SOURCE_INVALID');
  });

  it('orders equal timestamps by durable application order and explains ambiguous legacy history without writes', async () => {
    const f = await fixture([{ quantity: '2' }]);
    const first = await apply(f, ['0.5'], [{ serial: '', batch: '' }]);
    const second = await apply(f, ['0.6'], [{ serial: '', batch: '' }]);
    const sameTime = new Date();
    await base.procPurchaseOrderReceiptImport.updateMany({ where: { tenantId, purchaseOrderId: f.purchaseOrderId }, data: { appliedAt: sameTime } });
    const sequenced = await history(f.purchaseOrderId);
    expect(sequenced.imports.find((row) => row.isLatestUnreversed)?.importId).toBe(second.result.importId);
    await expectBlocked(f.purchaseOrderId, first.result.importId, 'PO_RECEIPT_REVERSAL_LIFO_REQUIRED');
    await base.procPurchaseOrderReceiptImport.updateMany({ where: { tenantId, purchaseOrderId: f.purchaseOrderId }, data: { applicationOrder: null } });
    const before = await snapshot(f.purchaseOrderId);
    const ambiguous = await history(f.purchaseOrderId);
    expect(ambiguous.imports.every((row) => !row.isLatestUnreversed && row.blocker?.code === 'PO_RECEIPT_SOURCE_INVALID')).toBe(true);
    expect(await snapshot(f.purchaseOrderId)).toEqual(before);
    await expectBlocked(f.purchaseOrderId, second.result.importId, 'PO_RECEIPT_SOURCE_INVALID');
  });

  it('rolls back compensations, quantities, result and cache if durable audit fails, then reloads and succeeds', async () => {
    const f = await fixture(); const applied = await apply(f); const body = await bodyFor(f.purchaseOrderId); const before = await snapshot(f.purchaseOrderId);
    const original = audit.recordEventDurably.bind(audit);
    const spy = jest.spyOn(audit, 'recordEventDurably').mockImplementation((input, id, client) => input.action === 'purchase_order.receipt_import_reversed' ? Promise.reject(new Error('Injected durable audit failure')) : original(input, id, client));
    const invalidate = jest.spyOn(inventory, 'invalidateCache');
    await request(app.getHttpServer()).post(route(f.purchaseOrderId, applied.result.importId)).set('Authorization', token()).set('Idempotency-Key', randomUUID()).send(body).expect(500);
    expect(await snapshot(f.purchaseOrderId)).toEqual(before); expect(invalidate).not.toHaveBeenCalled(); spy.mockRestore(); invalidate.mockRestore();
    const fresh = new PurchaseOrderReceiptReversalService(prisma, context, audit, inventory);
    const result = await inTenant(() => fresh.reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID())); expect(result.purchaseOrder.status).toBe('sent');
  });

  it.each(['compensation', 'quantity'] as const)('rolls back the actual transaction after injected %s persistence failure', async (point) => {
    const f = await fixture(); const applied = await apply(f); const body = await bodyFor(f.purchaseOrderId); const before = await snapshot(f.purchaseOrderId);
    const failingClient = new Proxy(prisma, { get(target, prop) {
      if (prop !== '$transaction') { const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value; }
      return (callback: (tx: Prisma.TransactionClient) => unknown, options: { timeout: number }) => target.$transaction(async (tx) => callback(new Proxy(tx, { get(realTx, key) {
        if (point === 'compensation' && key === 'logInventoryMovement') return { ...realTx.logInventoryMovement, create: async (args: Prisma.LogInventoryMovementCreateArgs) => { const row = await realTx.logInventoryMovement.create(args); if (args.data.movementType === 'purchase_order_receipt_import_reversal') throw new Error('Injected post-compensation failure'); return row; } };
        if (point === 'quantity' && key === 'procPurchaseOrderLine') return { ...realTx.procPurchaseOrderLine, update: async (args: Prisma.ProcPurchaseOrderLineUpdateArgs) => { await realTx.procPurchaseOrderLine.update(args); throw new Error('Injected post-quantity failure'); } };
        return Reflect.get(realTx, key);
      } })), options);
    } });
    const failing = new PurchaseOrderReceiptReversalService(failingClient, context, audit, inventory);
    const invalidate = jest.spyOn(inventory, 'invalidateCache');
    await expect(inTenant(() => failing.reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID()))).rejects.toThrow(/Injected/);
    expect(await snapshot(f.purchaseOrderId)).toEqual(before); expect(invalidate).not.toHaveBeenCalled(); invalidate.mockRestore();
    expect((await inTenant(() => new PurchaseOrderReceiptReversalService(prisma, context, audit, inventory).reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID()))).purchaseOrder.status).toBe('sent');
  });

  it('timestamps a debit after its real PostgreSQL fence wait and rejects replenished downstream stock, including unknown legacy chronology', async () => {
    const f = await fixture(); const prepared = await prepareReceipt(f);
    const productKey = `inventory-product:${tenantId}:${f.lines[0]!.productId}`;
    let releaseReceipt!: () => void; let debitQueued!: () => void;
    const receiptLocked = new Promise<void>((resolve) => { releaseReceipt = resolve; });
    const waitingDebit = new Promise<void>((resolve) => { debitQueued = resolve; });
    let debitPid = 0; let debitTransactionStartedAt!: Date;
    const receiptClient = new Proxy(prisma, { get(target, prop) {
      if (prop !== '$transaction') return Reflect.get(target, prop);
      return (callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: object) => target.$transaction(async (realTx) => callback(new Proxy(realTx, { get(tx, key) {
        if (key !== '$executeRaw') return Reflect.get(tx, key);
        return async (query: Prisma.Sql) => {
          const result = await tx.$executeRaw(query);
          if (query.values.includes(productKey)) {
            releaseReceipt(); await waitingDebit;
            let observedWait = false;
            for (let attempt = 0; attempt < 100; attempt++) {
              const rows = await base.$queryRaw<Array<{ wait_event: string | null }>>(Prisma.sql`SELECT wait_event FROM pg_stat_activity WHERE pid = ${debitPid}`);
              if (rows[0]?.wait_event === 'advisory') { observedWait = true; break; }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(observedWait).toBe(true);
          }
          return result;
        };
      } })), options);
    } });
    const debitClient = new Proxy(prisma, { get(target, prop) {
      if (prop !== '$transaction') return Reflect.get(target, prop);
      return (callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: object) => target.$transaction(async (realTx) => {
        const [timing] = await realTx.$queryRaw<Array<{ started_at: Date; pid: number }>>(Prisma.sql`SELECT now() AS started_at, pg_backend_pid() AS pid`);
        debitTransactionStartedAt = timing!.started_at; debitPid = timing!.pid;
        return callback(new Proxy(realTx, { get(tx, key) {
          if (key !== '$executeRaw') return Reflect.get(tx, key);
          return async (query: Prisma.Sql) => {
            const pending = tx.$executeRaw(query).then((result) => result);
            if (query.values.includes(productKey)) debitQueued();
            return pending;
          };
        } }));
      }, options);
    } });
    const heldImporter = new PurchaseOrderReceiptImportService(receiptClient, context, {} as never, audit, inventory);
    const debitInventory = new InventoryService({} as never, {} as never, {} as never, debitClient, audit, context);
    const appliedPromise = inTenant(() => heldImporter.confirm(f.purchaseOrderId, prepared.preview.importId, prepared.body, actor, randomUUID()));
    await receiptLocked;
    const identity = { serialNumber: prepared.preview.rows.find((row) => row.status === 'matched')!.serialNumber!, batchNumber: prepared.preview.rows.find((row) => row.status === 'matched')!.batchNumber! };
    // Exercise the actual legacy trial/shipment persistence writer, whose SQL
    // default timestamp used transaction start before the product fence wait.
    const debitId = randomUUID();
    const debitWriter = debitInventory as unknown as { persistStockMovement(args: { data: Prisma.LogInventoryMovementUncheckedCreateInput }): Promise<string> };
    const debitPromise = inTenant(() => debitWriter.persistStockMovement({ data: { id: debitId, tenantId, movementNo: `SYN-${randomUUID()}`, movementType: 'trial_out', productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', quantity: '1', uom: 'pcs', ...identity, fromBucket: 'main_warehouse_on_hand', toBucket: 'trial', effectiveAt: new Date(), referenceLabel: 'Synthetic fenced trial debit', note: 'Disposable chronology regression', actor: actor.displayName, inventoryEffect: 'Synthetic trial debit', linkedShipmentJson: Prisma.JsonNull, linkedPurchaseOrderJson: Prisma.JsonNull, linkedSalesOrderJson: Prisma.JsonNull, productBalanceJson: {}, timelineJson: [] } }));
    const [applied] = await Promise.all([appliedPromise, debitPromise]);
    const source = await base.procPurchaseOrderReceiptImport.findUniqueOrThrow({ where: { id: applied.importId } });
    const debitRow = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: debitId } });
    expect(debitTransactionStartedAt.getTime()).toBeLessThan(source.appliedAt!.getTime());
    expect(debitRow.createdAt.getTime()).toBeGreaterThanOrEqual(source.appliedAt!.getTime());
    await inTenant(() => inventory.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'manual_adjustment', direction: 'increase', quantity: 1, uom: 'pcs', ...identity }, actor));
    await expectBlocked(f.purchaseOrderId, applied.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
    await base.procPurchaseOrderReceiptImport.update({ where: { id: applied.importId }, data: { baselineJson: Prisma.JsonNull, applicationOrder: null, workflowStateHash: null } });
    await base.logInventoryMovement.update({ where: { id: debitRow.id }, data: { createdAt: debitTransactionStartedAt } });
    await expectBlocked(f.purchaseOrderId, applied.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
  });

  it('rejects an unproven persisted compensation after same-identity replenishment', async () => {
    const f = await fixture(); const applied = await apply(f);
    const original = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: applied.result.movementIds[0]! } });
    const identity = { serialNumber: original.serialNumber!, batchNumber: original.batchNumber! };
    await base.logInventoryMovement.create({ data: { ...original, id: randomUUID(), movementNo: `SYN-${randomUUID()}`, movementType: 'purchase_order_receipt_import_reversal', fromBucket: 'main_warehouse_on_hand', toBucket: 'receipt_reversed', createdAt: new Date(), linkedPurchaseOrderJson: { id: f.purchaseOrderId, importId: applied.result.importId, reversalId: randomUUID() }, linkedShipmentJson: Prisma.JsonNull, linkedSalesOrderJson: Prisma.JsonNull, productBalanceJson: {}, timelineJson: [] } });
    await inTenant(() => inventory.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'manual_adjustment', direction: 'increase', quantity: 1, uom: 'pcs', ...identity }, actor));
    await expectBlocked(f.purchaseOrderId, applied.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
  });

  it('serializes real concurrent manual depletion and reversal without negative or double-debited stock', async () => {
    const f = await fixture([{ quantity: '2' }]); const applied = await apply(f, ['1'], [{ serial: '', batch: '' }]); const body = await bodyFor(f.purchaseOrderId);
    const outcomes = await Promise.allSettled([
      inTenant(() => reversal.reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID())),
      inTenant(() => inventory.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', quantity: 1, uom: 'pcs', movementType: 'write_off', note: 'Concurrent synthetic depletion' }, actor)),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const reloaded = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    expect((await inTenant(() => reloaded.getInventoryWorkspace())).balances.find((balance) => balance.productId === f.lines[0]!.productId)?.availableQty).toBe(0);
    const rows = await base.logInventoryMovement.findMany({ where: { tenantId, productId: f.lines[0]!.productId } }); expect(rows.filter((row) => ['write_off', 'purchase_order_receipt_import_reversal'].includes(row.movementType))).toHaveLength(1);
  });

  it('computes a tracked stock-count delta from locked PostgreSQL despite a warm stale inventory cache, and remembers audit after commit', async () => {
    const f = await fixture(); const applied = await apply(f); const source = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: applied.result.movementIds[0]! } });
    const counter = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    await inTenant(() => counter.getInventoryWorkspace()); await inTenant(() => audit.listEvents());
    await inTenant(async () => reversal.reverse(f.purchaseOrderId, applied.result.importId, { reason: 'Wrong synthetic workbook', expectedRevision: 1, expectedStateToken: (await history(f.purchaseOrderId)).stateToken }, actor, randomUUID()));
    const movement = await inTenant(() => counter.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'stock_count', countedQuantity: 0, quantity: 1, serialNumber: source.serialNumber!, batchNumber: source.batchNumber!, uom: 'pcs' }, actor));
    expect(movement.movement.quantity).toBe(0);
    expect((await inTenant(() => counter.getInventoryWorkspace())).balances.find((row) => row.productId === f.lines[0]!.productId)?.onHandQty).toBe(0);
    expect((await inTenant(() => audit.listEvents())).some((event) => event.entityId === movement.movement.id && event.action === 'inventory.manual_movement')).toBe(true);
  });

  it('serializes a tracked stock count and reversal, computing the count delta after the product fence', async () => {
    const f = await fixture(); const applied = await apply(f); const body = await bodyFor(f.purchaseOrderId);
    const source = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: applied.result.movementIds[0]! } });
    const results = await Promise.all([
      inTenant(() => reversal.reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID())),
      inTenant(() => inventory.createManualMovement({ productId: f.lines[0]!.productId, productName: 'Disposable Receipt Product', movementType: 'stock_count', countedQuantity: 1, quantity: 1, serialNumber: source.serialNumber!, batchNumber: source.batchNumber!, uom: 'pcs' }, actor)),
    ]);
    const count = results[1].movement.quantity;
    expect([0, 1]).toContain(count);
    const fresh = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    const balance = (await inTenant(() => fresh.getInventoryWorkspace())).balances.find((row) => row.productId === f.lines[0]!.productId)!;
    expect(balance.onHandQty).toBe(count); expect(balance.availableQty).toBe(count);
    expect(await base.procPurchaseOrderReceiptReversal.count({ where: { tenantId, importId: applied.result.importId } })).toBe(1);
  });

  it('serializes concurrent allocation and reversal; active identified and unidentified allocations block withdrawal', async () => {
    const f = await fixture(); const applied = await apply(f); const source = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: applied.result.movementIds[0]! } }); const so = await customerOrder(f); const body = await bodyFor(f.purchaseOrderId);
    const outcomes = await Promise.allSettled([
      inTenant(() => reversal.reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID())),
      inTenant(() => logistics.allocateInventory({ salesOrderId: so.id, salesOrderLineId: so.lineId, productId: f.lines[0]!.productId, quantity: 1, uom: 'pcs', serialNumber: source.serialNumber!, batchNumber: source.batchNumber! }, actor, randomUUID())),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const fresh = new InventoryService({} as never, {} as never, {} as never, prisma, audit, context);
    const balance = (await inTenant(() => fresh.getInventoryWorkspace())).balances.find((row) => row.productId === f.lines[0]!.productId)!;
    expect(balance.availableQty).toBe(0); expect(balance.onHandQty).toBeGreaterThanOrEqual(0);
    const g = await fixture(); const a = await apply(g); const c = await customerOrder(g); const original = await base.logInventoryMovement.findUniqueOrThrow({ where: { id: a.result.movementIds[0]! } });
    const op = await base.logShipmentOperation.create({ data: { id: randomUUID(), tenantId, kind: 'synthetic-allocation', actorUserId: actor.id, operationKeyHash: randomUUID(), requestHash: randomUUID(), responseJson: {} } });
    const allocation = await base.logInventoryAllocation.create({ data: { id: randomUUID(), tenantId, operationId: op.id, salesOrderId: c.id, sourceSalesOrderLineId: c.lineId, productId: g.lines[0]!.productId, productName: 'Synthetic', quantity: 1, uom: 'pcs', note: 'Synthetic', createdByUserId: actor.id, serialNumber: original.serialNumber, batchNumber: original.batchNumber } });
    await expectBlocked(g.purchaseOrderId, a.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
    await base.logInventoryAllocation.update({ where: { id: allocation.id }, data: { serialNumber: null, batchNumber: null } });
    await expectBlocked(g.purchaseOrderId, a.result.importId, 'PO_RECEIPT_STOCK_UNAVAILABLE');
  });

  it('serializes a new receipt confirmation and reversal under the same PO lock with a valid LIFO state', async () => {
    const f = await fixture([{ quantity: '3' }]); const first = await apply(f, ['1'], [{ serial: '', batch: '' }]); const staged = await prepareReceipt(f, ['0.5'], [{ serial: '', batch: '' }]); const body = await bodyFor(f.purchaseOrderId);
    const outcomes = await Promise.allSettled([
      inTenant(() => reversal.reverse(f.purchaseOrderId, first.result.importId, body, actor, randomUUID())),
      inTenant(() => importer.confirm(f.purchaseOrderId, staged.preview.importId, staged.body, actor, randomUUID())),
    ]);
    expect(outcomes[1]!.status).toBe('fulfilled');
    const po = await base.procPurchaseOrder.findUniqueOrThrow({ where: { id: f.purchaseOrderId }, include: { lines: true } });
    expect(po.status).toBe('partially_received');
    expect(['0.5', '1.5']).toContain(po.lines[0]!.receivedQty.toString());
    const h = await history(f.purchaseOrderId); expect(h.imports.find((entry) => entry.isLatestUnreversed)?.importId).toBe(staged.preview.importId);
  });

  it('serializes cancellation and reversal while the existing cancel status guard remains authoritative', async () => {
    const f = await fixture(); const applied = await apply(f); const body = await bodyFor(f.purchaseOrderId);
    const outcomes = await Promise.allSettled([
      inTenant(() => reversal.reverse(f.purchaseOrderId, applied.result.importId, body, actor, randomUUID())),
      inTenant(() => commitment.cancel(f.purchaseOrderId, { expectedRevision: 1, reason: 'Concurrent synthetic cancel' }, actor, randomUUID())),
    ]);
    expect(outcomes[0]!.status).toBe('fulfilled');
    const current = await base.procPurchaseOrder.findUniqueOrThrow({ where: { id: f.purchaseOrderId }, include: { lines: true } });
    expect(['sent', 'cancelled']).toContain(current.status); expect(current.lines[0]!.receivedQty.toString()).toBe('0');
    if (outcomes[1]!.status === 'fulfilled') expect(current.status).toBe('cancelled');
  });
});
