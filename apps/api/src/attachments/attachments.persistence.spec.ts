jest.mock('node:fs', () => ({
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  renameSync: jest.fn(),
  unlinkSync: jest.fn(),
  existsSync: jest.fn().mockReturnValue(true),
  statSync: jest.fn().mockReturnValue({ size: 10, isFile: () => true }),
  readFileSync: jest.fn().mockReturnValue(Buffer.from('request123')),
}));

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { AttachmentsService } from './attachments.service';
import type { AuthUser } from '../auth/auth.types';
import type { AttachmentRecord } from './attachments.types';

const COMPANY_ID = '10000000-0000-0000-0000-000000000001';

const actor = {
  id: 'user-1',
  tenantId: 'tenant-1',
  login: 'user@example.com',
  displayName: 'User',
  roles: [],
  permissions: ['companies.write'],
} as AuthUser;

function makeRecord(storageKey: string | null = null): AttachmentRecord {
  return {
    id: 'attachment-1',
    entityType: 'company',
    entityId: COMPANY_ID,
    entityLabel: null,
    fileName: 'request.txt',
    fileSize: 10,
    mimeType: 'text/plain',
    category: 'other',
    notes: null,
    uploadedBy: 'User',
    uploadedByUserId: 'user-1',
    uploadedAt: '2026-07-11T00:00:00.000Z',
    storageKey,
  };
}

