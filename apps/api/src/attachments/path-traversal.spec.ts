/**
 * BUG-129 — attachment path-traversal / arbitrary-file-read regression gate.
 *
 * Original hole: registerAttachment took `storageKey` from the request body and
 * getBinary did fs.readFileSync(storageKey) with no confinement, so any logged-in
 * user could register `storageKey:"/srv/example-app/.env.production"` and download
 * the raw file (AUTH_SESSION_SECRET, DATABASE_URL, …).
 *
 * Fix: storageKey is never accepted from clients (server-only, set by
 * uploadBinary); every on-disk read/delete goes through resolveWithinUploads,
 * which confines the path to uploadsDir.
 */

jest.mock('node:fs', () => ({
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  unlinkSync: jest.fn(),
  existsSync: jest.fn().mockReturnValue(true),
  readFileSync: jest.fn().mockReturnValue(Buffer.from('TOP SECRET')),
}));

import * as fs from 'node:fs';
import * as path from 'node:path';
import { AttachmentsService } from './attachments.service';
import type { AuthUser } from '../auth/auth.types';
import type { AttachmentRecord } from './attachments.types';

const COMPANY_ID = '10000000-0000-0000-0000-000000000001';

const actor = {
  id: 'u',
  tenantId: 'tenant-1',
  login: 'a',
  displayName: 'A',
  permissions: ['companies.read', 'companies.write'],
} as unknown as AuthUser;

function makeService(): AttachmentsService {
  const prisma: Record<string, any> = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn(),
    attachment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(async ({ where }) =>
        where.id === 'att-1' && where.tenantId === 'tenant-1'
          ? { id: 'att-1', tenantId: 'tenant-1', piiErasureOperationId: null }
          : null,
      ),
      create: jest.fn().mockResolvedValue(undefined),
    },
    crmCompany: {
      findFirst: jest.fn().mockResolvedValue({ id: COMPANY_ID }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  prisma.$transaction = jest.fn(async (operation) => operation(prisma));
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const tenant = { getTenantId: () => 'tenant-1' };
  return new AttachmentsService(
    prisma as never,
    audit as never,
    tenant as never,
  );
}

function makeRecord(over: Partial<AttachmentRecord>): AttachmentRecord {
  return {
    id: 'att-1',
    entityType: 'company',
    entityId: COMPANY_ID,
    entityLabel: null,
    fileName: 'doc.pdf',
    fileSize: 10,
    mimeType: 'application/pdf',
    category: 'other',
    notes: null,
    uploadedBy: 'A',
    uploadedByUserId: 'u',
    uploadedAt: '2026-01-01T00:00:00.000Z',
    storageKey: null,
    ...over,
  } as AttachmentRecord;
}

function seed(service: AttachmentsService, record: AttachmentRecord) {
  (service as unknown as { attachments: AttachmentRecord[] }).attachments = [
    record,
  ];
  // Match the tenant so ensureCache() is a no-op and keeps our seeded array.
  (service as unknown as { cachedTenantId: string }).cachedTenantId =
    'tenant-1';
}

describe('Attachment path-traversal hardening (BUG-129)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('registerAttachment ignores a client-supplied storageKey (stored null)', async () => {
    const service = makeService();
    const malicious = {
      entityType: 'company',
      entityId: COMPANY_ID,
      fileName: 'x.pdf',
      fileSize: 10,
      mimeType: 'application/pdf',
      // attacker tries to smuggle an on-disk path through the JSON body
      storageKey: '/srv/example-app/.env.production',
    } as never;

    const rec = await service.registerAttachment(malicious, actor);

    expect(rec.storageKey).toBeNull();
  });

  it('rejects an entity id that would escape the verified entity directory before writing', async () => {
    const service = makeService();
    const file = {
      originalname: 'doc.pdf',
      mimetype: 'application/pdf',
      size: 10,
      buffer: Buffer.from('document'),
    } as Express.Multer.File;

    await expect(
      service.uploadBinary(
        { entityType: 'company', entityId: '../../foreign-tenant' },
        file,
        actor,
      ),
    ).rejects.toThrow();

    expect(fs.mkdirSync).not.toHaveBeenCalled();
    expect(fs.writeFileSync).not.toHaveBeenCalled();
  });

  it('getBinary refuses an absolute storageKey outside uploadsDir', async () => {
    const service = makeService();
    seed(service, makeRecord({ storageKey: '/srv/example-app/.env.production' }));

    const result = await service.getBinary('att-1', actor);

    expect(result).toBeNull();
    expect(fs.readFileSync).not.toHaveBeenCalled();
  });

  it('getBinary refuses a storageKey that traverses out of uploadsDir', async () => {
    const service = makeService();
    const uploadsDir = (service as unknown as { uploadsDir: string })
      .uploadsDir;
    const traversal = path.join(uploadsDir, '..', '..', '..', 'etc', 'passwd');
    seed(service, makeRecord({ storageKey: traversal }));

    const result = await service.getBinary('att-1', actor);

    expect(result).toBeNull();
    expect(fs.readFileSync).not.toHaveBeenCalled();
  });

  it('getBinary serves a legitimate file that resolves inside uploadsDir', async () => {
    const service = makeService();
    const uploadsDir = (service as unknown as { uploadsDir: string })
      .uploadsDir;
    const safe = path.join(
      uploadsDir,
      'attachments',
      'tenant-1',
      'company',
      COMPANY_ID,
      'doc.pdf',
    );
    seed(service, makeRecord({ storageKey: safe }));

    const result = await service.getBinary('att-1', actor);

    expect(result).not.toBeNull();
    expect(fs.readFileSync).toHaveBeenCalledWith(path.resolve(safe));
  });
});
