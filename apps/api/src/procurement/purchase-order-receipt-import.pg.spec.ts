import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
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
import type { PurchaseOrderReceiptImportPreview } from './purchase-order-receipt-import.types';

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
