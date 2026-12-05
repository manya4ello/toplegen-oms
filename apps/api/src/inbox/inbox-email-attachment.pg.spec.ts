import { DOCX_MIME_TYPE } from '../common/bounded-docx-admission';
import { InboxEmailAttachmentService } from './inbox-email-attachment.service';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import { LegacyWordError } from '../common/legacy-word-native';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConflictException } from '@nestjs/common';
import { google, type gmail_v1 } from 'googleapis';
import { PrismaService } from '../database/prisma.service';
import { InboundEmailAttachmentStorageService } from '../attachments/inbound-email-attachment-storage.service';
import { GmailConnectorAdapter } from '../email/gmail-connector.adapter';
import type { IncomingEmailData } from '../email/email.types';
import { CaptureService } from '../capture/capture.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { InboxService } from './inbox.service';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function crc32(data: Buffer): number {
  let value = 0xffffffff;
  for (const byte of data) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function docx(body: string, extra: Array<[string, string]> = [], namespace = WORD): Buffer {
  const entries: Array<[string, string]> = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'],
    ['word/document.xml', `<w:document xmlns:w="${namespace}"><w:body>${body}</w:body></w:document>`], ...extra,
  ];
  const locals: Buffer[] = []; const directory: Buffer[] = []; let offset = 0;
  for (const [path, xml] of entries) {
    const name = Buffer.from(path); const data = Buffer.from(xml); const crc = crc32(data);
    const local = Buffer.alloc(30 + name.length); local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); name.copy(local, 30);
    const row = Buffer.alloc(46 + name.length); row.writeUInt32LE(0x02014b50); row.writeUInt16LE(20, 4); row.writeUInt16LE(20, 6);
    row.writeUInt32LE(crc, 16); row.writeUInt32LE(data.length, 20); row.writeUInt32LE(data.length, 24);
    row.writeUInt16LE(name.length, 28); row.writeUInt32LE(offset, 42); name.copy(row, 46);
    locals.push(local, data); directory.push(row); offset += local.length + data.length;
  }
  const central = Buffer.concat(directory); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}
jest.setTimeout(120_000);

