/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { AttachmentsService } from './attachments.service';

describe('AttachmentsService verified evidence read', () => {
  let root: string;
  let findFirst: jest.Mock;
  let findResponse: jest.Mock;
  let findManifest: jest.Mock;
  let service: AttachmentsService;
  const originalUploadsDir = process.env.UPLOADS_DIR;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'supplier-evidence-'));
    process.env.UPLOADS_DIR = root;
    findFirst = jest.fn();
    findResponse = jest.fn();
    findManifest = jest.fn();
    const prisma = {
      connectionEnabled: true,
      attachment: { findFirst },
      procSupplierResponse: { findFirst: findResponse },
      salesIntakeEmailAttachment: { findFirst: findManifest },
    } as unknown as PrismaService;
    service = new AttachmentsService(
      prisma,
      { recordEvent: jest.fn() } as unknown as AuditService,
      { getTenantId: () => 'tenant-a' } as TenantContextService,
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    process.env.UPLOADS_DIR = originalUploadsDir;
  });

  function row(buffer: Buffer, storageKey = path.join(root, 'evidence.bin')) {
    fs.writeFileSync(storageKey, buffer);
    return {
      id: 'attachment-a',
      tenantId: 'tenant-a',
      entityType: 'proc_supplier_response',
      entityId: 'response-a',
      fileName: 'quote.txt',
      fileSize: buffer.length,
      mimeType: 'text/plain',
      contentHash: createHash('sha256').update(buffer).digest('hex'),
      uploadedByUserId: 'user-a',
      storageKey,
      uploadState: 'ready',
    };
  }

  function readEmailEvidence(input: {
    attachmentId: string;
    responseId: string;
    expectedSize?: number;
    expectedHash?: string;
  }) {
    return (
      service.readVerifiedEvidenceBinary as unknown as (
        value: typeof input & { kind: 'email_attachment' },
      ) => ReturnType<AttachmentsService['readVerifiedEvidenceBinary']>
    )({ ...input, kind: 'email_attachment' });
  }

  it('returns bytes only after tenant, parent, path, size and SHA-256 agree', async () => {
    const buffer = Buffer.from('SKU-1,10,USD 5');
    findFirst.mockResolvedValue(row(buffer));
    await expect(
      service.readVerifiedEvidenceBinary({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
        kind: 'uploaded_file',
        expectedSize: buffer.length,
        expectedHash: createHash('sha256').update(buffer).digest('hex'),
      }),
    ).resolves.toMatchObject({
      tenantId: 'tenant-a',
      entityType: 'proc_supplier_response',
      entityId: 'response-a',
      buffer,
    });
    expect(findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({
        tenantId: 'tenant-a',
        entityType: 'proc_supplier_response',
        entityId: 'response-a',
        uploadState: 'ready',
      }),
    });
  });

  it('rejects a cross-tenant or wrong-parent row through the scoped lookup', async () => {
    findFirst.mockResolvedValue(null);
    await expect(
      service.readVerifiedEvidenceBinary({
        attachmentId: 'attachment-b',
        responseId: 'response-a',
        kind: 'uploaded_file',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('accepts inbound email evidence only through the exact response message and stored manifest chain', async () => {
    const buffer = Buffer.from('EMAIL-SKU-1,10,USD 5');
    const emailRow = {
      ...row(buffer),
      entityType: 'sales_intake_message',
      entityId: 'message-a',
    };
    findResponse.mockResolvedValue({
      sourceKind: 'email',
      sourceAuthenticity: 'provider_observed',
      sourceThreadId: 'thread-a',
      sourceMessageId: 'message-a',
    });
    findManifest.mockResolvedValue({
      threadId: 'thread-a',
      messageId: 'message-a',
      attachmentId: 'attachment-a',
      status: 'stored',
      actualSize: buffer.length,
      contentHash: emailRow.contentHash,
    });
    findFirst.mockResolvedValue(emailRow);

    await expect(
      readEmailEvidence({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
        expectedSize: buffer.length,
        expectedHash: emailRow.contentHash,
      }),
    ).resolves.toMatchObject({
      entityType: 'sales_intake_message',
      entityId: 'message-a',
      buffer,
    });
    expect(findResponse).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: 'response-a',
        tenantId: 'tenant-a',
        sourceKind: 'email',
        sourceAuthenticity: 'provider_observed',
      }),
      select: {
        sourceThreadId: true,
        sourceMessageId: true,
      },
    });
    expect(findManifest).toHaveBeenCalledWith({
      where: expect.objectContaining({
        tenantId: 'tenant-a',
        threadId: 'thread-a',
        messageId: 'message-a',
        attachmentId: 'attachment-a',
        status: 'stored',
      }),
      select: expect.any(Object),
    });
  });

  it('rejects inbound email evidence when the response points at another message', async () => {
    const buffer = Buffer.from('EMAIL-SKU-2');
    findResponse.mockResolvedValue({
      sourceThreadId: 'thread-a',
      sourceMessageId: 'message-b',
    });
    findFirst.mockResolvedValue({
      ...row(buffer),
      entityType: 'sales_intake_message',
      entityId: 'message-a',
    });
    findManifest.mockResolvedValue(null);

    await expect(
      readEmailEvidence({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects inbound email evidence when manifest byte snapshots drift', async () => {
    const buffer = Buffer.from('EMAIL-SKU-3');
    const emailRow = {
      ...row(buffer),
      entityType: 'sales_intake_message',
      entityId: 'message-a',
    };
    findResponse.mockResolvedValue({
      sourceThreadId: 'thread-a',
      sourceMessageId: 'message-a',
    });
    findFirst.mockResolvedValue(emailRow);
    findManifest.mockResolvedValue({
      actualSize: buffer.length + 1,
      contentHash: emailRow.contentHash,
    });

    await expect(
      readEmailEvidence({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_EMAIL_MANIFEST_MISMATCH',
      }),
    });
  });

  it('rejects paths outside the configured upload root', async () => {
    const outside = path.join(os.tmpdir(), `outside-${Date.now()}.bin`);
    const buffer = Buffer.from('evidence');
    findFirst.mockResolvedValue(row(buffer, outside));
    await expect(
      service.readVerifiedEvidenceBinary({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
        kind: 'uploaded_file',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
      }),
    });
    fs.rmSync(outside, { force: true });
  });

  it('rejects on-disk size drift and row/artifact hash drift without truncation', async () => {
    const buffer = Buffer.from('evidence');
    const sizeDrift = row(buffer);
    sizeDrift.fileSize += 1;
    findFirst.mockResolvedValue(sizeDrift);
    await expect(
      service.readVerifiedEvidenceBinary({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
        kind: 'uploaded_file',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    const correct = row(buffer);
    correct.contentHash = '0'.repeat(64);
    findFirst.mockResolvedValue(correct);
    await expect(
      service.readVerifiedEvidenceBinary({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
        kind: 'uploaded_file',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_HASH_MISMATCH',
      }),
    });

    findFirst.mockResolvedValue(row(buffer));
    await expect(
      service.readVerifiedEvidenceBinary({
        attachmentId: 'attachment-a',
        responseId: 'response-a',
        kind: 'uploaded_file',
        expectedHash: 'f'.repeat(64),
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SUPPLIER_EVIDENCE_HASH_MISMATCH',
      }),
    });
  });

  it('removes retained bytes idempotently only inside the upload root', async () => {
    const safe = path.join(root, 'expired.bin');
    fs.writeFileSync(safe, 'expired');

    await expect(
      service.removeStoredBinaryForRetention('attachment-a', safe),
    ).resolves.toBeUndefined();
    expect(fs.existsSync(safe)).toBe(false);
    await expect(
      service.removeStoredBinaryForRetention('attachment-a', safe),
    ).resolves.toBeUndefined();
  });

  it('refuses retention deletion outside the upload root', async () => {
    const outside = path.join(
      os.tmpdir(),
      `retention-outside-${Date.now()}.bin`,
    );
    fs.writeFileSync(outside, 'preserve');
    try {
      await expect(
        service.removeStoredBinaryForRetention('attachment-a', outside),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
        }),
      });
      expect(fs.readFileSync(outside, 'utf8')).toBe('preserve');
    } finally {
      fs.rmSync(outside, { force: true });
    }
  });

  it('refuses retention deletion through a linked parent directory', async () => {
    const outsideDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'retention-link-'),
    );
    const outside = path.join(outsideDir, 'preserve.bin');
    const linkedDir = path.join(root, 'linked');
    fs.writeFileSync(outside, 'preserve');
    fs.symlinkSync(
      outsideDir,
      linkedDir,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    try {
      await expect(
        service.removeStoredBinaryForRetention(
          'attachment-a',
          path.join(linkedDir, 'preserve.bin'),
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
        }),
      });
      expect(fs.readFileSync(outside, 'utf8')).toBe('preserve');
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
