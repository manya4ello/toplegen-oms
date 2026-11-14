/**
 * Storage-quota enforcement on real uploads (BUG-159) regression gate.
 *
 * StorageQuotaGuard read request.body.fileSize, which is absent for multipart
 * uploads at guard time (before multer) → checkAndReserve was never called and
 * any tenant could blow past its quota. Enforcement now lives inside
 * uploadBinary() using the real parsed file.size.
 */

jest.mock('node:fs', () => {
  const files = new Map<string, Buffer>();
  const read = (file: string) => {
    const bytes = files.get(file);
    if (!bytes) throw Object.assign(new Error('File not found'), { code: 'ENOENT' });
    return bytes;
  };
  return {
    mkdirSync: jest.fn(),
    writeFileSync: jest.fn((file: string, bytes: Buffer) => files.set(file, Buffer.from(bytes))),
    renameSync: jest.fn((from: string, to: string) => { files.set(to, read(from)); files.delete(from); }),
    unlinkSync: jest.fn((file: string) => { read(file); files.delete(file); }),
    existsSync: jest.fn((file: string) => files.has(file)),
    statSync: jest.fn((file: string) => ({ size: read(file).length, isFile: () => true })),
    readFileSync: jest.fn((file: string) => read(file)),
  };
});

import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { AttachmentsService } from './attachments.service';
import type { AuthUser } from '../auth/auth.types';

const COMPANY_ID = '10000000-0000-0000-0000-000000000001';

const actor = {
  id: 'u',
  tenantId: 'tenant-1',
  login: 'a',
  displayName: 'A',
  permissions: ['companies.write'],
} as unknown as AuthUser;

function makeFile(size: number): Express.Multer.File {
  return {
    originalname: 'doc.txt',
    mimetype: 'text/plain',
    size,
    buffer: Buffer.alloc(size, 'x'),
  } as unknown as Express.Multer.File;
}

