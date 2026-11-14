import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { AttachmentsService } from './attachments.service';
import type { AuthUser } from '../auth/auth.types';

const TENANT_ID = 'tenant-1';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE_NOTES =
  'Original customer-issued purchase order. Delivery promise requires separate confirmation.';
const actor: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: TENANT_ID,
  login: 'buyer@example.test',
  displayName: 'Buyer',
  roles: ['sales_manager'],
  permissions: ['sales_order.manage'],
};

describe('AttachmentsService customer PO source lookup', () => {
  const oldUploadsDir = process.env.UPLOADS_DIR;
  const uploadsDir = path.resolve('customer-po-test-uploads');

  afterEach(() => {
    jest.restoreAllMocks();
    if (oldUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = oldUploadsDir;
  });

  it('finds another uploader’s source only when tenant, marker, stored hash and bytes match', async () => {
    process.env.UPLOADS_DIR = uploadsDir;
    const bytes = Buffer.from('immutable PO bytes');
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const storageKey = path.join(uploadsDir, 'attachments', TENANT_ID, 'po.pdf');
    const prisma = {
      connectionEnabled: true,
      salesOrder: { findFirst: jest.fn().mockResolvedValue({ id: ORDER_ID, origin: 'direct', status: 'draft' }) },
      attachment: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'attachment-1',
          entityType: 'sales_order',
          entityId: ORDER_ID,
          entityLabel: 'SO-2026-1',
          fileName: 'po.pdf',
          fileSize: bytes.length,
          mimeType: 'application/pdf',
          category: 'other',
          notes: SOURCE_NOTES,
          uploadedBy: 'First Buyer',
          uploadedByUserId: '33333333-3333-4333-8333-333333333333',
          uploadedAt: new Date('2026-09-23T10:00:00.000Z'),
          storageKey,
          contentHash,
          uploadState: 'ready',
        }),
      },
    };
    const service = new AttachmentsService(
      prisma as any,
      {} as any,
      { getTenantId: () => TENANT_ID } as any,
    );
    jest.spyOn(fs.promises, 'readFile').mockResolvedValue(bytes as never);

    await expect(
      service.findReadyCustomerPoSourceAttachment(
        ORDER_ID,
        contentHash,
        SOURCE_NOTES,
        actor,
      ),
    ).resolves.toMatchObject({ id: 'attachment-1', uploadedByUserId: '33333333-3333-4333-8333-333333333333' });
    expect(prisma.salesOrder.findFirst).toHaveBeenCalledWith({
      where: { id: ORDER_ID, tenantId: TENANT_ID },
      select: { id: true, origin: true, status: true },
    });
    expect(prisma.attachment.findFirst).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        entityType: 'sales_order',
        entityId: ORDER_ID,
        category: 'other',
        notes: SOURCE_NOTES,
        contentHash,
        uploadState: 'ready',
      },
      orderBy: { uploadedAt: 'asc' },
    });
  });

  it('does not count metadata as attached when the actual file bytes disagree', async () => {
    process.env.UPLOADS_DIR = uploadsDir;
    const expectedHash = createHash('sha256').update('expected').digest('hex');
    const prisma = {
      connectionEnabled: true,
      salesOrder: { findFirst: jest.fn().mockResolvedValue({ id: ORDER_ID }) },
      attachment: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'attachment-corrupt',
          entityType: 'sales_order',
          entityId: ORDER_ID,
          entityLabel: null,
          fileName: 'po.pdf',
          fileSize: 8,
          mimeType: 'application/pdf',
          category: 'other',
          notes: SOURCE_NOTES,
          uploadedBy: 'First Buyer',
          uploadedByUserId: actor.id,
          uploadedAt: new Date(),
          storageKey: path.join(uploadsDir, 'attachments', 'corrupt.pdf'),
          contentHash: expectedHash,
          uploadState: 'ready',
        }),
      },
    };
    const service = new AttachmentsService(
      prisma as any,
      {} as any,
      { getTenantId: () => TENANT_ID } as any,
    );
    jest.spyOn(fs.promises, 'readFile').mockResolvedValue(Buffer.from('tampered') as never);

    await expect(
      service.findReadyCustomerPoSourceAttachment(
        ORDER_ID,
        expectedHash,
        SOURCE_NOTES,
        actor,
      ),
    ).resolves.toBeNull();
  });

  it('selects the exact original descriptor for identical bytes under different names', async () => {
    process.env.UPLOADS_DIR = uploadsDir;
    const bytes = Buffer.from('same original bytes');
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    const originals = ['first.txt', 'second.txt'].map((fileName, index) => ({
      id: `original-${index}`, entityType: 'sales_order', entityId: ORDER_ID,
      entityLabel: 'SO-SYNTHETIC', fileName, fileSize: bytes.length, mimeType: '',
      category: 'other', notes: SOURCE_NOTES, uploadedBy: 'Buyer', uploadedByUserId: actor.id,
      uploadedAt: new Date(), storageKey: path.join(uploadsDir, fileName), contentHash,
      uploadState: 'ready',
    }));
    const prisma = { connectionEnabled: true,
      salesOrder: { findFirst: jest.fn().mockResolvedValue({ id: ORDER_ID }) },
      attachment: { findFirst: jest.fn(async ({ where }) => originals.find((row) =>
        row.contentHash === where.contentHash && (!where.fileName || row.fileName === where.fileName) &&
        (where.mimeType === undefined || row.mimeType === where.mimeType) &&
        (where.fileSize === undefined || row.fileSize === where.fileSize)) ?? null) },
    };
    const service = new AttachmentsService(prisma as any, {} as any, { getTenantId: () => TENANT_ID } as any);
    jest.spyOn(fs.promises, 'readFile').mockResolvedValue(bytes as never);
    expect(await service.findReadyCustomerPoSourceAttachment(ORDER_ID, contentHash, SOURCE_NOTES, actor,
      { fileName: 'second.txt', mimeType: '', fileSize: bytes.length })).toMatchObject({ id: 'original-1', fileName: 'second.txt', mimeType: '' });
    expect(await service.findReadyCustomerPoSourceAttachment(ORDER_ID, contentHash, SOURCE_NOTES, actor,
      { fileName: 'missing.txt', mimeType: '', fileSize: bytes.length })).toBeNull();
  });

  it('fails closed for imports when keyed durable uploads are unavailable', () => {
    const service = new AttachmentsService(
      { connectionEnabled: false } as any,
      {} as any,
      { getTenantId: () => TENANT_ID } as any,
    );

    expect(() => service.assertCustomerPoSourceStorageReady()).toThrow(
      ServiceUnavailableException,
    );
  });

  it('rejects a stored source path outside the upload root', async () => {
    process.env.UPLOADS_DIR = uploadsDir;
    const contentHash = 'a'.repeat(64);
    const prisma = {
      connectionEnabled: true,
      salesOrder: { findFirst: jest.fn().mockResolvedValue({ id: ORDER_ID }) },
      attachment: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'attachment-outside',
          entityType: 'sales_order',
          entityId: ORDER_ID,
          entityLabel: null,
          fileName: 'po.pdf',
          fileSize: 1,
          mimeType: 'application/pdf',
          category: 'other',
          notes: SOURCE_NOTES,
          uploadedBy: 'First Buyer',
          uploadedByUserId: actor.id,
          uploadedAt: new Date(),
          storageKey: path.resolve(uploadsDir, '..', 'outside.pdf'),
          contentHash,
          uploadState: 'ready',
        }),
      },
    };
    const service = new AttachmentsService(
      prisma as any,
      {} as any,
      { getTenantId: () => TENANT_ID } as any,
    );

    await expect(
      service.findReadyCustomerPoSourceAttachment(
        ORDER_ID,
        contentHash,
        SOURCE_NOTES,
        actor,
      ),
    ).rejects.toThrow(ConflictException);
  });
});