function makeService(
  options: {
    createError?: Error;
    deleteError?: Error;
    deleteErrorOnce?: Error;
    attachments?: AttachmentRecord[];
    initialStorageUsedBytes?: bigint;
    receiptEvidence?: { id: string; status: string } | null;
  } = {},
) {
  let storageUsedBytes = options.initialStorageUsedBytes ?? 0n;
  const storageQuotaBytes = 1_000_000n;
  const prisma: Record<string, any> = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn(),
    attachment: {
      findMany: jest.fn().mockResolvedValue(options.attachments ?? []),
      findFirst: jest.fn().mockResolvedValue(null),
      create: options.createError
        ? jest.fn().mockRejectedValue(options.createError)
        : jest.fn().mockResolvedValue(undefined),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: options.deleteError
        ? jest.fn().mockRejectedValue(options.deleteError)
        : options.deleteErrorOnce
          ? jest
              .fn()
              .mockRejectedValueOnce(options.deleteErrorOnce)
              .mockResolvedValue({ count: 1 })
          : jest.fn().mockResolvedValue({ count: 1 }),
    },
    procPurchaseOrderReceiptImport: {
      findFirst: jest.fn().mockResolvedValue(options.receiptEvidence ?? null),
    },
    salesRfq: { findFirst: jest.fn() },
    crmCompany: { findFirst: jest.fn().mockResolvedValue({ id: COMPANY_ID }) },
    tenant: {
      findUniqueOrThrow: jest.fn(async () => ({
        storageUsedBytes,
        storageQuotaBytes: 1_000_000n,
      })),
      update: jest.fn(async ({ data }) => {
        storageUsedBytes = data.storageUsedBytes;
        return { storageUsedBytes };
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join(' ');
        if (sql.includes('pg_advisory_xact_lock')) return 1;
        const size = BigInt(values[0] as bigint);
        if (sql.includes('GREATEST')) {
          storageUsedBytes =
            storageUsedBytes > size ? storageUsedBytes - size : 0n;
          return 1;
        }
        if (storageUsedBytes + size > storageQuotaBytes) return 0;
        storageUsedBytes += size;
        return 1;
      },
    ),
  };
  prisma.$transaction = jest.fn(async (operation) => operation(prisma));
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const tenant = { getTenantId: jest.fn().mockReturnValue('tenant-1') };
  const quota = {
    checkAndReserve: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const service = new AttachmentsService(
    prisma as never,
    audit as never,
    tenant as never,
  );
  (service as unknown as { attachments: AttachmentRecord[] }).attachments =
    options.attachments ?? [];
  (service as unknown as { cachedTenantId: string }).cachedTenantId =
    'tenant-1';
  return {
    service,
    prisma,
    audit,
    quota,
    getStorageUsedBytes: () => storageUsedBytes,
  };
}

describe('AttachmentsService durable persistence ordering', () => {
  beforeEach(() => jest.clearAllMocks());

  it('does not mutate cache or audit when metadata persistence fails', async () => {
    const { service, audit, prisma, getStorageUsedBytes } = makeService({
      createError: new Error('database unavailable'),
    });

    await expect(
      service.registerAttachment(
        {
          entityType: 'company',
          entityId: COMPANY_ID,
          fileName: 'request.txt',
          fileSize: 10,
          mimeType: 'text/plain',
        },
        actor,
      ),
    ).rejects.toThrow('database unavailable');

    expect(
      (service as unknown as { attachments: AttachmentRecord[] }).attachments,
    ).toEqual([]);
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(getStorageUsedBytes()).toBe(0n);
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('cleans up the file and reserved quota when binary metadata persistence fails', async () => {
    const { service, prisma, getStorageUsedBytes } = makeService({
      createError: new Error('database unavailable'),
    });
    const file = {
      originalname: 'request.txt',
      mimetype: 'text/plain',
      size: 10,
      buffer: Buffer.from('request123'),
    } as Express.Multer.File;

    await expect(
      service.uploadBinary(
        { entityType: 'company', entityId: COMPANY_ID },
        file,
        actor,
      ),
    ).rejects.toThrow('database unavailable');

    expect(
      (service as unknown as { attachments: AttachmentRecord[] }).attachments,
    ).toEqual([]);
    expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
    // Storage locking precedes create. No quota mutation may follow a failed
    // durable create; permit only the advisory lock SQL, not arbitrary raw SQL.
    expect(prisma.$executeRaw.mock.calls.every(([sql]: [TemplateStringsArray]) =>
      sql.join(' ').includes('pg_advisory_xact_lock'))).toBe(true);
    expect(getStorageUsedBytes()).toBe(0n);
  });

  it('keeps cache, file, quota and audit unchanged when durable delete fails', async () => {
    const probe = makeService({
      deleteError: new Error('database unavailable'),
    });
    const uploadsDir = (probe.service as unknown as { uploadsDir: string })
      .uploadsDir;
    const existing = makeRecord(
      path.join(
        uploadsDir,
        'attachments',
        'tenant-1',
        'company',
        COMPANY_ID,
        'request.txt',
      ),
    );
    (
      probe.service as unknown as { attachments: AttachmentRecord[] }
    ).attachments = [existing];

    await expect(
      probe.service.deleteAttachment('attachment-1', actor),
    ).rejects.toThrow('database unavailable');

    expect(
      (probe.service as unknown as { attachments: AttachmentRecord[] })
        .attachments,
    ).toEqual([existing]);
    expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
    expect(probe.quota.release).not.toHaveBeenCalled();
    expect(probe.audit.recordEvent).not.toHaveBeenCalled();
  });

  it('releases reserved quota when deleting a metadata-only attachment', async () => {
    const existing = makeRecord(null);
    const probe = makeService({
      attachments: [existing],
      initialStorageUsedBytes: BigInt(existing.fileSize),
    });

    await expect(
      probe.service.deleteAttachment(existing.id, actor),
    ).resolves.toEqual({ ok: true });

    expect(probe.getStorageUsedBytes()).toBe(0n);
    expect(probe.prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('keeps applied PO receipt evidence bytes, row, quota and cache immutable', async () => {
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    const existing = makeRecord(
      path.join(uploadsDir, 'attachments', actor.tenantId, 'company', COMPANY_ID, 'receipt.xlsx'),
    );
    const probe = makeService({
      attachments: [existing],
      initialStorageUsedBytes: BigInt(existing.fileSize),
      receiptEvidence: { id: 'receipt-import-1', status: 'applied' },
    });

    await expect(probe.service.deleteAttachment(existing.id, actor)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PO_RECEIPT_EVIDENCE_IMMUTABLE' }),
    });

    expect(fs.unlinkSync).not.toHaveBeenCalled();
    expect(probe.prisma.attachment.deleteMany).not.toHaveBeenCalled();
    expect(probe.getStorageUsedBytes()).toBe(BigInt(existing.fileSize));
    expect((probe.service as unknown as { attachments: AttachmentRecord[] }).attachments).toEqual([existing]);
  });

  it('blocks retention from purging an applied PO receipt source workbook', async () => {
    const existing = makeRecord(path.resolve(process.cwd(), 'uploads', 'receipt.xlsx'));
    const probe = makeService({
      attachments: [existing],
      receiptEvidence: { id: 'receipt-import-1', status: 'applied' },
    });

    await expect(
      probe.service.removeStoredBinaryForRetention(existing.id, existing.storageKey),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PO_RECEIPT_EVIDENCE_IMMUTABLE' }),
    });
  });

  it('keeps row, quota and cache retryable when file deletion is busy', async () => {
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    const existing = makeRecord(
      path.join(
        uploadsDir,
        'attachments',
        actor.tenantId,
        'company',
        COMPANY_ID,
        'request.txt',
      ),
    );
    const probe = makeService({
      attachments: [existing],
      initialStorageUsedBytes: BigInt(existing.fileSize),
    });
    jest.mocked(fs.unlinkSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('file busy'), { code: 'EBUSY' });
    });

    await expect(
      probe.service.deleteAttachment(existing.id, actor),
    ).rejects.toThrow('file busy');
    expect(probe.prisma.attachment.deleteMany).not.toHaveBeenCalled();
    expect(probe.getStorageUsedBytes()).toBe(BigInt(existing.fileSize));
    expect(
      (probe.service as unknown as { attachments: AttachmentRecord[] })
        .attachments,
    ).toEqual([existing]);

    await expect(
      probe.service.deleteAttachment(existing.id, actor),
    ).resolves.toEqual({ ok: true });
    expect(probe.getStorageUsedBytes()).toBe(0n);
    expect(
      (probe.service as unknown as { attachments: AttachmentRecord[] })
        .attachments,
    ).toEqual([]);
  });

  it('retries the DB teardown after the file was removed', async () => {
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    const existing = makeRecord(
      path.join(
        uploadsDir,
        'attachments',
        actor.tenantId,
        'company',
        COMPANY_ID,
        'request.txt',
      ),
    );
    const probe = makeService({
      attachments: [existing],
      initialStorageUsedBytes: BigInt(existing.fileSize),
      deleteErrorOnce: new Error('database unavailable'),
    });
    jest
      .mocked(fs.unlinkSync)
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('already removed'), { code: 'ENOENT' });
      });

    await expect(
      probe.service.deleteAttachment(existing.id, actor),
    ).rejects.toThrow('database unavailable');
    expect(probe.getStorageUsedBytes()).toBe(BigInt(existing.fileSize));
    expect(
      (probe.service as unknown as { attachments: AttachmentRecord[] })
        .attachments,
    ).toEqual([existing]);

    await expect(
      probe.service.deleteAttachment(existing.id, actor),
    ).resolves.toEqual({ ok: true });
    expect(probe.getStorageUsedBytes()).toBe(0n);
  });

  it('cleans a partial keyed write and retries through the same deterministic path', async () => {
    const probe = makeService();
    const file = {
      originalname: 'request.txt',
      mimetype: 'text/plain',
      size: 10,
      buffer: Buffer.from('request123'),
    } as Express.Multer.File;
    const operation = {
      keyHash: 'a'.repeat(64),
      requestHash: 'b'.repeat(64),
      contentHash: createHash('sha256').update(file.buffer).digest('hex'),
    };
    jest
      .mocked(fs.existsSync)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    jest.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw new Error('simulated partial write');
    });

    await expect(
      probe.service.uploadBinary(
        { entityType: 'company', entityId: COMPANY_ID },
        file,
        actor,
        operation,
      ),
    ).rejects.toThrow('simulated partial write');
    const failedPath = jest.mocked(fs.writeFileSync).mock.calls[0]?.[0];

    await expect(
      probe.service.uploadBinary(
        { entityType: 'company', entityId: COMPANY_ID },
        file,
        actor,
        operation,
      ),
    ).resolves.toMatchObject({ entityType: 'company' });
    expect(fs.unlinkSync).toHaveBeenCalledWith(failedPath);
    expect(fs.renameSync).toHaveBeenCalledTimes(1);
    expect(probe.quota.checkAndReserve).not.toHaveBeenCalled();
    expect(probe.quota.release).not.toHaveBeenCalled();
    expect(probe.getStorageUsedBytes()).toBe(BigInt(file.size));
  });

  it('does not delete the winning file when an identical keyed upload loses the DB race', async () => {
    const duplicate = Object.assign(new Error('duplicate'), { code: 'P2002' });
    const probe = makeService({ createError: duplicate });
    const operation = {
      keyHash: 'c'.repeat(64),
      requestHash: 'd'.repeat(64),
      contentHash: createHash('sha256')
        .update(Buffer.from('request123'))
        .digest('hex'),
    };
    const uploadsDir = (probe.service as unknown as { uploadsDir: string })
      .uploadsDir;
    const operationToken = createHash('sha256')
      .update(`${actor.id}:${operation.keyHash}`, 'utf8')
      .digest('hex');
    const existing = makeRecord(
      path.resolve(
        uploadsDir,
        'attachments',
        actor.tenantId,
        'company',
        COMPANY_ID,
        `operation-${operationToken}.upload`,
      ),
    );
    jest
      .mocked(probe.prisma.attachment.findFirst)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...existing,
        uploadedAt: new Date(existing.uploadedAt),
        operationRequestHash: operation.requestHash,
        contentHash: operation.contentHash,
      });
    const file = {
      originalname: existing.fileName,
      mimetype: existing.mimeType,
      size: existing.fileSize,
      buffer: Buffer.from('request123'),
    } as Express.Multer.File;

    await expect(
      probe.service.uploadBinary(
        { entityType: 'company', entityId: COMPANY_ID },
        file,
        actor,
        operation,
      ),
    ).resolves.toMatchObject({ id: existing.id });

    expect(fs.unlinkSync).not.toHaveBeenCalled();
    expect(probe.quota.checkAndReserve).not.toHaveBeenCalled();
    expect(probe.quota.release).not.toHaveBeenCalled();
  });
});