function makeService(quotaBytes = 1_000_000n) {
  const rows: Array<Record<string, any>> = [];
  let usedBytes = 0n;
  const prisma: Record<string, any> = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn(),
    attachment: {
      create: jest.fn(async ({ data }) => {
        rows.push({ ...data, uploadedAt: new Date() });
        return data;
      }),
      findFirst: jest.fn(
        async ({ where }) =>
          rows.find((row) =>
            Object.entries(where).every(([key, value]) => row[key] === value),
          ) ?? null,
      ),
      updateMany: jest.fn(async ({ where, data }) => {
        const row = rows.find((candidate) =>
          Object.entries(where).every(
            ([key, value]) => candidate[key] === value,
          ),
        );
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      deleteMany: jest.fn(async ({ where }) => {
        const index = rows.findIndex((row) =>
          Object.entries(where).every(([key, value]) => row[key] === value),
        );
        if (index < 0) return { count: 0 };
        rows.splice(index, 1);
        return { count: 1 };
      }),
    },
    crmCompany: {
      findFirst: jest.fn().mockResolvedValue({ id: COMPANY_ID }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join(' ');
        if (sql.includes('pg_advisory_xact_lock')) return 1;
        const size = BigInt(values[0] as bigint);
        if (sql.includes('GREATEST')) {
          usedBytes = usedBytes > size ? usedBytes - size : 0n;
          return 1;
        }
        if (usedBytes + size > quotaBytes) return 0;
        usedBytes += size;
        return 1;
      },
    ),
  };
  let transactionTail = Promise.resolve();
  prisma.$transaction = jest.fn((operation) => {
    const result = transactionTail.then(async () => {
      const rowSnapshot = rows.map((row) => ({ ...row }));
      const usageSnapshot = usedBytes;
      try {
        return await operation(prisma);
      } catch (error) {
        rows.splice(0, rows.length, ...rowSnapshot);
        usedBytes = usageSnapshot;
        throw error;
      }
    });
    transactionTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  });
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const tenant = { getTenantId: () => 'tenant-1' };
  const storageQuota = {
    notifyIfNearQuota: jest.fn().mockResolvedValue(undefined),
  };
  const service = new AttachmentsService(
    prisma as any,
    audit as any,
    tenant as any,
    storageQuota as any,
  );
  (service as unknown as { cachedTenantId: string }).cachedTenantId =
    'tenant-1';
  return {
    service,
    prisma,
    rows,
    storageQuota,
    getUsedBytes: () => usedBytes,
  };
}

const input = { entityType: 'company' as const, entityId: COMPANY_ID };

describe('Attachment upload storage-quota enforcement (BUG-159)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('reserves the REAL parsed file.size before writing', async () => {
    const probe = makeService();

    await probe.service.uploadBinary(input, makeFile(12345), actor);

    expect(probe.getUsedBytes()).toBe(12345n);
    expect(probe.rows).toHaveLength(1);
    const calls = probe.prisma.$executeRaw.mock.calls as [TemplateStringsArray, ...unknown[]][];
    const locks = calls.filter(([sql]) => sql.join(' ').includes('pg_advisory_xact_lock'));
    const quotaWrites = calls.filter(([sql]) => sql.join(' ').includes('UPDATE "tenants"'));
    expect(locks).toHaveLength(1);
    expect(quotaWrites).toHaveLength(1);
    expect(quotaWrites[0]?.slice(1)).toEqual([12345n, 'tenant-1', 12345n]);
    expect(calls).toHaveLength(locks.length + quotaWrites.length);
    expect(probe.storageQuota.notifyIfNearQuota).toHaveBeenCalledTimes(1);
    expect(fs.writeFileSync).toHaveBeenCalledTimes(1);
  });

  it('rolls back the row and removes the file when an unkeyed upload exceeds quota', async () => {
    const probe = makeService(100n);

    await expect(
      probe.service.uploadBinary(input, makeFile(999_999), actor),
    ).rejects.toThrow(BadRequestException);

    expect(probe.getUsedBytes()).toBe(0n);
    expect(probe.rows).toHaveLength(0);
    expect(probe.storageQuota.notifyIfNearQuota).not.toHaveBeenCalled();
    expect(fs.writeFileSync).toHaveBeenCalledTimes(1);
    expect(fs.unlinkSync).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent unkeyed reservations and never loses an increment', async () => {
    const enough = makeService(20n);
    const enoughResults = await Promise.allSettled([
      enough.service.uploadBinary(input, makeFile(7), actor),
      enough.service.uploadBinary(input, makeFile(7), actor),
    ]);
    expect(enoughResults.every((result) => result.status === 'fulfilled')).toBe(
      true,
    );
    expect(enough.rows).toHaveLength(2);
    expect(enough.getUsedBytes()).toBe(14n);

    const limited = makeService(10n);
    const limitedResults = await Promise.allSettled([
      limited.service.uploadBinary(input, makeFile(7), actor),
      limited.service.uploadBinary(input, makeFile(7), actor),
    ]);
    expect(
      limitedResults.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(limited.rows).toHaveLength(1);
    expect(limited.getUsedBytes()).toBe(7n);
  });

  it('accounts a keyed increment racing with an attachment delete release', async () => {
    const probe = makeService(20n);
    const operation = (key: string) => ({
      keyHash: createHash('sha256').update(key).digest('hex'),
      requestHash: createHash('sha256').update(`request:${key}`).digest('hex'),
      contentHash: createHash('sha256')
        .update(makeFile(7).buffer)
        .digest('hex'),
    });
    const first = await probe.service.uploadBinary(
      input,
      makeFile(7),
      actor,
      operation('first'),
    );
    expect(probe.getUsedBytes()).toBe(7n);

    const results = await Promise.allSettled([
      probe.service.uploadBinary(
        input,
        makeFile(7),
        actor,
        operation('second'),
      ),
      probe.service.deleteAttachment(first.id, actor),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
    }

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    expect(probe.rows).toHaveLength(1);
    expect(probe.getUsedBytes()).toBe(7n);
  });
});
