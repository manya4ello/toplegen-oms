import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { AttachmentsService } from './attachments.service';

describe('intake verified source boundary', () => {
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId: 'tenant-u1',
    login: 'synthetic',
    displayName: 'Synthetic',
    roles: [],
    permissions: ['inbox.read', 'sales_order.read'],
  };
  const originalRoot = process.env.UPLOADS_DIR;
  let root: string;
  let service: AttachmentsService;
  let attachment: Record<string, unknown>;
  let manifest: Record<string, unknown>;
  let message: Record<string, unknown>;
  let requireMessageCapability: jest.Mock;
  let findAttachment: jest.Mock;
  let findManifest: jest.Mock;
  let findMessage: jest.Mock;
  let findIntakeSource: jest.Mock;
  const buffer = Buffer.from('unchanged original inbound bytes');
  const expected = {
    fileName: 'original.txt',
    mimeType: 'text/plain',
    fileSize: buffer.length,
    contentHash: createHash('sha256').update(buffer).digest('hex'),
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-source-'));
    process.env.UPLOADS_DIR = root;
    const attachmentId = randomUUID(),
      messageId = randomUUID(),
      threadId = randomUUID();
    const storageKey = path.join(root, 'source.txt');
    fs.writeFileSync(storageKey, buffer);
    attachment = {
      id: attachmentId,
      tenantId: actor.tenantId,
      entityType: 'sales_intake_message',
      entityId: messageId,
      ...expected,
      uploadedByUserId: actor.id,
      uploadState: 'ready',
      storageKey,
    };
    manifest = {
      id: randomUUID(),
      tenantId: actor.tenantId,
      attachmentId,
      messageId,
      threadId,
      status: 'stored',
      actualSize: buffer.length,
      contentHash: expected.contentHash,
      fileName: expected.fileName,
      mimeType: expected.mimeType,
      provider: 'synthetic',
      connectorId: 'synthetic-mailbox',
      providerMessageId: 'provider-message-1',
      providerAttachmentId: 'part-1',
      providerPartPath: '1.1',
      rfcMessageId: '<synthetic@example.invalid>',
    };
    message = { id: messageId, threadId, direction: 'incoming' };
    requireMessageCapability = jest.fn().mockResolvedValue(undefined);
    findAttachment = jest
      .fn()
      .mockImplementation(async (query: { where: Record<string, unknown> }) =>
        Object.entries(query.where).every(
          ([key, value]) => attachment[key] === value,
        )
          ? attachment
          : null,
      );
    findManifest = jest
      .fn()
      .mockImplementation(async (query: { where: Record<string, unknown> }) =>
        Object.entries(query.where).every(
          ([key, value]) => manifest[key] === value,
        )
          ? manifest
          : null,
      );
    findMessage = jest.fn().mockResolvedValue(message);
    findIntakeSource = jest.fn().mockResolvedValue(null);
    service = new AttachmentsService(
      {
        connectionEnabled: true,
        externalIntakeSource: { findFirst: findIntakeSource },
        attachment: { findFirst: findAttachment },
        salesIntakeEmailAttachment: { findFirst: findManifest },
        salesIntakeMessage: { findFirst: findMessage },
        salesOrder: {
          findFirst: jest.fn().mockResolvedValue({ id: 'visible-parent' }),
        },
      } as unknown as PrismaService,
      {} as AuditService,
      { getTenantId: () => actor.tenantId } as TenantContextService,
      undefined,
      { requireMessageCapability } as unknown as EmailConnectorAccessService,
    );
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    if (originalRoot === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = originalRoot;
  });

  it('derives exact provider/message/manifest provenance after mailbox visibility and stored-byte verification', async () => {
    const result = await service.readVerifiedInboundIntakeSource(
      attachment.id as string,
      actor,
      expected,
    );
    expect(result.binary.buffer).toEqual(buffer);
    expect(result.provenance).toMatchObject({
      attachmentId: attachment.id,
      manifestId: manifest.id,
      threadId: manifest.threadId,
      messageId: manifest.messageId,
      provider: manifest.provider,
      providerMessageId: manifest.providerMessageId,
    });
    expect(requireMessageCapability).toHaveBeenCalledWith(
      actor,
      manifest.messageId,
      'read',
    );
  });
  it.each([
    'foreign',
    'not-ready',
    'no-manifest',
    'wrong-message',
    'wrong-size',
    'wrong-hash',
    'wrong-name',
    'corrupt-bytes',
    'mailbox-denied',
    'no-message',
  ])('rejects %s upstream evidence', async (scenario) => {
    if (scenario === 'foreign') attachment.tenantId = 'foreign';
    if (scenario === 'not-ready') attachment.uploadState = 'recoverable';
    if (scenario === 'no-manifest') manifest.status = 'observed';
    if (scenario === 'wrong-message') attachment.entityId = randomUUID();
    if (scenario === 'wrong-size') manifest.actualSize = buffer.length + 1;
    if (scenario === 'wrong-hash') manifest.contentHash = 'f'.repeat(64);
    if (scenario === 'wrong-name') manifest.fileName = 'different.txt';
    if (scenario === 'corrupt-bytes')
      fs.writeFileSync(
        attachment.storageKey as string,
        Buffer.alloc(buffer.length),
      );
    if (scenario === 'mailbox-denied')
      requireMessageCapability.mockRejectedValue(new Error('not visible'));
    if (scenario === 'no-message') findMessage.mockResolvedValue(null);
    await expect(
      service.readVerifiedInboundIntakeSource(
        attachment.id as string,
        actor,
        expected,
      ),
    ).rejects.toThrow();
  });
  it('rejects actual bytes when the caller supplies a different reviewed hash', async () => {
    await expect(
      service.readVerifiedInboundIntakeSource(attachment.id as string, actor, {
        ...expected,
        contentHash: 'e'.repeat(64),
      }),
    ).rejects.toThrow();
  });
  it('requires ready files on the exact checkpointed canonical parent', async () => {
    const id = randomUUID();
    attachment.entityType = 'sales_order';
    attachment.entityId = id;
    await expect(
      service.readVerifiedStoredIntakeSource(
        attachment.id as string,
        actor,
        expected,
        [{ entityType: 'sales_order', entityId: randomUUID() }],
      ),
    ).rejects.toThrow();
    const result = await service.readVerifiedStoredIntakeSource(
      attachment.id as string,
      actor,
      expected,
      [{ entityType: 'sales_order', entityId: id }],
    );
    expect(result.buffer).toEqual(buffer);
  });
  it('refuses retention deletion of a bound intake original without touching its bytes', async () => {
    findIntakeSource.mockResolvedValue({ previewId: randomUUID() });
    await expect(
      service.removeStoredBinaryForRetention(
        attachment.id as string,
        attachment.storageKey as string,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_SOURCE_EVIDENCE_IMMUTABLE',
      }),
    });
    expect(fs.readFileSync(attachment.storageKey as string)).toEqual(buffer);
  });
  it('refuses verified intake reads through an upload-root link to an outside file', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-outside-'));
    const linked = path.join(root, 'linked');
    fs.writeFileSync(path.join(outside, 'source.txt'), buffer);
    fs.symlinkSync(
      outside,
      linked,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    attachment.storageKey = path.join(linked, 'source.txt');
    try {
      await expect(
        service.readVerifiedInboundIntakeSource(
          attachment.id as string,
          actor,
          expected,
        ),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'INTAKE_SOURCE_PATH_OUTSIDE_STORAGE',
        }),
      });
      expect(fs.readFileSync(path.join(outside, 'source.txt'))).toEqual(buffer);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