const describePostgres =
  process.env.U14_EMAIL_ATTACHMENT_PG_TESTS === 'true' &&
  process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('inbound email attachment PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const threadId = randomUUID();
  const foreignTenantId = randomUUID();
  const foreignThreadId = randomUUID();
  const tenantContext = { getTenantId: () => tenantId };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'U14 Email Attachment PG Tenant',
        slug: `u14-email-attachment-${tenantId}`,
        defaultCurrency: 'ILS',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.salesIntakeThread.create({
      data: {
        id: threadId,
        tenantId,
        sourceType: 'email',
        subject: 'Supplier response',
        status: 'new',
      },
    });
    await prisma.tenant.create({
      data: {
        id: foreignTenantId,
        name: 'U14 Email Attachment Foreign Tenant',
        slug: `u14-email-attachment-foreign-${foreignTenantId}`,
        defaultCurrency: 'ILS',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.salesIntakeThread.create({
      data: {
        id: foreignThreadId,
        tenantId: foreignTenantId,
        sourceType: 'email',
        subject: 'Foreign supplier response',
        status: 'new',
      },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect();
    process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
  });

  async function createIncomingMessage(targetThreadId = threadId) {
    const id = randomUUID();
    await prisma.salesIntakeMessage.create({
      data: {
        id,
        threadId: targetThreadId,
        direction: 'incoming',
        bodyText: 'Please see attached',
        receivedAt: new Date('2026-07-12T08:00:00.000Z'),
      },
    });
    return id;
  }

  async function createSealedObserved() {
    const set = await createSealedObservedSet([5]);
    return { messageId: set.messageId, manifestId: set.manifestIds[0]! };
  }

  async function createSealedObservedSet(
    declaredSizes: number[],
    metadata?: { fileName: string; mimeType: string },
  ) {
    const messageId = await createIncomingMessage();
    const manifestIds = declaredSizes.map(() => randomUUID());
    await prisma.$transaction(async (tx) => {
      await tx.salesIntakeMessage.update({
        where: { id: messageId },
        data: {
          emailAttachmentDescriptorHash: createHash('sha256')
            .update(`descriptor:${messageId}`)
            .digest('hex'),
          emailAttachmentDescriptorCount: declaredSizes.length,
          emailAttachmentDeclaredTotalSize: declaredSizes.reduce(
            (total, size) => total + BigInt(size),
            0n,
          ),
          emailAttachmentDescriptorSealedAt: new Date(),
          emailAttachmentDescriptorStatus: 'accepted',
        },
      });
      await tx.salesIntakeEmailAttachment.createMany({
        data: declaredSizes.map((declaredSize, ordinal) => ({
          id: manifestIds[ordinal],
          tenantId,
          threadId,
          messageId,
          provider: 'gmail',
          connectorId: 'connector-1',
          providerMessageId: `message-${messageId}`,
          rfcMessageId: '<supplier@example.test>',
          providerAttachmentId: `provider-attachment-${messageId}-${ordinal}`,
          providerPartPath: `gmail-part:${ordinal}`,
          ordinal,
          fileName: metadata?.fileName ?? `quote-${ordinal}.txt`,
          mimeType: metadata?.mimeType ?? 'text/plain',
          disposition: 'attachment',
          declaredSize,
          status: 'observed',
        })),
      });
    });
    return { messageId, manifestIds };
  }

  async function createReadyMessageAttachment(messageId: string) {
    const id = randomUUID();
    const bytes = Buffer.from('quote');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const operationKeyHash = createHash('sha256')
      .update(`ready-operation:${id}`)
      .digest('hex');
    await prisma.attachment.create({
      data: {
        id,
        tenantId,
        entityType: 'sales_intake_message',
        entityId: messageId,
        fileName: 'quote.txt',
        fileSize: bytes.length,
        mimeType: 'text/plain',
        category: 'correspondence',
        uploadedBy: 'Inbound Gmail connector',
        uploadedByUserId: 'mail-owner-1',
        storageKey: `C:/u14-test/${id}`,
        operationKeyHash,
        operationRequestHash: createHash('sha256')
          .update(`ready-request:${id}`)
          .digest('hex'),
        inboundEmailOperationKeyHash: createHash('sha256')
          .update(`ready-inbound:${id}`)
          .digest('hex'),
        contentHash: hash,
        uploadState: 'ready',
      },
    });
    return { id, size: bytes.length, hash };
  }

  async function claimManifest(manifestId: string, token = randomUUID()) {
    await prisma.salesIntakeEmailAttachment.update({
      where: { id: manifestId },
      data: {
        processingLeaseToken: token,
        processingLeaseUntil: new Date(Date.now() + 60_000),
      },
    });
    return token;
  }

  async function withDocxStorage<T>(action: (storage: InboundEmailAttachmentStorageService, uploadsDir: string) => Promise<T>, wordParser?: Pick<RemoteLegacyWordParser, 'getText'>) {
    const previous = process.env.UPLOADS_DIR;
    const uploadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-u2-pg-'));
    process.env.UPLOADS_DIR = uploadsDir;
    await prisma.tenant.update({ where: { id: tenantId }, data: { storageUsedBytes: 0n, storageQuotaBytes: 1_000_000n } });
    try {
      return await action(new InboundEmailAttachmentStorageService(prisma, tenantContext as never, wordParser as RemoteLegacyWordParser), uploadsDir);
    } finally {
      if (previous === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previous;
      fs.rmSync(uploadsDir, { recursive: true, force: true });
      // Never delete immutable sealed parents; the caller drops this disposable DB.
    }
  }

  function docxCapture(storage: InboundEmailAttachmentStorageService, scanner = jest.fn(async (_bytes: Buffer) => ({ status: 'clean', scanner: 'clamav', scannerVersion: 'Synthetic test' }))) {
    return new InboxEmailAttachmentService(prisma, tenantContext as never, storage, new SupplierDocumentExtractionService(), { scan: scanner } as never);
  }

  function docxCaptureInput(messageId: string, bytes: Buffer) {
    return {
      threadId, messageId, provider: 'gmail' as const, connectorId: 'docx-synthetic',
      providerMessageId: `docx-${messageId}`, ownerUserId: 'synthetic-owner',
      attachments: [{ providerAttachmentId: 'docx-part', providerPartPath: 'gmail-part:0', ordinal: 0,
        fileName: 'quote.docx', mimeType: DOCX_MIME_TYPE, declaredSize: bytes.length,
        contentId: null, disposition: 'attachment' }],
      loadAttachment: jest.fn(async () => ({ encoding: 'buffer' as const, data: bytes })),
    };
  }

  async function docxStorageInput() {
    const buffer = docx('<w:p><w:r><w:t>SKU-АБ12 שלום 😀</w:t></w:r></w:p>');
    const sealed = await createSealedObservedSet([buffer.length], { fileName: 'quote.docx', mimeType: DOCX_MIME_TYPE });
    const manifestId = sealed.manifestIds[0]!;
    const manifestLeaseToken = await claimManifest(manifestId);
    return {
      manifestId, manifestLeaseToken, threadId, messageId: sealed.messageId,
      providerIdentity: `gmail:connector-1:message-${sealed.messageId}:gmail-part:0`,
      fileName: 'quote.docx', mimeType: DOCX_MIME_TYPE, buffer,
      ownerUserId: 'synthetic-owner', uploadedBy: 'Synthetic Gmail connector',
    };
  }

  function wordBytes() {
    return fs.readFileSync(path.join(__dirname, '../../test/fixtures/bug167-upload-compat/legacy.doc'));
  }

  function wordCaptureInput(messageId: string) {
    const request = docxCaptureInput(messageId, wordBytes());
    return { ...request, attachments: [{ ...request.attachments[0]!, fileName: 'quote.doc', mimeType: 'application/msword' }] };
  }

  // These clients are explicit converter doubles. PostgreSQL and file storage
  // are real; actual converter compatibility is proved by the root separately.
  function cleanWordParser() {
    return { getText: jest.fn(async (_bytes: Buffer) => ({ text: '', segments: [], coverage: 'unknown' as const })) };
  }

  function wordCapture(storage: InboundEmailAttachmentStorageService, parser: Pick<RemoteLegacyWordParser, 'getText'>) {
    return new InboxEmailAttachmentService(prisma, tenantContext as never, storage, new SupplierDocumentExtractionService(), {
      scan: jest.fn(async () => ({ status: 'clean', scanner: 'clamav', scannerVersion: 'Synthetic test' })),
    } as never, parser as RemoteLegacyWordParser);
  }

  async function wordStorageInput() {
    const buffer = wordBytes();
    const sealed = await createSealedObservedSet([buffer.length], { fileName: 'quote.doc', mimeType: 'application/msword' });
    const manifestId = sealed.manifestIds[0]!;
    return {
      manifestId, manifestLeaseToken: await claimManifest(manifestId), threadId, messageId: sealed.messageId,
      providerIdentity: `gmail:connector-1:message-${sealed.messageId}:gmail-part:0`,
      fileName: 'quote.doc', mimeType: 'application/msword', buffer,
      ownerUserId: 'synthetic-owner', uploadedBy: 'Synthetic Gmail connector',
    };
  }

  it('LEGACY_WORD_U6_PG converges capture and same-operation replay to exact bytes and one quota charge', async () => {
    const parser = cleanWordParser();
    await withDocxStorage(async (storage) => {
      const messageId = await createIncomingMessage();
      const request = wordCaptureInput(messageId);
      const bytes = wordBytes();
      await prisma.tenant.update({ where: { id: tenantId }, data: { storageQuotaBytes: BigInt(bytes.length) } });
      const first = wordCapture(storage, parser);
      const results = await Promise.all([first.ingest(request), wordCapture(storage, parser).ingest(request)]);
      expect(results).toEqual(expect.arrayContaining([
        { stored: 1, failed: 0, replayed: 0, pending: 0 },
        { stored: 1, failed: 0, replayed: 1, pending: 0 },
      ]));
      const attachment = await prisma.attachment.findFirstOrThrow({ where: { tenantId, entityId: messageId } });
      expect(await prisma.attachment.count({ where: { tenantId, entityId: messageId } })).toBe(1);
      const contentHash = createHash('sha256').update(bytes).digest('hex');
      expect(attachment).toMatchObject({ uploadState: 'ready', mimeType: 'application/msword', fileSize: bytes.length, contentHash });
      expect(await prisma.salesIntakeEmailAttachment.findFirstOrThrow({ where: { tenantId, messageId } })).toMatchObject({ status: 'stored', actualSize: bytes.length, contentHash, attachmentId: attachment.id });
      expect(fs.readFileSync(attachment.storageKey!)).toEqual(bytes);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: BigInt(bytes.length) });
      expect(parser.getText).toHaveBeenCalledTimes(2); // capture and independent storage
      expect(await first.ingest(request)).toEqual({ stored: 1, failed: 0, replayed: 1, pending: 0 });
      expect(request.loadAttachment).toHaveBeenCalledTimes(1);
      expect(parser.getText).toHaveBeenCalledTimes(2);
      await expect(first.ingest({ ...request, attachments: [{ ...request.attachments[0]!, fileName: 'changed.doc' }] })).rejects.toMatchObject({ response: { code: 'EMAIL_ATTACHMENT_DESCRIPTOR_SET_DRIFT' } });
    }, parser);
  });

  it('LEGACY_WORD_U6_PG converges concurrent direct storage without double quota or byte drift', async () => {
    const parser = cleanWordParser();
    await withDocxStorage(async (storage, uploadsDir) => {
      const request = await wordStorageInput();
      await prisma.tenant.update({ where: { id: tenantId }, data: { storageQuotaBytes: BigInt(request.buffer.length) } });
      const attempts = await Promise.allSettled([storage.storeAndFinalize(request), storage.storeAndFinalize(request)]);
      expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
      const rejected = attempts.find((attempt) => attempt.status === 'rejected') as PromiseRejectedResult;
      // Before finalization the loser sees the active storage lease; after it,
      // the manifest is terminal and no longer owns the capture lease.
      expect(rejected.reason).toBeInstanceOf(ConflictException);
      expect(['IDEMPOTENCY_KEY_IN_PROGRESS', 'EMAIL_ATTACHMENT_LEASE_LOST']).toContain(
        (rejected.reason.getResponse() as { code: string }).code,
      );
      const attachment = await prisma.attachment.findFirstOrThrow({ where: { tenantId, entityId: request.messageId } });
      expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(1);
      expect(attachment).toMatchObject({ uploadState: 'ready', fileSize: request.buffer.length, contentHash: createHash('sha256').update(request.buffer).digest('hex') });
      expect(await prisma.salesIntakeEmailAttachment.findUnique({ where: { id: request.manifestId } })).toMatchObject({ status: 'stored', attachmentId: attachment.id });
      expect(fs.readFileSync(attachment.storageKey!)).toEqual(request.buffer);
      expect(fs.readdirSync(path.join(uploadsDir, 'attachments', tenantId, 'sales_intake_message', request.messageId))).toHaveLength(1);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: BigInt(request.buffer.length) });
    }, parser);
  });

  it.each(['quota', 'lease-finalization'] as const)('LEGACY_WORD_U6_PG rolls back %s without ready bytes or quota leakage', async (kind) => {
    const parser = cleanWordParser();
    await withDocxStorage(async (storage, uploadsDir) => {
      const request = await wordStorageInput();
      if (kind === 'quota') {
        await prisma.tenant.update({ where: { id: tenantId }, data: { storageQuotaBytes: BigInt(request.buffer.length - 1) } });
      } else {
        type FinalInput = typeof request & { tenantId: string; attachmentId: string; contentHash: string; storageLeaseToken: string };
        const internal = storage as unknown as { finalizeDatabase: (input: FinalInput) => Promise<void> };
        const finalize = internal.finalizeDatabase.bind(storage);
        jest.spyOn(internal, 'finalizeDatabase').mockImplementation(async (input) => {
          await prisma.salesIntakeEmailAttachment.update({ where: { id: request.manifestId }, data: { processingLeaseUntil: new Date(0) } });
          return finalize(input);
        });
      }
      await expect(storage.storeAndFinalize(request)).rejects.toThrow();
      expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(0);
      expect((await prisma.salesIntakeEmailAttachment.findUnique({ where: { id: request.manifestId } }))?.status).toBe('observed');
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: 0n });
      const dir = path.join(uploadsDir, 'attachments', tenantId, 'sales_intake_message', request.messageId);
      expect(fs.existsSync(dir) ? fs.readdirSync(dir) : fs.readdirSync(uploadsDir)).toEqual([]);
    }, parser);
  });

  it.each(['success', 'refusal'] as const)('LEGACY_WORD_U6_PG capture A cannot alter B after lease expiry and late %s', async (outcome) => {
    const storageParser = cleanWordParser();
    await withDocxStorage(async (storage) => {
      const messageId = await createIncomingMessage();
      const request = wordCaptureInput(messageId);
      let started!: () => void;
      let release!: () => void;
      const paused = new Promise<void>((resolve) => { started = resolve; });
      const resume = new Promise<void>((resolve) => { release = resolve; });
      const aParser = { getText: jest.fn(async () => {
        started();
        await resume;
        if (outcome === 'refusal') throw new LegacyWordError('WORD_UNSUPPORTED');
        return { text: '', segments: [], coverage: 'unknown' as const };
      }) };
      const attemptA = wordCapture(storage, aParser).ingest(request);
      try {
        await paused;
        await prisma.$executeRaw`UPDATE "sales_intake_email_attachments" SET "processingLeaseUntil" = clock_timestamp() - interval '1 millisecond' WHERE "tenantId" = ${tenantId} AND "messageId" = ${messageId}::uuid`;
        expect(await wordCapture(storage, cleanWordParser()).ingest(request)).toEqual({ stored: 1, failed: 0, replayed: 0, pending: 0 });
        const manifestB = await prisma.salesIntakeEmailAttachment.findFirstOrThrow({ where: { tenantId, messageId } });
        const attachmentB = await prisma.attachment.findFirstOrThrow({ where: { tenantId, entityId: messageId } });
        const quotaB = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } });
        release();
        expect(await attemptA).toEqual({ stored: 1, failed: 0, replayed: 1, pending: 0 });
        expect(await prisma.salesIntakeEmailAttachment.findUnique({ where: { id: manifestB.id } })).toEqual(manifestB);
        expect(await prisma.attachment.findUnique({ where: { id: attachmentB.id } })).toEqual(attachmentB);
        expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual(quotaB);
        expect(fs.readFileSync(attachmentB.storageKey!)).toEqual(wordBytes());
      } finally {
        release();
        await attemptA;
      }
    }, storageParser);
  });

  it.each(['WORD_UNSUPPORTED', 'WORD_RESOURCE_LIMIT_EXCEEDED', 'WORD_SANDBOX_UNAVAILABLE'] as const)('LEGACY_WORD_U6_PG isolated %s refusal cannot reserve quota or store bytes', async (code) => {
    const parser = { getText: jest.fn(async () => { throw new LegacyWordError(code); }) };
    await withDocxStorage(async (storage, uploadsDir) => {
      const request = await wordStorageInput();
      await expect(storage.storeAndFinalize(request)).rejects.toMatchObject({ response: { code } });
      expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(0);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: 0n });
      expect(fs.readdirSync(uploadsDir)).toEqual([]);
    }, parser);
  });

  it('DOCX_U2_PG converges concurrent genuine DOCX capture to exact ready provenance and one quota charge', async () => {
    await withDocxStorage(async (storage) => {
      const messageId = await createIncomingMessage();
      const bytes = docx('<w:p><w:r><w:t>SKU-АБ12 שלום 😀</w:t></w:r></w:p>');
      await prisma.tenant.update({ where: { id: tenantId }, data: { storageQuotaBytes: BigInt(bytes.length) } });
      const request = docxCaptureInput(messageId, bytes);
      const first = docxCapture(storage);
      const second = docxCapture(storage);
      const results = await Promise.all([first.ingest(request), second.ingest(request)]);
      expect(results).toEqual(expect.arrayContaining([
        { stored: 1, failed: 0, replayed: 0, pending: 0 },
        { stored: 1, failed: 0, replayed: 1, pending: 0 },
      ]));
      const manifests = await prisma.salesIntakeEmailAttachment.findMany({ where: { tenantId, messageId } });
      const attachments = await prisma.attachment.findMany({ where: { tenantId, entityId: messageId } });
      expect(manifests).toHaveLength(1);
      expect(attachments).toHaveLength(1);
      const expectedHash = createHash('sha256').update(bytes).digest('hex');
      expect(manifests[0]).toMatchObject({ status: 'stored', actualSize: bytes.length, contentHash: expectedHash, attachmentId: attachments[0]!.id, processingLeaseToken: null });
      expect(attachments[0]).toMatchObject({ uploadState: 'ready', fileSize: bytes.length, contentHash: expectedHash, entityId: messageId, mimeType: DOCX_MIME_TYPE });
      expect(fs.readFileSync(attachments[0]!.storageKey!)).toEqual(bytes);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: BigInt(bytes.length) });
      expect(request.loadAttachment).toHaveBeenCalledTimes(1);
      expect(await first.ingest(request)).toEqual({ stored: 1, failed: 0, replayed: 1, pending: 0 });
      await expect(first.ingest({ ...request, attachments: [{ ...request.attachments[0]!, fileName: 'changed.docx' }] })).rejects.toMatchObject({ response: { code: 'EMAIL_ATTACHMENT_DESCRIPTOR_SET_DRIFT' } });
      expect(request.loadAttachment).toHaveBeenCalledTimes(1);
    });
  });

  it.each(['failed', 'quarantined'] as const)('DOCX_U2_PG leaves historical %s DOCX terminal with no automatic reload', async (status) => {
    await withDocxStorage(async (storage) => {
      const messageId = await createIncomingMessage();
      const request = docxCaptureInput(messageId, docx(''));
      const scanner = jest.fn(async () => ({ status: 'infected', scanner: 'clamav', threat: 'Synthetic signature' }));
      const capture = new InboxEmailAttachmentService(prisma, tenantContext as never, storage, new SupplierDocumentExtractionService(), { scan: scanner } as never);
      if (status === 'failed') request.loadAttachment.mockRejectedValue(new Error('Historical provider failure'));
      expect(await capture.ingest(request)).toMatchObject({ stored: 0, failed: 1 });
      const before = await prisma.salesIntakeEmailAttachment.findFirstOrThrow({ where: { tenantId, messageId } });
      expect(before.status).toBe(status);
      request.loadAttachment.mockClear();
      expect(await docxCapture(storage).ingest(request)).toEqual({ stored: 0, failed: 1, replayed: 1, pending: 0 });
      expect(await prisma.salesIntakeEmailAttachment.findUnique({ where: { id: before.id } })).toEqual(before);
      expect(request.loadAttachment).not.toHaveBeenCalled();
      expect(await prisma.attachment.count({ where: { tenantId, entityId: messageId } })).toBe(0);
    });
  });

  it.each(['expired', 'lost'] as const)('DOCX_U2_PG refuses %s manifest ownership without quota or file changes', async (kind) => {
    await withDocxStorage(async (storage, uploadsDir) => {
      const request = await docxStorageInput();
      await prisma.salesIntakeEmailAttachment.update({ where: { id: request.manifestId }, data: { processingLeaseUntil: new Date(0) } });
      if (kind === 'lost') await claimManifest(request.manifestId, randomUUID());
      await expect(storage.storeAndFinalize(request)).rejects.toMatchObject({ response: { code: 'EMAIL_ATTACHMENT_LEASE_LOST' } });
      expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(0);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: 0n });
      expect(fs.readdirSync(uploadsDir)).toEqual([]);
    });
  });

  it('DOCX_U2_PG checks manifest expiry after waiting for the real parent lock', async () => {
    await withDocxStorage(async (storage) => {
      const request = await docxStorageInput();
      let unlock!: () => void;
      let locked!: () => void;
      let blockerPid = 0;
      const lockAcquired = new Promise<void>((resolve) => { locked = resolve; });
      const mayUnlock = new Promise<void>((resolve) => { unlock = resolve; });
      const blocker = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "sales_intake_threads" WHERE "id" = ${threadId}::uuid FOR UPDATE`;
        const pids = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        blockerPid = pids[0]!.pid;
        locked();
        await mayUnlock;
        await tx.$executeRaw`UPDATE "sales_intake_email_attachments" SET "processingLeaseUntil" = clock_timestamp() - interval '1 millisecond' WHERE "id" = ${request.manifestId}::uuid`;
      }, { timeout: 15_000 });
      await lockAcquired;
      const attempt = storage.storeAndFinalize(request);
      // Observe PostgreSQL's lock wait, then expire ownership before releasing
      // the blocker. No elapsed-time sleep decides the race.
      try {
        let blocked = false;
        const deadline = Date.now() + 5_000;
        while (!blocked && Date.now() < deadline) {
          const waiters = await prisma.$queryRaw<Array<{ pid: number }>>`
            SELECT pid FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
          `;
          blocked = waiters.length > 0;
        }
        expect(blocked).toBe(true);
      } finally {
        unlock();
        await blocker;
      }
      await expect(attempt).rejects.toMatchObject({ response: { code: 'EMAIL_ATTACHMENT_LEASE_LOST' } });
      expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(0);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: 0n });
    });
  });

  it.each(['infected', 'unavailable'] as const)('DOCX_U2_PG refuses expired manifest %s finalization after scanning', async (status) => {
    await withDocxStorage(async (storage) => {
      const messageId = await createIncomingMessage();
      const request = docxCaptureInput(messageId, docx(''));
      const capture = new InboxEmailAttachmentService(prisma, tenantContext as never, storage, new SupplierDocumentExtractionService(), {
        scan: async () => {
          await prisma.salesIntakeEmailAttachment.updateMany({ where: { tenantId, messageId }, data: { processingLeaseUntil: new Date(0) } });
          return status === 'infected'
            ? { status, scanner: 'clamav', threat: 'Synthetic signature' }
            : { status, scanner: 'clamav', failureCode: 'MALWARE_SCANNER_UNAVAILABLE', failureDetail: 'Synthetic outage', retryable: true };
        },
      } as never);
      expect(await capture.ingest(request)).toEqual({ stored: 0, failed: 0, replayed: 0, pending: 1 });
      const manifest = await prisma.salesIntakeEmailAttachment.findFirstOrThrow({ where: { tenantId, messageId } });
      expect(manifest.status).toBe('observed');
      expect(manifest.processingLeaseToken).not.toBeNull();
      expect(manifest.failureCode).toBeNull();
      expect(await prisma.attachment.count({ where: { tenantId, entityId: messageId } })).toBe(0);
    });
  });

  it.each(['manifest-expired', 'storage-expired', 'storage-lost'] as const)('DOCX_U2_PG rolls back ready/quota after %s during actual finalization', async (kind) => {
    await withDocxStorage(async (storage, uploadsDir) => {
      const request = await docxStorageInput();
      type FinalInput = typeof request & { tenantId: string; attachmentId: string; contentHash: string; storageLeaseToken: string };
      const internal = storage as unknown as { finalizeDatabase: (input: FinalInput) => Promise<void> };
      const actualFinalize = internal.finalizeDatabase.bind(storage);
      const race = jest.spyOn(internal, 'finalizeDatabase').mockImplementation(async (finalInput) => {
        if (kind === 'manifest-expired') {
          await prisma.salesIntakeEmailAttachment.update({ where: { id: request.manifestId }, data: { processingLeaseUntil: new Date(0) } });
        } else {
          await prisma.attachment.update({ where: { id: finalInput.attachmentId }, data: kind === 'storage-expired'
            ? { uploadLeaseUntil: new Date(0) }
            : { uploadLeaseToken: randomUUID() } });
        }
        return actualFinalize(finalInput);
      });
      try {
        await expect(storage.storeAndFinalize(request)).rejects.toMatchObject({ response: { code: kind === 'manifest-expired' ? 'EMAIL_ATTACHMENT_LEASE_LOST' : 'EMAIL_ATTACHMENT_STORAGE_FENCE_LOST' } });
        expect((await prisma.salesIntakeEmailAttachment.findUnique({ where: { id: request.manifestId } }))?.status).toBe('observed');
        expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId, uploadState: 'ready' } })).toBe(0);
        if (kind === 'storage-lost') {
          // The winning storage owner retains its pending row/quota; this worker cannot clean it.
          expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId, uploadState: 'pending' } })).toBe(1);
        } else {
          expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(0);
          expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: 0n });
          const messageDir = path.join(uploadsDir, 'attachments', tenantId, 'sales_intake_message', request.messageId);
          expect(fs.readdirSync(messageDir)).toEqual([]);
        }
      } finally {
        race.mockRestore();
      }
    });
  });

  it.each(['foreign-tenant', 'wrong-message'] as const)('DOCX_U2_PG refuses %s storage authority', async (kind) => {
    await withDocxStorage(async (storage, uploadsDir) => {
      const request = await docxStorageInput();
      const denied = kind === 'foreign-tenant'
        ? new InboundEmailAttachmentStorageService(prisma, { getTenantId: () => foreignTenantId } as never)
        : storage;
      const messageId = kind === 'wrong-message' ? await createIncomingMessage() : request.messageId;
      await expect(denied.storeAndFinalize({ ...request, messageId })).rejects.toThrow();
      expect(await prisma.attachment.count({ where: { tenantId, entityId: request.messageId } })).toBe(0);
      expect(await prisma.tenant.findUnique({ where: { id: tenantId }, select: { storageUsedBytes: true } })).toEqual({ storageUsedBytes: 0n });
      expect(fs.readdirSync(uploadsDir)).toEqual([]);
    });
  });

  it('requires a complete contiguous descriptor set in the sealing transaction', async () => {
    const messageId = await createIncomingMessage();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.salesIntakeMessage.update({
          where: { id: messageId },
          data: {
            emailAttachmentDescriptorHash: 'incomplete-set',
            emailAttachmentDescriptorCount: 2,
            emailAttachmentDeclaredTotalSize: 10n,
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDescriptorStatus: 'accepted',
          },
        });
        await tx.salesIntakeEmailAttachment.create({
          data: {
            tenantId,
            threadId,
            messageId,
            provider: 'gmail',
            connectorId: 'connector-incomplete',
            providerMessageId: `message-${messageId}`,
            providerPartPath: 'gmail-part:0',
            ordinal: 0,
            fileName: 'one.txt',
            mimeType: 'text/plain',
            declaredSize: 5,
          },
        });
      }),
    ).rejects.toThrow();
    await expect(
      prisma.salesIntakeMessage.findUnique({
        where: { id: messageId },
        select: { emailAttachmentDescriptorHash: true },
      }),
    ).resolves.toEqual({ emailAttachmentDescriptorHash: null });
  });

  it('requires an owned lease and exact ready same-message bytes to terminalize', async () => {
    const { messageId, manifestId } = await createSealedObserved();
    const attachment = await createReadyMessageAttachment(messageId);

    await expect(
      prisma.salesIntakeEmailAttachment.update({
        where: { id: manifestId },
        data: {
          status: 'stored',
          attachmentId: attachment.id,
          actualSize: attachment.size,
          contentHash: attachment.hash,
        },
      }),
    ).rejects.toThrow();

    const token = await claimManifest(manifestId);
    const completed = await prisma.salesIntakeEmailAttachment.updateMany({
      where: {
        id: manifestId,
        status: 'observed',
        processingLeaseToken: token,
      },
      data: {
        status: 'stored',
        attachmentId: attachment.id,
        actualSize: attachment.size,
        contentHash: attachment.hash,
        processingLeaseToken: null,
        processingLeaseUntil: null,
      },
    });
    expect(completed.count).toBe(1);
  });

  it('fences active lease theft but permits stale takeover', async () => {
    const { manifestId } = await createSealedObserved();
    const owner = await claimManifest(manifestId);
    await expect(
      prisma.salesIntakeEmailAttachment.update({
        where: { id: manifestId },
        data: {
          processingLeaseToken: randomUUID(),
          processingLeaseUntil: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow();

    await prisma.salesIntakeEmailAttachment.update({
      where: { id: manifestId },
      data: { processingLeaseToken: owner, processingLeaseUntil: new Date(0) },
    });
    const takeover = randomUUID();
    await expect(
      prisma.salesIntakeEmailAttachment.update({
        where: { id: manifestId },
        data: {
          processingLeaseToken: takeover,
          processingLeaseUntil: new Date(Date.now() + 60_000),
        },
      }),
    ).resolves.toMatchObject({ processingLeaseToken: takeover });
  });

  it('makes the sealed message and terminal attachment provenance immutable', async () => {
    const { messageId, manifestId } = await createSealedObserved();
    const attachment = await createReadyMessageAttachment(messageId);
    const token = await claimManifest(manifestId);
    await prisma.salesIntakeEmailAttachment.updateMany({
      where: { id: manifestId, processingLeaseToken: token },
      data: {
        status: 'stored',
        attachmentId: attachment.id,
        actualSize: attachment.size,
        contentHash: attachment.hash,
        processingLeaseToken: null,
        processingLeaseUntil: null,
      },
    });

    await expect(
      prisma.salesIntakeMessage.update({
        where: { id: messageId },
        data: { emailAttachmentDescriptorCount: 2 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.salesIntakeEmailAttachment.update({
        where: { id: manifestId },
        data: { fileName: 'changed.txt' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.attachment.delete({ where: { id: attachment.id } }),
    ).rejects.toThrow();
    await expect(
      prisma.attachment.update({
        where: { id: attachment.id },
        data: { operationKeyHash: 'changed-operation-key' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.attachment.update({
        where: { id: attachment.id },
        data: { inboundEmailOperationKeyHash: 'changed-inbound-key' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.attachment.update({
        where: { id: attachment.id },
        data: { operationRequestHash: 'changed-request-hash' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.attachment.update({
        where: { id: attachment.id },
        data: { uploadLeaseToken: randomUUID() },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.attachment.update({
        where: { id: attachment.id },
        data: { uploadLeaseUntil: new Date(Date.now() + 60_000) },
      }),
    ).rejects.toThrow();
  });

  it('preserves generic actor-scoped keys and separately fences inbound operation identity', async () => {
    const messageId = await createIncomingMessage();
    const sharedGenericKey = createHash('sha256')
      .update(`inbound-operation:${messageId}`)
      .digest('hex');
    const inboundEmailOperationKeyHash = createHash('sha256')
      .update(`inbound-only:${messageId}`)
      .digest('hex');
    const base = {
      tenantId,
      entityType: 'sales_intake_message',
      entityId: messageId,
      fileName: 'quote.txt',
      fileSize: 5,
      mimeType: 'text/plain',
      category: 'correspondence',
      uploadedBy: 'Inbound connector',
      storageKey: `C:/u14-test/${messageId}`,
      contentHash: createHash('sha256').update('quote').digest('hex'),
      operationKeyHash: sharedGenericKey,
      operationRequestHash: createHash('sha256')
        .update('request')
        .digest('hex'),
      uploadState: 'pending',
    };
    await prisma.attachment.create({
      data: { ...base, uploadedByUserId: 'owner-1' },
    });
    await expect(
      prisma.attachment.create({
        data: {
          ...base,
          id: randomUUID(),
          uploadedByUserId: 'owner-2',
        },
      }),
    ).resolves.toBeDefined();

    await prisma.attachment.create({
      data: {
        ...base,
        id: randomUUID(),
        operationKeyHash: null,
        inboundEmailOperationKeyHash,
        uploadedByUserId: 'inbound-owner-1',
      },
    });
    await expect(
      prisma.attachment.create({
        data: {
          ...base,
          id: randomUUID(),
          operationKeyHash: null,
          inboundEmailOperationKeyHash,
          uploadedByUserId: 'inbound-owner-2',
        },
      }),
    ).rejects.toThrow();
  });

  it('converges concurrent storage to one ready row and one exact quota charge', async () => {
    const { messageId, manifestId } = await createSealedObserved();
    const manifestLeaseToken = await claimManifest(manifestId);
    const buffer = Buffer.from('quote');
    const quota = 1_000n;
    await prisma.tenant.update({
      where: { id: tenantId },
      data: { storageQuotaBytes: quota, storageUsedBytes: quota - 5n },
    });
    const previousUploadsDir = process.env.UPLOADS_DIR;
    const uploadsDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'u14-email-pg-storage-'),
    );
    process.env.UPLOADS_DIR = uploadsDir;
    try {
      const first = new InboundEmailAttachmentStorageService(
        prisma,
        tenantContext as never,
      );
      const second = new InboundEmailAttachmentStorageService(
        prisma,
        tenantContext as never,
      );
      const request = {
        manifestId,
        manifestLeaseToken,
        threadId,
        messageId,
        providerIdentity: `gmail:connector-1:message-${messageId}:gmail-part:0`,
        fileName: 'quote.txt',
        mimeType: 'text/plain',
        buffer,
        ownerUserId: 'owner-1',
        uploadedBy: 'Inbound Gmail connector',
      };

      const attempts = await Promise.allSettled([
        first.storeAndFinalize(request),
        second.storeAndFinalize({ ...request, ownerUserId: 'owner-2' }),
      ]);

      expect(
        attempts.filter((attempt) => attempt.status === 'fulfilled'),
      ).toHaveLength(1);
      await expect(
        prisma.attachment.count({
          where: {
            tenantId,
            entityType: 'sales_intake_message',
            entityId: messageId,
          },
        }),
      ).resolves.toBe(1);
      const storedManifest = await prisma.salesIntakeEmailAttachment.findUnique(
        {
          where: { id: manifestId },
          select: { status: true, attachmentId: true },
        },
      );
      expect(storedManifest?.status).toBe('stored');
      expect(typeof storedManifest?.attachmentId).toBe('string');
      await expect(
        prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { storageUsedBytes: true },
        }),
      ).resolves.toEqual({ storageUsedBytes: quota });
      expect(
        fs.readdirSync(
          path.join(
            uploadsDir,
            'attachments',
            tenantId,
            'sales_intake_message',
            messageId,
          ),
        ),
      ).toHaveLength(1);
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      fs.rmSync(uploadsDir, { recursive: true, force: true });
    }
  });

  it('enforces actual 25 MiB file and 50 MiB aggregate limits without leaked quota or files', async () => {
    const maxFileBytes = 25 * 1024 * 1024;
    const maxAggregateBytes = 50 * 1024 * 1024;
    const { messageId, manifestIds } = await createSealedObservedSet([
      20 * 1024 * 1024,
      20 * 1024 * 1024,
      10 * 1024 * 1024,
    ]);
    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        storageQuotaBytes: BigInt(maxAggregateBytes + maxFileBytes),
        storageUsedBytes: 0n,
      },
    });
    const previousUploadsDir = process.env.UPLOADS_DIR;
    const uploadsDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'u14-email-byte-limits-'),
    );
    process.env.UPLOADS_DIR = uploadsDir;
    try {
      const storage = new InboundEmailAttachmentStorageService(
        prisma,
        tenantContext as never,
      );
      const exactBuffer = Buffer.alloc(maxFileBytes, 1);
      for (const ordinal of [0, 1]) {
        const manifestId = manifestIds[ordinal]!;
        const manifestLeaseToken = await claimManifest(manifestId);
        await expect(
          storage.storeAndFinalize({
            manifestId,
            manifestLeaseToken,
            threadId,
            messageId,
            providerIdentity: `gmail:byte-limits:${messageId}:${ordinal}`,
            fileName: `quote-${ordinal}.txt`,
            mimeType: 'text/plain',
            buffer: exactBuffer,
            ownerUserId: 'owner-1',
            uploadedBy: 'Inbound Gmail connector',
          }),
        ).resolves.toMatchObject({ fileSize: maxFileBytes });
      }

      const aggregateOverflowId = manifestIds[2]!;
      const aggregateLease = await claimManifest(aggregateOverflowId);
      await expect(
        storage.storeAndFinalize({
          manifestId: aggregateOverflowId,
          manifestLeaseToken: aggregateLease,
          threadId,
          messageId,
          providerIdentity: `gmail:byte-limits:${messageId}:2`,
          fileName: 'quote-2.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('x'),
          ownerUserId: 'owner-1',
          uploadedBy: 'Inbound Gmail connector',
        }),
      ).rejects.toThrow();
      await expect(
        prisma.attachment.count({
          where: { tenantId, entityId: messageId },
        }),
      ).resolves.toBe(2);
      await expect(
        prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { storageUsedBytes: true },
        }),
      ).resolves.toEqual({ storageUsedBytes: BigInt(maxAggregateBytes) });

      const oversize = await createSealedObservedSet([maxFileBytes]);
      const oversizeManifestId = oversize.manifestIds[0]!;
      const oversizeLease = await claimManifest(oversizeManifestId);
      await expect(
        storage.storeAndFinalize({
          manifestId: oversizeManifestId,
          manifestLeaseToken: oversizeLease,
          threadId,
          messageId: oversize.messageId,
          providerIdentity: `gmail:byte-limits:${oversize.messageId}:0`,
          fileName: 'oversize.txt',
          mimeType: 'text/plain',
          buffer: Buffer.alloc(maxFileBytes + 1, 1),
          ownerUserId: 'owner-1',
          uploadedBy: 'Inbound Gmail connector',
        }),
      ).rejects.toThrow();
      await expect(
        prisma.attachment.count({
          where: { tenantId, entityId: oversize.messageId },
        }),
      ).resolves.toBe(0);
      await expect(
        prisma.tenant.findUnique({
          where: { id: tenantId },
          select: { storageUsedBytes: true },
        }),
      ).resolves.toEqual({ storageUsedBytes: BigInt(maxAggregateBytes) });
    } finally {
      if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = previousUploadsDir;
      fs.rmSync(uploadsDir, { recursive: true, force: true });
    }
  });

  it('drives Gmail callbacks through durable inbox capture failure, replay, conflict, and continuation', async () => {
    const fixtureId = randomUUID();
    const connectorId = `gmail-connection-${fixtureId}`;
    const poisonMessageId = `poison-${fixtureId}`;
    const nextMessageId = `next-${fixtureId}`;
    const assigneeId = randomUUID();
    const receivedAt = 'Sun, 12 Jul 2026 10:00:00 +0000';
    let changedPoisonFingerprint = false;
    let assigneeCreated = false;

    function providerMessage(id: string): gmail_v1.Schema$Message {
      const poison = id === poisonMessageId;
      const body =
        poison && changedPoisonFingerprint
          ? `changed poison body ${fixtureId}`
          : `${poison ? 'poison' : 'next'} body ${fixtureId}`;
      return {
        id,
        threadId: `provider-thread-${id}`,
        sizeEstimate: 512,
        labelIds: ['INBOX'],
        internalDate: String(Date.parse(receivedAt)),
        payload: {
          mimeType: poison ? 'multipart/mixed' : 'text/plain',
          headers: [
            { name: 'From', value: 'Supplier <supplier@example.test>' },
            { name: 'Subject', value: `Quote ${id}` },
            { name: 'Date', value: receivedAt },
            { name: 'Message-ID', value: `<${id}@example.test>` },
          ],
          ...(poison
            ? {
                parts: [
                  {
                    partId: '0',
                    mimeType: 'text/plain',
                    body: { size: Buffer.byteLength(body), data: Buffer.from(body).toString('base64url') },
                  },
                  {
                    partId: '1',
                    filename: 'quote.txt',
                    mimeType: 'text/plain',
                    body: {
                      attachmentId: `attachment-${poisonMessageId}`,
                      size: 5,
                    },
                  },
                ],
              }
            : { body: { size: Buffer.byteLength(body), data: Buffer.from(body).toString('base64url') } }),
        },
      };
    }

    const messagesList = jest
      .fn()
      .mockResolvedValueOnce({
        data: {
          messages: [{ id: poisonMessageId }, { id: nextMessageId }],
        },
      })
      .mockResolvedValueOnce({
        data: { messages: [{ id: poisonMessageId }] },
      })
      .mockResolvedValueOnce({
        data: { messages: [{ id: poisonMessageId }] },
      });
    const messagesGet = jest.fn(({ id }: { id: string }) =>
      Promise.resolve({ data: providerMessage(id) }),
    );
    const gmailClient = {
      users: {
        getProfile: async () => ({ data: { historyId: '100' } }),
        history: { list: jest.fn() },
        messages: {
          list: messagesList,
          get: messagesGet,
          attachments: {
            get: jest.fn().mockResolvedValue({
              data: { data: Buffer.from('quote').toString('base64url') },
            }),
          },
        },
      },
    };
    const gmailSpy = jest
      .spyOn(google, 'gmail')
      .mockReturnValue(gmailClient as never);
    const adapter = new GmailConnectorAdapter();
    const environment = process.env;
    process.env = { ...environment, GOOGLE_CLIENT_ID: 'fixture-client',
      GOOGLE_CLIENT_SECRET: 'fixture-secret', APP_URL: 'https://example.test',
      EMAIL_CREDENTIAL_CURRENT_KEY_ID: 'fixture',
      EMAIL_CREDENTIAL_KEYS_JSON: JSON.stringify({ fixture: Buffer.alloc(32, 7).toString('base64') }) };
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    const tasks = new TasksService(prisma, tenantContext as never, audit, {
      cancelPendingForEntity: jest.fn().mockResolvedValue(undefined),
    } as never);
    const capture = new CaptureService(prisma, tenantContext as never, tasks);
    await prisma.authUser.create({
      data: {
        id: assigneeId,
        tenantId,
        login: `u14-gmail-chain-${fixtureId}@example.test`,
        displayName: 'U14 Gmail Chain Assignee',
        rolesJson: ['sales_manager'],
        permissionsJson: ['inbox.read', 'tasks.read'],
      },
    });
    assigneeCreated = true;
    const attachmentIngest = jest.fn(
      async (input: {
        providerMessageId: string;
        attachments: readonly unknown[];
      }) => {
        if (input.providerMessageId === poisonMessageId) {
          const reserved = await prisma.captureRecord.findFirst({
            where: {
              tenantId,
              sourceType: 'email',
              externalRef: poisonMessageId,
              materializedAt: { not: null },
            },
            select: {
              id: true,
              primaryEntityType: true,
              primaryEntityId: true,
              disposition: true,
            },
          });
          expect(reserved).toMatchObject({
            primaryEntityType: 'inbox_thread',
            disposition: null,
          });
          expect(reserved?.primaryEntityId).toEqual(expect.any(String));
          expect(input.attachments).toHaveLength(1);
          throw new Error('injected attachment storage failure');
        }
        expect(input.attachments).toHaveLength(0);
        return {
          stored: 0,
          failed: 0,
          replayed: 0,
          pending: 0,
        };
      },
    );
    const inbox = new InboxService(
      {} as never,
      prisma,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      tenantContext as never,
      {
        classify: jest.fn().mockResolvedValue({
          status: 'classified',
          intakeType: 'rfq',
          suggestedCompanyName: null,
          urgency: 'normal',
          failureCause: null,
        }),
      } as never,
      capture,
      undefined,
      undefined,
      { ingest: attachmentIngest } as never,
    );
    (
      inbox as unknown as {
        threadsByTenant: Map<string, Promise<unknown[]>>;
      }
    ).threadsByTenant.set(tenantId, Promise.resolve([]));

    const handled: Array<{ messageId: string; threadId: string }> = [];
    const materialize = async (message: IncomingEmailData) => {
      if (message.gmailMessageId === nextMessageId && !assigneeCreated) {
        await prisma.authUser.create({
          data: {
            id: assigneeId,
            tenantId,
            login: `u14-gmail-chain-${fixtureId}@example.test`,
            displayName: 'U14 Gmail Chain Assignee',
            rolesJson: ['sales_manager'],
            permissionsJson: ['inbox.read', 'tasks.read'],
          },
        });
        assigneeCreated = true;
      }
      const result = await inbox.createThreadFromEmail(
        {
          ...message,
          provider: 'gmail',
          connectorId,
          providerMessageId: message.gmailMessageId,
        },
        assigneeId,
      );
      handled.push({
        messageId: message.gmailMessageId,
        threadId: result.threadId,
      });
    };

    async function captureSnapshot() {
      const page = await adapter.pullPage({ connectorId, folderKey: 'INBOX', mode: 'history',
        cursor: null, credential: { token: 'fixture-refresh-token' }, limit: 10 });
      for (const { message } of page.items) {
        const chunks: Uint8Array[] = [];
        for await (const chunk of message.body.read({ maxBytes: 65536 })) chunks.push(chunk);
        await materialize({ ...message, bodyText: Buffer.concat(chunks).toString('utf8') });
      }
      return page.items.length;
    }

    try {
      await expect(
        captureSnapshot(),
      ).resolves.toBe(2);
      expect(handled.map((item) => item.messageId)).toEqual([
        poisonMessageId,
        nextMessageId,
      ]);

      const captures = await prisma.captureRecord.findMany({
        where: {
          tenantId,
          sourceType: 'email',
          externalRef: { in: [poisonMessageId, nextMessageId] },
        },
        orderBy: { externalRef: 'asc' },
      });
      expect(captures).toHaveLength(2);
      const poisonCapture = captures.find(
        (item) => item.externalRef === poisonMessageId,
      );
      const nextCapture = captures.find(
        (item) => item.externalRef === nextMessageId,
      );
      expect(poisonCapture).toMatchObject({
        classificationStatus: 'failed',
        disposition: 'clarification_visible',
      });
      expect(typeof poisonCapture?.controlledTaskId).toBe('string');
      expect(nextCapture).toMatchObject({
        classificationStatus: 'succeeded',
        disposition: 'controlled_new',
      });
      expect(typeof nextCapture?.controlledTaskId).toBe('string');

      const sourceMessages = await prisma.salesIntakeMessage.findMany({
        where: {
          threadId: { in: handled.slice(0, 2).map((item) => item.threadId) },
          direction: 'incoming',
          thread: { tenantId },
        },
        select: { id: true, threadId: true },
      });
      expect(sourceMessages).toHaveLength(2);
      const sourceMessageIdByThread = new Map(
        sourceMessages.map((message) => [message.threadId, message.id]),
      );
      const controlledTasks = await prisma.task.findMany({
        where: {
          tenantId,
          sourceType: 'email',
          sourceId: { in: sourceMessages.map((item) => item.id) },
        },
      });
      expect(controlledTasks).toHaveLength(2);
      const nextTask = controlledTasks.find(
        (task) => task.id === nextCapture?.controlledTaskId,
      );
      const poisonTask = controlledTasks.find(
        (task) => task.id === poisonCapture?.controlledTaskId,
      );
      expect(nextTask).toMatchObject({
        id: nextCapture?.controlledTaskId,
        sourceId: sourceMessageIdByThread.get(handled[1]!.threadId),
        controlVersion: 1,
        processKey: 'inbox',
        responsibleRoleCode: 'sales_manager',
        assigneeId,
      });
      expect(poisonTask).toMatchObject({
        id: poisonCapture?.controlledTaskId,
        sourceId: sourceMessageIdByThread.get(handled[0]!.threadId),
        controlVersion: 1,
        processKey: 'inbox',
        assigneeId,
      });
      await expect(
        prisma.salesIntakeThread.findFirst({
          where: { id: handled[0]!.threadId, tenantId },
          select: { linkedEntityType: true, linkedEntityId: true },
        }),
      ).resolves.toEqual({
        linkedEntityType: 'task',
        linkedEntityId: poisonCapture?.controlledTaskId,
      });
      await expect(
        prisma.salesIntakeThread.count({
          where: {
            tenantId,
            externalThreadRef: { in: [poisonMessageId, nextMessageId] },
          },
        }),
      ).resolves.toBe(2);
      await expect(
        prisma.captureEvent.count({
          where: {
            tenantId,
            captureId: poisonCapture?.id,
            eventType: 'controlled',
          },
        }),
      ).resolves.toBe(1);

      const originalPoisonThreadId = handled[0]!.threadId;
      await expect(
        captureSnapshot(),
      ).resolves.toBe(1);
      expect(handled[2]).toEqual({
        messageId: poisonMessageId,
        threadId: originalPoisonThreadId,
      });
      await expect(
        prisma.captureRecord.count({
          where: {
            tenantId,
            externalRef: { in: [poisonMessageId, nextMessageId] },
          },
        }),
      ).resolves.toBe(2);
      await expect(
        prisma.salesIntakeThread.count({
          where: {
            tenantId,
            externalThreadRef: { in: [poisonMessageId, nextMessageId] },
          },
        }),
      ).resolves.toBe(2);
      await expect(
        prisma.task.count({
          where: {
            tenantId,
            sourceType: 'email',
            sourceId: { in: sourceMessages.map((item) => item.id) },
          },
        }),
      ).resolves.toBe(2);

      changedPoisonFingerprint = true;
      await expect(
        captureSnapshot(),
      ).rejects.toBeInstanceOf(ConflictException);
      await expect(
        prisma.captureRecord.count({
          where: {
            tenantId,
            externalRef: { in: [poisonMessageId, nextMessageId] },
          },
        }),
      ).resolves.toBe(2);
      await expect(
        prisma.salesIntakeThread.count({
          where: {
            tenantId,
            externalThreadRef: { in: [poisonMessageId, nextMessageId] },
          },
        }),
      ).resolves.toBe(2);
      expect(attachmentIngest).toHaveBeenCalledTimes(3);
    } finally {
      process.env = environment;
      gmailSpy.mockRestore();
    }
  });
});
