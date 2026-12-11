import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { AuditService } from '../users/audit.service';
import {
  cleanupReceiptReversalFixtures,
  createReceiptReversalFixture,
} from '../../test/fixtures/purchase-order-receipt-reversal.fixture';
import { PurchaseOrderReceiptImportService } from './purchase-order-receipt-import.service';
import { PurchaseOrderReceiptReversalService } from './purchase-order-receipt-reversal.service';
import type { PurchaseOrderReceiptDocument, PurchaseOrderReceiptImportPreview } from './purchase-order-receipt-import.types';

describe('purchase-order serial receipt import on PostgreSQL', () => {
  jest.setTimeout(90_000);
  const tenantId = `receipt-import-${randomUUID()}`;
  const context = new TenantContextService();
  const scoped = <T>(fn: () => Promise<T>) => context.run(tenantId, fn);
  const actor: AuthUser = {
    id: randomUUID(), tenantId, login: `receipt-${randomUUID()}@example.test`,
    displayName: 'Disposable Receipt Operator', roles: ['purchaser'],
    permissions: ['purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write'],
  };
  const saved = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
  };
  let base: PrismaService;
  let prisma: PrismaService;
  let importer: PurchaseOrderReceiptImportService;
  let reversals: PurchaseOrderReceiptReversalService;

  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.TENANT_GUARD_GLOBAL !== 'true') {
      throw new Error('Requires disposable TEST_POSTGRES_URL and TENANT_GUARD_GLOBAL=true');
    }
    process.env.DATABASE_URL = process.env.TEST_POSTGRES_URL;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    base = new PrismaService(context);
    await base.connectIfConfigured();
    prisma = wrapPrismaServiceWithTenantGuard(base);
    const audit = new AuditService(prisma, context, new RequestContextService());
    await base.authUser.create({ data: {
      id: actor.id, tenantId, login: actor.login, displayName: actor.displayName,
      rolesJson: actor.roles, permissionsJson: actor.permissions,
    } });
    reversals = new PurchaseOrderReceiptReversalService(prisma, context, audit, { invalidateCache: jest.fn() } as never);
    importer = new PurchaseOrderReceiptImportService(prisma, context, {
      uploadBinary: async (
        input: { entityId: string; entityLabel: string },
        file: Express.Multer.File,
      ) => prisma.attachment.create({ data: {
        id: randomUUID(), tenantId, entityType: 'purchase_order', entityId: input.entityId,
        entityLabel: input.entityLabel, fileName: file.originalname, fileSize: file.size,
        mimeType: file.mimetype, uploadedBy: actor.displayName, uploadedByUserId: actor.id,
      } }),
      deleteAttachment: async (id: string) => prisma.attachment.delete({ where: { id } }),
    } as never, audit, { invalidateCache: jest.fn() } as never);
  });

  afterAll(async () => {
    if (base?.connectionEnabled) {
      await cleanupReceiptReversalFixtures(base, tenantId);
      await base.$disconnect();
    }
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  async function fixture(quantity = '3', tracksSerial = true) {
    return scoped(async () => {
      const f = await createReceiptReversalFixture(prisma, actor, [{ quantity, tracksSerial }]);
      await prisma.procPurchaseOrder.update({
        where: { id: f.purchaseOrderId }, data: { status: 'confirmed_by_supplier' },
      });
      await prisma.procPurchaseOrderLine.update({
        where: { id: f.lines[0]!.id }, data: { confirmedQty: quantity },
      });
      return f;
    });
  }

  async function preview(f: Awaited<ReturnType<typeof fixture>>, serials: string[]) {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Receipt');
    sheet.addRow(['SKU', 'Quantity', 'Serial']);
    for (const serial of serials) sheet.addRow([f.lines[0]!.sku, '1', serial]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const file: Express.Multer.File = {
      fieldname: 'file', originalname: 'synthetic-receipt.xlsx', encoding: '7bit',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: buffer.length, buffer, destination: '', filename: '', path: '', stream: null as never,
    };
    return scoped(() => importer.preview(f.purchaseOrderId, file, {
      supplierCode: null, internalSku: 'A', quantity: 'B', serialNumber: 'C', batchNumber: null,
      headerRow: 1, dataStartRow: 2,
    }, actor, randomUUID()));
  }

  function confirm(p: PurchaseOrderReceiptImportPreview) {
    return scoped(() => importer.confirm(p.purchaseOrderId, p.importId, {
      previewHash: p.previewHash, acknowledgeExcludedRows: false, location: 'Synthetic warehouse',
    }, actor, randomUUID()));
  }

  async function snapshot(purchaseOrderId: string) {
    return {
      po: await base.procPurchaseOrder.findFirst({
        where: { id: purchaseOrderId, tenantId }, include: { lines: true },
      }),
      movements: await base.logInventoryMovement.findMany({
        where: { tenantId, purchaseOrderId }, orderBy: { id: 'asc' },
      }),
      imports: await base.procPurchaseOrderReceiptImport.findMany({
        where: { tenantId, purchaseOrderId }, orderBy: { id: 'asc' },
      }),
      audits: await base.authAuditEvent.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
    };
  }

  it('previews and confirms three serial units for one line and replays without receiving twice', async () => {
    const f = await fixture();
    const serials = ['SER-1', 'SER-2', 'SER-3'];
    const p = await preview(f, serials);
    expect(p.counts).toMatchObject({ matched: 3, duplicate: 0, excluded: 0 });
    const result = await confirm(p);
    expect(result).toMatchObject({ appliedRows: 3, appliedQuantity: '3', replayed: false });
    const after = await snapshot(f.purchaseOrderId);
    expect(after.po!.status).toBe('received');
    expect(after.po!.lines[0]!.receivedQty.toString()).toBe('3');
    expect(after.movements).toHaveLength(3);
    expect(after.movements.map((movement) => ({
      serial: movement.serialNumber, quantity: movement.quantity.toString(), line: movement.purchaseOrderLineId,
    })).sort((a, b) => a.serial!.localeCompare(b.serial!))).toEqual(serials.map((serial) => ({
      serial, quantity: '1', line: f.lines[0]!.id,
    })));
    expect(await confirm(p)).toMatchObject({ ...result, replayed: true });
    expect(await snapshot(f.purchaseOrderId)).toEqual(after);
  });

  it('receives two customer orders from one source, reopens the evidence and keeps excluded rows available', async () => {
    const f = await fixture('2');
    const allowed = { ...actor, permissions: [...actor.permissions, 'sales_order.read'] } satisfies AuthUser;
    const order = (name: string) => scoped(() => prisma.salesOrder.create({ data: {
      tenantId, orderNo: `SO-${randomUUID()}`, status: 'confirmed', customerCompanyName: name,
      responsibleUserName: 'Operator', currencyCode: 'USD', totalAmount: '10', promisedDate: '', linkedQuotationNo: '',
      linkedRfqNo: '', paymentTerms: '', incoterm: '', balanceSummary: '', nextAction: '', linesJson: [],
      fulfillmentJson: {}, linkedQuotationJson: {}, linkedShipmentsJson: [], timelineJson: [],
    } }));
    const a = await order('Synthetic customer A');
    const b = await order('Synthetic customer B');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Receipt');
    sheet.addRows([['SKU', 'Qty', 'Serial', 'Alternate SKU'], [f.lines[0]!.sku, 1, 'PART-A', ''],
      ['', 1, 'PART-B', f.lines[0]!.sku]]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const file = { originalname: 'two-customers.xlsx', buffer, size: buffer.length,
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as Express.Multer.File;
    const part = (sourceRows?: number[], sku = 'A', reader: AuthUser = allowed) => scoped(() => importer.preview(f.purchaseOrderId, file, {
      supplierCode: null, internalSku: sku, quantity: 'B', serialNumber: 'C', batchNumber: null,
      headerRow: 1, dataStartRow: 2, sourceRows,
    }, reader, randomUUID()));
    const apply = (p: PurchaseOrderReceiptImportPreview, document: PurchaseOrderReceiptDocument, user: AuthUser = allowed) =>
      scoped(() => importer.confirm(f.purchaseOrderId, p.importId, {
        previewHash: p.previewHash, location: 'Warehouse', acknowledgeExcludedRows: true, document,
      }, user, randomUUID()));
    const whole = await part();
    const first = await part([2, 3]);
    expect(first.counts).toMatchObject({ matched: 1, excluded: 1 });
    const documentA = { receivedBy: 'Dock operator', receivedOn: '2026-12-01', carrier: 'Sample carrier',
      customerName: 'Buyer A on packing slip', customerOrderReference: 'PURCHASE-14', linkedSalesOrderId: a.id };
    await expect(apply(first, documentA, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(apply(first, { ...documentA, linkedSalesOrderId: randomUUID() })).rejects.toBeInstanceOf(NotFoundException);
    await expect(apply(first, { ...documentA, receivedOn: '2026-02-31' })).rejects.toThrow('calendar date');
    expect((await snapshot(f.purchaseOrderId)).movements).toHaveLength(0);
    const resultA = await apply(first, documentA);
    expect(resultA).toMatchObject({ document: { ...documentA, linkedSalesOrderNo: a.orderNo, linkedCustomerName: a.customerCompanyName }, sourceRows: [2] });
    await expect(apply(whole, documentA)).rejects.toThrow('already has a receipt');
    await expect(part([2])).rejects.toThrow('already has a receipt');
    await expect(apply(first, { ...documentA, carrier: 'Changed' })).rejects.toThrow('different confirmed request');
    const second = await part([3], 'D');
    const documentB = { linkedSalesOrderId: b.id };
    const resultB = await apply(second, documentB);
    expect(resultB).toMatchObject({ sourceRows: [3], document: { ...documentB, linkedSalesOrderNo: b.orderNo } });
    expect(resultB.document?.receivedOn).toBeUndefined();
    expect(await apply(first, documentA)).toMatchObject({ ...resultA, replayed: true });
    expect((await part([3], 'D')).appliedResult).toMatchObject({ ...resultB, replayed: true });
    expect((await part([2, 3])).appliedResult).toMatchObject({ ...resultA, replayed: true });
    const history = await scoped(() => reversals.history(f.purchaseOrderId, allowed));
    expect(history.imports.map((entry) => [entry.document, entry.sourceRows, entry.appliedByUserId, entry.recordedByName])).toEqual([
      [resultB.document, [3], actor.id, actor.displayName], [resultA.document, [2], actor.id, actor.displayName],
    ]);
    const restricted = await scoped(() => reversals.history(f.purchaseOrderId, actor));
    expect(restricted.imports[0]!.document).toBeUndefined();
    expect(restricted.imports[1]!.document).toEqual({
      receivedBy: documentA.receivedBy, receivedOn: documentA.receivedOn, carrier: documentA.carrier,
      customerName: documentA.customerName, customerOrderReference: documentA.customerOrderReference,
    });
    expect((await part([2, 3], 'A', actor)).appliedResult?.document).toEqual(restricted.imports[1]!.document);
    expect((await apply(first, documentA, actor)).document).toEqual(restricted.imports[1]!.document);
    const after = await snapshot(f.purchaseOrderId);
    expect(after.movements).toHaveLength(2);
    expect(after.po?.status).toBe('received');
  });

  it('splits one batch row into 6 and 4 under concurrent confirmation, with stable reference replay', async () => {
    const f = await fixture('20', false);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Parts');
    sheet.addRows([['SKU', 'Qty', 'Batch', 'Alternate qty'], [f.lines[0]!.sku, '10', 'B-1', '20']]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const file = { originalname: 'parts.xlsx', buffer, size: buffer.length,
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } as Express.Multer.File;
    const part = (reference: string, quantity: string, column = 'B') => scoped(() => importer.preview(f.purchaseOrderId, file, {
      supplierCode: null, internalSku: 'A', quantity: column, serialNumber: null, batchNumber: 'C',
      headerRow: 1, dataStartRow: 2, sourceRows: [2], quantityPart: { reference, quantity },
    }, actor, randomUUID()));
    const apply = (p: PurchaseOrderReceiptImportPreview, customerOrderReference: string) => scoped(() => importer.confirm(
      f.purchaseOrderId, p.importId, { previewHash: p.previewHash, location: 'Main', acknowledgeExcludedRows: false,
        document: { customerOrderReference } }, actor, randomUUID()));
    const a = await part('A', '6');
    const b = await part('B', '4');
    const c = await part('C', '4');
    expect(a.rows[0]).toMatchObject({ rowNumber: 2, batchNumber: 'B-1', sourceQuantity: '10', quantity: '6' });
    expect((await apply(a, 'PO-1')).appliedQuantity).toBe('6');
    await expect(part('A', '4')).rejects.toThrow('different receipt');
    await expect(part('D', '4', 'D')).rejects.toThrow('identity differs');
    const race = await Promise.allSettled([apply(b, 'PO-2'), apply(c, 'PO-2')]);
    expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.find(r => r.status === 'rejected')).toMatchObject({ reason: expect.objectContaining({ message: expect.stringContaining('combined receipts exceed') }) });
    expect((await part('A', '6.00')).appliedResult).toMatchObject({ appliedQuantity: '6', replayed: true });
    const history = await scoped(() => reversals.history(f.purchaseOrderId, actor));
    expect(history.imports.map(r => [r.quantityPart?.quantity, r.quantityPart?.sourceQuantity, r.document?.customerOrderReference])).toEqual([
      ['4', '10', 'PO-2'], ['6', '10', 'PO-1'],
    ]);
    expect((await snapshot(f.purchaseOrderId)).po?.lines[0]?.receivedQty.toString()).toBe('10');
    await expect(part('E', '0.01')).rejects.toThrow('combined receipts exceed');
    const other = await fixture('2', false);
    const serialBook = new ExcelJS.Workbook();
    serialBook.addWorksheet('Parts').addRows([['SKU', 'Qty', 'Serial'], [other.lines[0]!.sku, 1, 'UNIT-01']]);
    const serialBuffer = Buffer.from(await serialBook.xlsx.writeBuffer());
    const serialFile = { ...file, buffer: serialBuffer, size: serialBuffer.length };
    await expect(scoped(() => importer.preview(other.purchaseOrderId, serialFile, {
      supplierCode: null, internalSku: 'A', quantity: 'B', serialNumber: 'C', batchNumber: null,
      headerRow: 1, dataStartRow: 2, sourceRows: [2], quantityPart: { reference: 'A', quantity: '0.5' },
    }, actor, randomUUID()))).rejects.toThrow('non-serialized');
  });

  it.each([
    { tracksSerial: true, serials: ['SER-1', 'SER-1'], label: 'repeated serial' },
    { tracksSerial: false, serials: ['SER-1', 'SER-2'], label: 'repeated untracked line' },
  ])('rejects $label without receipt writes', async ({ tracksSerial, serials }) => {
    const f = await fixture('3', tracksSerial);
    const p = await preview(f, serials);
    expect(p.counts).toMatchObject({ matched: 0, duplicate: 2, excluded: 2 });
    const before = await snapshot(f.purchaseOrderId);
    await expect(confirm(p)).rejects.toThrow('No matched receipt rows');
    expect(await snapshot(f.purchaseOrderId)).toEqual(before);
  });

  it('checks the cumulative outstanding quantity before writing any serial receipt', async () => {
    const f = await fixture('2');
    const p = await preview(f, ['SER-1', 'SER-2', 'SER-3']);
    expect(p.counts.matched).toBe(3);
    const before = await snapshot(f.purchaseOrderId);
    await expect(confirm(p)).rejects.toThrow('exceeds the current outstanding quantity 2');
    expect(await snapshot(f.purchaseOrderId)).toEqual(before);
  });

  it('rolls back earlier serial writes when a later serial is already on hand', async () => {
    const f = await fixture('4');
    await confirm(await preview(f, ['SER-2']));
    const p = await preview(f, ['SER-1', 'SER-2', 'SER-3']);
    expect(p.counts.matched).toBe(3);
    const before = await snapshot(f.purchaseOrderId);
    await expect(confirm(p)).rejects.toBeInstanceOf(ConflictException);
    expect(await snapshot(f.purchaseOrderId)).toEqual(before);
  });
});
