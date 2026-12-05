import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ExcelJS from 'exceljs';
import sharp from 'sharp';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { DOCX_MIME_TYPE } from '../common/bounded-docx-admission';
import { InboxDocxSourceService } from './extraction/inbox-docx-source.service';
import { InboxLegacyWordSourceService } from './extraction/inbox-legacy-word-source.service';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import { LegacyWordError } from '../common/legacy-word-native';
import { InboxOcrProvider } from './extraction/inbox-ocr.provider';
import { InboxEmailAttachmentService } from './inbox-email-attachment.service';
import { InboundEmailAttachmentStorageService } from '../attachments/inbound-email-attachment-storage.service';
import { InboxExtractionSourceService } from './extraction/inbox-extraction-source.service';
import { InboxExtractionService } from './inbox-extraction.service';
import { ProductMatcherService } from './extraction/product-matcher.service';
import { CompanyMatcherService } from './extraction/company-matcher.service';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';
import { InboxCandidateRerankProvider } from './extraction/inbox-candidate-rerank.provider';
import { APIConnectionError, APIError } from 'openai';

// Only the provider and unused Inbox DI graph are replaced. Source capture,
// authority/grants, Prisma locks, native parsing and disk reader are real.
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('./inbox.service', () => ({ InboxService: class {} }));
const describePg =
  process.env.FEAT066_INBOX_EXTRACTION_ATTACHMENTS_PG_TESTS === 'true'
    ? describe
    : describe.skip;
jest.setTimeout(30_000);

const CURRENT_POLICY = 'email-native-v5-ocr-word-evidence-v1';
const DOCX_METHOD = 'inbox-docx-native-v1';
const WORD_METHOD = 'inbox-legacy-word-native-v1';
const LOST_ATTEMPT = { status: 409, response: { code: 'EMAIL_EXTRACTION_ATTEMPT_LOST' } };

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const cross = <A, B>(first: readonly A[], second: readonly B[]) =>
  first.flatMap((a) => second.map((b): [A, B] => [a, b]));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
/** Holds the next call of a doubled client: `entered` fires on the call, `outcome` decides how it ends. */
function gate<T>(mock: jest.Mock) {
  const entered = deferred<ProviderRequest>();
  const outcome = deferred<T>();
  mock.mockImplementationOnce((request: ProviderRequest) => {
    entered.resolve(request);
    return outcome.promise;
  });
  return { entered: entered.promise, outcome };
}

function crc32(data: Buffer): number {
  let value = 0xffffffff;
  for (const byte of data) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}
function zipRecord(size: number, fields: Array<[value: number, at: number, width: 2 | 4]>) {
  const record = Buffer.alloc(size);
  for (const [value, at, width] of fields)
    if (width === 4) record.writeUInt32LE(value, at);
    else record.writeUInt16LE(value, at);
  return record;
}
function docx(body: string): Buffer {
  const entries: Array<[string, string]> = [
    ['[Content_Types].xml',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument' +
      '.wordprocessingml.document.main+xml"/></Types>'],
    ['_rels/.rels',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" ' +
      'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" ' +
      'Target="word/document.xml"/></Relationships>'],
    ['word/document.xml',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:body>${body}</w:body></w:document>`],
  ];
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [entryName, xml] of entries) {
    const name = Buffer.from(entryName);
    const data = Buffer.from(xml);
    const crc = crc32(data);
    const local = zipRecord(30 + name.length, [
      [0x04034b50, 0, 4], [20, 4, 2], [crc, 14, 4], [data.length, 18, 4], [data.length, 22, 4], [name.length, 26, 2],
    ]);
    name.copy(local, 30);
    const row = zipRecord(46 + name.length, [
      [0x02014b50, 0, 4], [20, 4, 2], [20, 6, 2], [crc, 16, 4], [data.length, 20, 4], [data.length, 24, 4],
      [name.length, 28, 2], [offset, 42, 4],
    ]);
    name.copy(row, 46);
    locals.push(local, data);
    directory.push(row);
    offset += local.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = zipRecord(22, [
    [0x06054b50, 0, 4], [entries.length, 8, 2], [entries.length, 10, 2], [central.length, 12, 4], [offset, 16, 4],
  ]);
  return Buffer.concat([...locals, central, end]);
}
const textRun = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ordinaryDocx = '<w:p>' + textRun('ABC-') + textRun('12 3') + '</w:p>';

// Real PostgreSQL/storage proof; the converter client is explicitly doubled.
const wordText = () => ({
  text: 'ABC-12 3\n', coverage: 'unknown' as const,
  segments: [{ start: 0, end: 8, kind: 'literal' as const }, { start: 8, end: 9, kind: 'scaffold' as const }],
});
const wordFailure = (outcome: 'refusal' | 'resource') =>
  new LegacyWordError(outcome === 'resource' ? 'WORD_RESOURCE_LIMIT_EXCEEDED' : 'WORD_UNSUPPORTED');

type SourceKind = 'text' | 'docx' | 'word' | 'ocr' | 'regex';
const ORDINARY = ['text', 'docx', 'word'] as const;
const WITH_OCR = [...ORDINARY, 'ocr'] as const;
const DOCX_OR_WORD = ['docx', 'word'] as const;
const sourceOptions = (kind: SourceKind) =>
  ({
    text: {}, docx: { docxBody: ordinaryDocx }, word: { word: true }, ocr: { image: true },
    regex: { text: 'SKU: ABC-12 3' },
  })[kind];

type ProviderRequest = { messages: Array<{ content: string }> };
type SourceWindow = {
  sourceId: string;
  windowId: string;
  text: string;
  literalQuoteRanges?: Array<{ start: number; end: number }>;
};
function answer(request: ProviderRequest) {
  const input = JSON.parse(request.messages[1]!.content) as { untrustedSourceWindows: SourceWindow[] };
  const window = input.untrustedSourceWindows.find((w) => w.text.includes('ABC-12'))!;
  const quote = window.literalQuoteRanges
    ? window.text.slice(window.literalQuoteRanges[0]!.start, window.literalQuoteRanges[0]!.end)
    : window.text;
  const evidence = { sourceId: window.sourceId, windowId: window.windowId, quote, occurrence: 0 };
  const item = { rawText: 'ABC-12', sku: 'ABC-12', quantity: 3, currencyCode: null, evidence };
  return {
    id: 'fixture-provider', choices: [{ message: { content: JSON.stringify({ items: [item] }) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10 },
  };
}
function rankAnswer(request: ProviderRequest) {
  const input = JSON.parse(request.messages[1]!.content) as {
    groups: Array<{ groupId: string; candidates: Array<{ id: string }> }>;
  };
  const groups = input.groups.map((group) => ({
    groupId: group.groupId,
    ranking: group.candidates.map((candidate, index) => ({ candidateId: candidate.id, rank: index + 1 })),
  }));
  return {
    id: 'rerank-separate',
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ groups }) } }],
    usage: { prompt_tokens: 4, completion_tokens: 5 },
  };
}

type ManifestStatus = 'observed' | 'stored' | 'failed' | 'quarantined';
type FixtureOptions = {
  body?: string;
  statuses?: ManifestStatus[];
  xlsx?: boolean;
  docxBody?: string;
  word?: boolean;
  leadingText?: string;
  freshCapture?: boolean;
  image?: boolean;
  unknown?: boolean;
  text?: string;
};
type ExtractionRequest = Parameters<InboxExtractionService['extractMessage']>[3];
type Tx = Prisma.TransactionClient;
type TxHooks = {
  createItems?: (args: Prisma.EmailExtractedItemCreateManyArgs, tx: Tx) => Promise<unknown>;
  updateJobs?: (args: Prisma.EmailExtractionJobUpdateManyArgs, tx: Tx) => Promise<unknown>;
  afterCompleted?: () => void;
};

describePg('Attachment sources, generations and authority on real PostgreSQL', () => {
  const tenantId = randomUUID();
  const context = { getTenantId: () => tenantId };
  const actor: AuthUser = {
    id: randomUUID(), tenantId, login: `inbox-sources-${randomUUID()}`,
    displayName: 'Synthetic source operator', roles: [],
    permissions: ['inbox.read', 'inbox.write', 'products.read', 'ai.use'],
  };
  let prisma: PrismaService;
  let access: EmailConnectorAccessService;
  let attachments: AttachmentsService;
  let directory: string;
  const priorUploads = process.env.UPLOADS_DIR;

  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    )
      throw new Error(
        'Attachment PG tests require an explicitly admitted disposable DATABASE_URL/TEST_POSTGRES_URL and auto-connect',
      );
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-sources-'));
    process.env.UPLOADS_DIR = directory;
    prisma = new PrismaService(context as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId, name: 'Synthetic inbox sources', slug: `inbox-sources-${tenantId}`,
        defaultCurrency: 'ILS', trialEndsAt: new Date('2030-01-01'), isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: { id: actor.id, tenantId, login: actor.login, displayName: actor.displayName },
    });
    access = new EmailConnectorAccessService(prisma);
    attachments = new AttachmentsService(
      prisma,
      { recordEvent: async () => undefined } as never,
      context as never,
      undefined, access,
    );
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    try {
      if (prisma) {
        // Sealed messages and append-only manifests deliberately survive
        // until the owner drops this wholly disposable database.
        await prisma.emailExtractedItem.deleteMany({ where: { tenantId } });
        await prisma.emailExtractionJob.deleteMany({ where: { tenantId } });
      }
    } finally {
      if (prisma) await prisma.$disconnect();
      if (priorUploads === undefined) delete process.env.UPLOADS_DIR;
      else process.env.UPLOADS_DIR = priorUploads;
      if (directory) fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  async function finishObserved(
    manifestId: string, status: 'stored' | 'failed' | 'quarantined',
    stored?: { attachmentId: string; size: number; contentHash: string },
  ) {
    return prisma.$transaction(async (tx) => {
      const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
      const now = clock!.now;
      const token = randomUUID();
      const claim = await tx.salesIntakeEmailAttachment.updateMany({
        where: { id: manifestId, tenantId, status: 'observed', processingLeaseToken: null },
        data: { processingLeaseToken: token, processingLeaseUntil: new Date(now.getTime() + 60_000) },
      });
      expect(claim.count).toBe(1);
      const terminal = await tx.salesIntakeEmailAttachment.updateMany({
        where: {
          id: manifestId, tenantId, status: 'observed', processingLeaseToken: token,
          processingLeaseUntil: { gt: now },
        },
        data: {
          status, processingLeaseToken: null, processingLeaseUntil: null,
          attachmentId: stored?.attachmentId ?? null, actualSize: stored?.size ?? null,
          contentHash: stored?.contentHash ?? null,
          failureCode: status === 'stored' ? null : 'SYNTHETIC_FIXTURE_FAILURE',
        },
      });
      expect(terminal.count).toBe(1);
    });
  }

  async function fixture(options: FixtureOptions = {}) {
    const threadId = randomUUID();
    const messageId = randomUUID();
    const connector = await prisma.emailConnector.create({
      data: {
        tenantId, provider: 'SMTP_IMAP', ownership: 'ORGANIZATION', providerMailboxId: randomUUID(),
        canonicalEmail: `${randomUUID()}@example.test`, lifecycle: 'ACTIVE',
      },
    });
    const grant = await prisma.emailConnectorGrant.create({
      data: { tenantId, connectorId: connector.id, userId: actor.id, canRead: true },
    });
    await prisma.salesIntakeThread.create({
      data: { id: threadId, tenantId, sourceType: 'email', subject: 'Synthetic source package', status: 'new' },
    });
    const statuses = options.statuses ?? ['stored'];
    let bytes: Buffer = Buffer.from(options.text ?? 'ABC-12 3');
    if (options.word)
      bytes = fs.readFileSync(path.join(__dirname, '../../test/fixtures/bug167-upload-compat/legacy.doc'));
    if (options.image)
      bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    if (options.docxBody !== undefined) bytes = docx(options.docxBody);
    if (options.xlsx) {
      const book = new ExcelJS.Workbook();
      const sheet = book.addWorksheet('Offer');
      sheet.getCell('A1').value = 'ABC-12';
      sheet.getCell('B1').value = 3;
      bytes = Buffer.from(await book.xlsx.writeBuffer());
    }
    if (options.unknown && statuses.length) throw new Error('Unknown descriptor fixture cannot contain manifests');
    const leadingBytes = options.leadingText === undefined ? null : Buffer.from(options.leadingText);
    const sourceBytes = (ordinal: number) => (ordinal === 0 && leadingBytes ? leadingBytes : bytes);
    const fileMetadata = (ordinal: number) => {
      if (ordinal === 0 && leadingBytes) return { fileName: 'leading.txt', mimeType: 'text/plain' };
      if (options.word) return { fileName: 'quote.doc', mimeType: 'application/msword' };
      if (options.image) return { fileName: `scan-${ordinal}.png`, mimeType: 'image/png' };
      if (options.docxBody !== undefined) return { fileName: 'quote.docx', mimeType: DOCX_MIME_TYPE };
      if (options.xlsx)
        return {
          fileName: 'offer.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        };
      return { fileName: `offer-${ordinal}.txt`, mimeType: 'text/plain' };
    };
    const sources: Array<{ manifestId: string; attachmentId: string | null; storagePath: string | null }> = [];
    const sealed = !(options.unknown || options.freshCapture);
    // Capture/seal the complete observed descriptor set in one transaction.
    // The real deferred completeness constraint remains enabled.
    await prisma.$transaction(async (tx) => {
      const totalSize = statuses.reduce((total, _, ordinal) => total + sourceBytes(ordinal).length, 0);
      await tx.salesIntakeMessage.create({
        data: {
          id: messageId, threadId, direction: 'incoming', channel: 'email', connectorId: connector.id,
          bodyText: options.body ?? '', receivedAt: new Date(),
          emailAttachmentDescriptorHash: sealed ? hash(`descriptors-${messageId}`) : null,
          emailAttachmentDescriptorCount: sealed ? statuses.length : null,
          emailAttachmentDescriptorSealedAt: sealed ? new Date() : null,
          emailAttachmentDescriptorStatus: sealed ? 'accepted' : null,
          emailAttachmentDeclaredTotalSize: sealed ? BigInt(totalSize) : null,
        },
      });
      for (const [ordinal] of (options.freshCapture ? [] : statuses).entries()) {
        const manifest = await tx.salesIntakeEmailAttachment.create({
          data: {
            tenantId, threadId, messageId, ordinal, provider: 'imap', connectorId: connector.id,
            providerMessageId: messageId, providerPartPath: String(ordinal),
            ...fileMetadata(ordinal),
            declaredSize: sourceBytes(ordinal).length, status: 'observed',
          },
        });
        sources.push({ manifestId: manifest.id, attachmentId: null, storagePath: null });
      }
    });
    if (options.freshCapture) {
      if (
        (!options.word && !options.image && options.docxBody === undefined) ||
        statuses.length !== 1 ||
        statuses[0] !== 'stored'
      )
        throw new Error('Fresh source capture fixture requires one ordinary Word, DOCX or image');
      const wordClient = { getText: async () => wordText() } as unknown as RemoteLegacyWordParser;
      const capture = new InboxEmailAttachmentService(
        prisma,
        context as never,
        new InboundEmailAttachmentStorageService(prisma, context as never, wordClient),
        new SupplierDocumentExtractionService(),
        { scan: async () => ({ status: 'clean', scanner: 'clamav', scannerVersion: 'Synthetic test' }) } as never,
        wordClient,
      );
      const captured = await capture.ingest({
        threadId, messageId,
        connectorId: connector.id, provider: 'imap', providerMessageId: messageId, ownerUserId: actor.id,
        attachments: [{
          ordinal: 0, providerAttachmentId: 'docx-part', providerPartPath: '0',
          ...fileMetadata(0),
          declaredSize: bytes.length, contentId: null, disposition: 'attachment',
        }],
        loadAttachment: async () => ({ encoding: 'buffer', data: bytes }),
      });
      expect(captured).toEqual({ stored: 1, failed: 0, replayed: 0, pending: 0 });
      const manifest = await prisma.salesIntakeEmailAttachment.findFirstOrThrow({
        where: { tenantId, messageId }, include: { attachment: true },
      });
      expect(manifest).toMatchObject({
        status: 'stored', actualSize: bytes.length, contentHash: hash(bytes),
        attachment: { uploadState: 'ready', contentHash: hash(bytes) },
      });
      sources.push({
        manifestId: manifest.id, attachmentId: manifest.attachmentId,
        storagePath: manifest.attachment!.storageKey,
      });
      expect(fs.readFileSync(manifest.attachment!.storageKey!)).toEqual(bytes);
    }
    for (const [ordinal, status] of (options.freshCapture ? [] : statuses).entries()) {
      const { fileName, mimeType } = fileMetadata(ordinal);
      const storedBytes = sourceBytes(ordinal);
      const attachmentId = status === 'stored' ? randomUUID() : null;
      const storagePath = attachmentId ? path.join(directory, attachmentId) : null;
      if (attachmentId && storagePath) {
        fs.writeFileSync(storagePath, storedBytes);
        await prisma.attachment.create({
          data: {
            id: attachmentId, tenantId, entityType: 'sales_intake_message', entityId: messageId, fileName,
            fileSize: storedBytes.length, mimeType, contentHash: hash(storedBytes), storageKey: storagePath,
            uploadedBy: 'Synthetic', uploadedByUserId: actor.id,
          },
        });
      }
      const source = sources[ordinal]!;
      if (status !== 'observed')
        await finishObserved(
          source.manifestId,
          status,
          attachmentId ? { attachmentId, size: storedBytes.length, contentHash: hash(storedBytes) } : undefined,
        );
      source.attachmentId = attachmentId;
      source.storagePath = storagePath;
    }
    return { threadId, messageId, connectorId: connector.id, grantId: grant.id, bytes, sources };
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;

  function harness(client: PrismaService = prisma) {
    const wordSdk = jest.fn().mockImplementation(async () => wordText());
    const provider = jest.fn().mockImplementation(async (request: ProviderRequest) => answer(request));
    const available = jest.fn().mockResolvedValue(true);
    const ocrSdk = jest.fn().mockResolvedValue({
      id: 'fixture-ocr-response', status: 'completed', output_text: 'ABC-12 3',
      usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
    });
    const bundle = {
      config: { providerCode: 'fixture', model: 'fixture' },
      client: { chat: { completions: { create: provider } }, responses: { create: ocrSdk } },
    };
    const getBundle = jest.fn().mockResolvedValue(bundle);
    const factory = { isAvailable: available, getClientBundle: getBundle };
    const authority = client === prisma ? access : new EmailConnectorAccessService(client);
    const storage =
      client === prisma
        ? attachments
        : new AttachmentsService(client, {} as never, context as never, undefined, authority);
    const sources = new InboxExtractionSourceService(
      client,
      storage,
      new SupplierDocumentExtractionService(),
      authority,
      new InboxDocxSourceService(),
      new InboxOcrProvider(factory as never),
      new InboxLegacyWordSourceService({ getText: wordSdk } as unknown as RemoteLegacyWordParser),
    );
    const service = new InboxExtractionService(
      {
        requireThreadCapability: (threadId: string, user: AuthUser) =>
          authority.requireThreadCapability(user, threadId, 'read'),
      } as never,
      client,
      factory as never,
      sources,
      authority,
      storage,
      new EmailExtractionSettingsService(client, context as never, {} as never),
      new ProductMatcherService(client, context as never),
      new CompanyMatcherService(client, context as never),
      new InboxCandidateRerankProvider(factory as never),
    );
    return { service, provider, available, sources, ocrSdk, wordSdk, getBundle, bundle };
  }
  type Harness = ReturnType<typeof harness>;

  const extract = (h: Harness, f: Fixture, request?: ExtractionRequest) =>
    h.service.extractMessage(f.threadId, f.messageId, actor, request);
  /** Same call, but a rejection becomes the awaited value so a race can be held open. */
  const attempt = (h: Harness, f: Fixture, request?: ExtractionRequest) =>
    extract(h, f, request).catch((error: unknown) => error);
  const view = (h: Harness, f: Fixture) => h.service.getExtraction(f.threadId, f.messageId, actor);
  const paidCalls = (h: Harness) => ({
    provider: h.provider.mock.calls.length,
    ocrSdk: h.ocrSdk.mock.calls.length,
    wordSdk: h.wordSdk.mock.calls.length,
  });
  const refresh = (expectedGeneration: number, expectedSourceHash: string) => ({
    mode: 'refresh_sources' as const, expectedGeneration, expectedSourceHash,
  });
  const jobKey = (f: Fixture) => ({ tenantId_messageId: { tenantId, messageId: f.messageId } });
  const snapshot = (f: Fixture) =>
    prisma.emailExtractionJob.findUniqueOrThrow({
      where: jobKey(f), include: { items: { orderBy: { ordinal: 'asc' } } },
    });
  type JobRow = Awaited<ReturnType<typeof snapshot>>;
  const jobCount = (f: Fixture) =>
    prisma.emailExtractionJob.count({ where: { tenantId, messageId: f.messageId } });
  const messageRow = (f: Fixture) => prisma.salesIntakeMessage.findUniqueOrThrow({ where: { id: f.messageId } });
  const revokeGrant = (
    f: Fixture, data: Prisma.EmailConnectorGrantUpdateInput = { isActive: false, version: { increment: 1 } },
  ) => prisma.emailConnectorGrant.update({ where: { id: f.grantId }, data });
  const overwrite = (f: Fixture, content: string | Buffer) => fs.writeFileSync(f.sources[0]!.storagePath!, content);
  const expireLease = async (f: Fixture) => {
    // The predecessor is already expired when the successor starts, even if the DB clock steps back.
    const updated = await prisma.$executeRaw`UPDATE email_extraction_jobs
      SET "leaseUntil" = TIMESTAMP '2000-01-01 00:00:00'
      WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid
        AND status = 'processing' AND "leaseToken" IS NOT NULL`;
    expect(updated).toBe(1);
  };

  /** GET, POST, GET: all three must return the published result and nothing is prepared or paid again. */
  async function expectReplays(h: Harness, f: Fixture, result: unknown) {
    expect(await view(h, f)).toEqual(result);
    expect(await extract(h, f)).toEqual(result);
    expect(await view(h, f)).toEqual(result);
  }
  async function pending(h: Harness, f: Fixture, request?: ExtractionRequest) {
    const call = gate<ReturnType<typeof answer>>(h.provider);
    const run = attempt(h, f, request);
    return { run, result: call.outcome, request: await call.entered };
  }
  type Pending = Awaited<ReturnType<typeof pending>>;
  const succeed = (p: Pending) => p.result.resolve(answer(p.request));
  /** A change landing while the model call is in flight must fail the attempt and leave the job row untouched. */
  async function expectFenced(
    f: Fixture,
    change: () => Promise<unknown> | void,
    status = 409,
    settle: (p: Pending) => void = succeed,
  ) {
    const p = await pending(harness(), f);
    const before = await snapshot(f);
    await change();
    settle(p);
    expect(await p.run).toMatchObject({ status });
    expect(await snapshot(f)).toEqual(before);
  }
  /** The lease runs out, the same caller refreshes and generation 2 completes. Returns the winner's row. */
  async function reclaimByRefresh(h: Harness, f: Fixture) {
    await expireLease(f);
    const seen = await view(h, f);
    expect(await extract(h, f, refresh(seen.generation, seen.currentSourceHash)))
      .toMatchObject({ status: 'completed', generation: 2 });
    const winner = await snapshot(f);
    expect(winner.generation).toBe(2);
    return winner;
  }
  /** The lease runs out and another worker's plain retry completes generation 2. Returns the winner's row. */
  async function reclaimByRetry(f: Fixture) {
    await expireLease(f);
    expect(await extract(harness(), f)).toMatchObject({ status: 'completed', generation: 2 });
    return snapshot(f);
  }
  /**
   * Internal seam kept: the bytes must change after preparation has consumed them and before the service's own
   * final fence, a window no public route can reach. `prepare` itself runs for real.
   */
  function changeBytesAfterPrepare(
    h: Harness, f: Fixture,
    check: (prepared: Awaited<ReturnType<Harness['sources']['prepare']>>) => void,
    signal?: AbortSignal,
  ) {
    const prepare = h.sources.prepare.bind(h.sources);
    const seen: { before?: JobRow } = {};
    jest.spyOn(h.sources, 'prepare').mockImplementationOnce(async (source, user, options) => {
      const prepared = await prepare(source, user, signal ? { signal } : options);
      check(prepared);
      seen.before = await snapshot(f);
      overwrite(f, 'changed consumed bytes');
      return prepared;
    });
    return seen;
  }
  /** The preparation budget runs out right after the disk read of one attachment, before the native adapter. */
  async function expectFencedWhenBudgetExpires(
    f: Fixture, expiresAfterReading: string, check: Parameters<typeof changeBytesAfterPrepare>[2],
  ) {
    const h = harness();
    const controller = new AbortController();
    const realRead = attachments.readVerifiedInboundIntakeSource.bind(attachments);
    jest.spyOn(attachments, 'readVerifiedInboundIntakeSource').mockImplementation(async (...args) => {
      const result = await realRead(...args);
      if (args[0] === expiresAfterReading) controller.abort();
      return result;
    });
    const seen = changeBytesAfterPrepare(h, f, check, controller.signal);
    const parse = jest.spyOn(InboxDocxSourceService.prototype, 'extractNative');
    await expect(extract(h, f)).rejects.toMatchObject({ status: 409 });
    expect(parse).not.toHaveBeenCalled();
    expect(h.provider).not.toHaveBeenCalled();
    expect(seen.before).toBeDefined();
    expect(await snapshot(f)).toEqual(seen.before);
  }
  /** A client whose transactions can fail on chosen writes or lose the commit acknowledgement. */
  function hookedClient(hooks: TxHooks) {
    const wrap = (tx: Tx) =>
      new Proxy(tx, {
        get(target, key) {
          if (key === 'emailExtractedItem' && hooks.createItems)
            return {
              ...target.emailExtractedItem,
              createMany: (args: Prisma.EmailExtractedItemCreateManyArgs) => hooks.createItems!(args, target),
            };
          if (key === 'emailExtractionJob' && hooks.updateJobs)
            return {
              ...target.emailExtractionJob,
              updateMany: (args: Prisma.EmailExtractionJobUpdateManyArgs) => hooks.updateJobs!(args, target),
            };
          return Reflect.get(target, key);
        },
      });
    return new Proxy(prisma, {
      get(target, key) {
        if (key === '$transaction')
          return async (work: (tx: Tx) => Promise<unknown>) => {
            const result = await target.$transaction((tx) => work(wrap(tx)));
            if (result && typeof result === 'object' && 'status' in result && result.status === 'completed')
              hooks.afterCompleted?.();
            return result;
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }
  /** Writes the database itself must refuse once a source is sealed. */
  const immutableChanges = {
    descriptor: (f: Fixture) =>
      prisma.salesIntakeMessage.update({
        where: { id: f.messageId }, data: { emailAttachmentDescriptorHash: hash('changed') },
      }),
    hash: (f: Fixture) =>
      prisma.salesIntakeEmailAttachment.update({
        where: { id: f.sources[0]!.manifestId }, data: { contentHash: hash('changed') },
      }),
    status: (f: Fixture) =>
      prisma.salesIntakeEmailAttachment.update({
        where: { id: f.sources[0]!.manifestId },
        data: { status: 'quarantined', failureCode: 'SYNTHETIC_MUTATION', attachmentId: null },
      }),
    parent: (f: Fixture) =>
      prisma.attachment.update({ where: { id: f.sources[0]!.attachmentId! }, data: { entityId: randomUUID() } }),
    'attachment-delete': (f: Fixture) => prisma.attachment.delete({ where: { id: f.sources[0]!.attachmentId! } }),
    retention: (f: Fixture) =>
      prisma.attachment.update({ where: { id: f.sources[0]!.attachmentId! }, data: { uploadState: 'cleanup' } }),
  };

  describe('candidate rerank', () => {
    // A catalog product makes the first answer fuzzy, so a second paid rerank call happens.
    let productId: string;
    beforeEach(async () => {
      const product = await prisma.catalogProduct.create({
        data: {
          tenantId, internalCode: randomUUID(),
          defaultName: 'ABC-12', description: 'ABC-12', baseUomCode: 'pcs',
        },
      });
      productId = product.id;
    });
    afterEach(async () => {
      await prisma.catalogProduct.delete({ where: { id: productId } });
    });
    function admitFuzzy(h: Harness) {
      h.provider.mockImplementationOnce(async (request: ProviderRequest) => {
        const result = answer(request);
        const output = JSON.parse(result.choices[0]!.message.content);
        output.items[0].description = 'ABC-12';
        result.choices[0]!.message.content = JSON.stringify(output);
        return result;
      });
    }
    function startRerank(h: Harness, f: Fixture) {
      admitFuzzy(h);
      const call = gate<ReturnType<typeof rankAnswer>>(h.provider);
      return { call, run: attempt(h, f, { rerank: true }) };
    }

    it.each(['lease', 'grant'] as const)(
      'a fresh configuration rechecks the real %s before the second paid call',
      async (change) => {
        const f = await fixture();
        const h = harness();
        admitFuzzy(h);
        h.getBundle.mockResolvedValueOnce(h.bundle);
        const bundle = gate<typeof h.bundle>(h.getBundle);
        const run = attempt(h, f, { rerank: true });
        await bundle.entered;
        expect(h.provider).toHaveBeenCalledTimes(1);
        if (change === 'lease') {
          await expireLease(f);
          await extract(harness(), f);
        } else await revokeGrant(f, { canRead: false, isActive: false });
        const before = await snapshot(f);
        bundle.outcome.resolve(h.bundle);
        expect(await run).toMatchObject({ status: change === 'lease' ? 409 : 403 });
        expect(h.provider).toHaveBeenCalledTimes(1);
        expect(await snapshot(f)).toEqual(before);
      },
    );

    it.each(cross(['text', 'docx', 'ocr', 'word'] as const, ['bytes', 'sender'] as const))(
      'the final fence still protects %s sources from a %s change while the rerank is pending',
      async (kind, change) => {
        const f = await fixture(sourceOptions(kind));
        const h = harness();
        const { call, run } = startRerank(h, f);
        const request = await call.entered;
        const before = await snapshot(f);
        if (change === 'sender')
          await prisma.salesIntakeMessage.update({
            where: { id: f.messageId }, data: { senderText: 'changed@example.test' },
          });
        else overwrite(f, 'changed consumed bytes');
        call.outcome.resolve(rankAnswer(request));
        expect(await run).toMatchObject({ status: 409 });
        expect(await snapshot(f)).toEqual(before);
        expect(h.provider).toHaveBeenCalledTimes(2);
      },
    );

    it('rerank receipt, OCR source receipt and item JSON roll back together after the terminal write', async () => {
      const f = await fixture({ image: true });
      const h = harness(hookedClient({
        createItems: async (args, tx) => {
          await tx.emailExtractedItem.createMany(args);
          const terminal = await tx.emailExtractionJob.findUniqueOrThrow({ where: jobKey(f) });
          expect(terminal.sourceSnapshotJson).toMatchObject({
            matching: {
              sender: expect.any(Object),
              rerank: {
                status: 'succeeded', provider: 'fixture', responseId: 'rerank-separate',
                usage: { status: 'known', inputTokens: 4, outputTokens: 5 },
              },
            },
          });
          expect(args.data).toEqual(expect.arrayContaining([expect.objectContaining({
            matchCandidatesJson: expect.objectContaining({
              schemaVersion: 1, matching: expect.any(Object),
              rerank: expect.objectContaining({ status: 'ranked' }),
            }),
          })]));
          throw new Error('synthetic receipt rollback');
        },
      }));
      const { call, run } = startRerank(h, f);
      const request = await call.entered;
      const before = await snapshot(f);
      call.outcome.resolve(rankAnswer(request));
      expect(await run).toEqual(new Error('synthetic receipt rollback'));
      expect(await snapshot(f)).toEqual(before);
      expect(paidCalls(h)).toMatchObject({ ocrSdk: 1, provider: 2 });
    });
  });

  describe('legacy Word', () => {
    it('captures exact .doc bytes and replays evidenced text with no new converter or model call', async () => {
      const f = await fixture({ word: true, freshCapture: true });
      const h = harness();
      expect(await view(h, f)).toMatchObject({ status: 'not_started' });
      expect(h.wordSdk).not.toHaveBeenCalled();
      const result = await extract(h, f);
      expect(result).toMatchObject({
        status: 'completed', promptVersion: CURRENT_POLICY,
        sourceCoverage: {
          status: 'unknown',
          sources: [{}, {
            method: WORD_METHOD, version: '1', nativeCoverage: 'unknown', byteHash: hash(f.bytes),
            textHash: hash('ABC-12 3\n'),
          }],
        },
        items: [{
          sku: 'ABC-12', quantity: 3, unit: null, unitPrice: null, currencyCode: null,
          sourceEvidence: { quote: 'ABC-12 3', start: 0, end: 8, segments: [{ kind: 'literal', start: 0, end: 8 }] },
        }],
      });
      await expectReplays(h, f, result);
      expect(h.wordSdk).toHaveBeenCalledTimes(1);
      expect(h.wordSdk).toHaveBeenCalledWith(
        f.bytes,
        expect.objectContaining({ remainingBudgetMs: expect.any(Number) }),
      );
      expect(paidCalls(h)).toMatchObject({ provider: 1, ocrSdk: 0 });
      expect(JSON.stringify((await snapshot(f)).sourceSnapshotJson))
        .not.toMatch(/ABC-12|storageKey|literalQuoteRanges|"text":/);
    });

    it.each(['empty', 'image', 'refusal', 'resource'] as const)(
      'a converter result of %s persists and replays as incomplete unknown coverage with no model or OCR',
      async (outcome) => {
        const f = await fixture({ word: true });
        const h = harness();
        if (outcome === 'refusal' || outcome === 'resource') h.wordSdk.mockRejectedValueOnce(wordFailure(outcome));
        else
          h.wordSdk.mockResolvedValueOnce({
            text: outcome === 'image' ? '[pic]\n' : '', coverage: 'unknown',
            segments: outcome === 'image' ? [{ start: 0, end: 6, kind: 'scaffold' }] : [],
          });
        const result = await extract(h, f);
        expect(result).toMatchObject({
          status: 'completed', items: [],
          sourceCoverage: {
            status: 'unknown',
            sources: [{}, {
              outcome: outcome === 'resource' ? 'resource_limit' : outcome === 'refusal' ? 'failed' : 'empty',
              nativeCoverage: 'unknown', method: WORD_METHOD, windows: [],
            }],
          },
        });
        expect((await snapshot(f)).sourceSnapshotJson).toMatchObject({ outcome: 'incomplete' });
        await expectReplays(h, f, result);
        expect(paidCalls(h)).toMatchObject({ wordSdk: 1, provider: 0, ocrSdk: 0 });
      },
    );

    it.each(cross(['empty', 'refusal', 'resource'] as const, ['disk', 'authority'] as const))(
      'a %s converter result with no eligible text still fences the consumed bytes after a %s change',
      async (outcome, change) => {
        const f = await fixture({ word: true });
        const h = harness();
        const converter = gate<{ text: string; segments: never[]; coverage: string }>(h.wordSdk);
        const run = attempt(h, f);
        await converter.entered;
        const before = await snapshot(f);
        if (change === 'disk') overwrite(f, 'changed');
        else await revokeGrant(f);
        if (outcome === 'empty') converter.outcome.resolve({ text: '', segments: [], coverage: 'unknown' });
        else converter.outcome.reject(wordFailure(outcome));
        expect(await run).toMatchObject({ status: change === 'disk' ? 409 : 403 });
        expect(await snapshot(f)).toEqual(before);
        expect(paidCalls(h)).toMatchObject({ provider: 0, ocrSdk: 0 });
      },
    );

    it.each(['success', 'refusal'] as const)(
      'a late converter %s from the old attempt starts no model and leaves the successor unchanged',
      async (outcome) => {
        const f = await fixture({ word: true });
        const h = harness();
        const converter = gate<ReturnType<typeof wordText>>(h.wordSdk);
        const run = attempt(h, f);
        await converter.entered;
        const winner = await reclaimByRefresh(h, f);
        if (outcome === 'success') converter.outcome.resolve(wordText());
        else converter.outcome.reject(wordFailure('refusal'));
        expect(await run).toMatchObject(LOST_ATTEMPT);
        expect(await snapshot(f)).toEqual(winner);
        expect(paidCalls(h)).toMatchObject({ provider: 1, ocrSdk: 0 });
      },
    );
  });

  describe('regex fallback', () => {
    it.each(['native', 'docx', 'ocr', 'word'] as const)(
      'after one model outage publishes and replays conservative regex evidence over real %s bytes',
      async (kind) => {
        const f = await fixture(
          kind === 'word' ? { word: true }
          : kind === 'ocr' ? { image: true }
          : kind === 'docx' ? { docxBody: '<w:p>' + textRun('SKU: ABC-12 3') + '</w:p>' }
          : { text: 'SKU: ABC-12 3' },
        );
        const h = harness();
        if (kind === 'word')
          h.wordSdk.mockResolvedValue({
            text: 'SKU: ABC-12 3\n', coverage: 'unknown',
            segments: [{ start: 0, end: 13, kind: 'literal' }, { start: 13, end: 14, kind: 'scaffold' }],
          });
        h.ocrSdk.mockResolvedValueOnce({
          id: 'fixture-ocr-response', status: 'completed', output_text: 'SKU: ABC-12 3',
          usage: { input_tokens: 7, output_tokens: 9, total_tokens: 16 },
        });
        h.provider.mockRejectedValueOnce(
          new APIError(503, { usage: { prompt_tokens: 11, completion_tokens: 0 } }, 'private', new Headers()),
        );
        const first = await extract(h, f);
        expect(first.status).toBe('completed');
        expect(first.items).toHaveLength(1);
        expect(first.items[0]).toMatchObject({
          sku: 'ABC-12', mpn: null, quantity: null, unitPrice: null, currencyCode: null,
          sourceEvidence: {
            sourceId: `attachment:${f.sources[0]!.manifestId}`, quote: 'SKU: ABC-12', start: 0, end: 11,
          },
        });
        expect(await snapshot(f)).toMatchObject({
          status: 'completed', inputTokenCount: 11, outputTokenCount: 0,
          sourceSnapshotJson: {
            sourceSchemaVersion: 2,
            extraction: {
              method: 'regex', version: 'labelled-identifiers-v1',
              providerFailure: {
                code: 'PROVIDER_UNAVAILABLE', status: 503,
                usage: { status: 'known', inputTokens: 11, outputTokens: 0 },
              },
            },
          },
        });
        expect(first.sourceCoverage.status).toBe(kind === 'ocr' || kind === 'word' ? 'unknown' : 'complete');
        await expectReplays(h, f, first);
        expect(paidCalls(h)).toMatchObject({ provider: 1, ocrSdk: kind === 'ocr' ? 1 : 0 });
      },
    );

    it.each([true, false])(
      'a late outage from the old attempt, regex candidates=%s, cannot change the completed successor',
      async (candidates) => {
        const f = await fixture({ text: candidates ? 'SKU: ABC-12 3' : 'ABC-12 3' });
        const h = harness();
        const a = await pending(h, f);
        const winner = await reclaimByRefresh(h, f);
        a.result.reject(new APIConnectionError({}));
        expect(await a.run).toMatchObject(LOST_ATTEMPT);
        expect(await snapshot(f)).toEqual(winner);
        expect(h.provider).toHaveBeenCalledTimes(2);
      },
    );

    it.each(['source', 'authority'] as const)(
      'a successful fallback rechecks the actual %s before publishing',
      async (change) => {
        const f = await fixture({ text: 'SKU: ABC-12 3' });
        await expectFenced(
          f,
          () => (change === 'source' ? overwrite(f, 'SKU: XYZ-12 3') : revokeGrant(f, { isActive: false })),
          change === 'source' ? 409 : 403,
          (p) => p.result.reject(new APIConnectionError({})),
        );
      },
    );
  });

  describe('OCR', () => {
    it('captures and decodes image bytes, publishes literal evidence and replays with no new paid call', async () => {
      const f = await fixture({ image: true, freshCapture: true });
      const h = harness();
      const result = await extract(h, f);
      expect(result).toMatchObject({
        status: 'completed',
        sourceCoverage: {
          status: 'unknown',
          sources: [{}, {
            basis: 'ocr_transcription', visualCoverage: 'unknown', method: 'inbox-ocr-transcription-v1',
            byteHash: hash(f.bytes), textHash: hash('ABC-12 3'),
            ocr: {
              status: 'succeeded', provider: 'fixture', model: 'fixture', responseId: 'fixture-ocr-response',
              transcriptHash: hash('ABC-12 3'), usage: { status: 'known', inputTokens: 7, outputTokens: 9 },
            },
          }],
        },
        items: [{
          sku: 'ABC-12', quantity: 3, currencyCode: null,
          sourceEvidence: { quote: 'ABC-12 3', start: 0, end: 8, segments: [{ kind: 'literal', start: 0, end: 8 }] },
        }],
      });
      const row = await snapshot(f);
      expect(JSON.stringify(row.sourceSnapshotJson)).not.toContain('ABC-12');
      await expectReplays(h, f, result);
      expect(await snapshot(f)).toEqual(row);
      expect(paidCalls(h)).toMatchObject({ ocrSdk: 1, provider: 1 });
    });

    it('a configuration resolved after the lease was reclaimed starts no OCR and leaves the successor', async () => {
      const f = await fixture({ image: true });
      const a = harness();
      const bundle = gate<typeof a.bundle>(a.getBundle);
      const run = attempt(a, f);
      await bundle.entered;
      const successor = await reclaimByRetry(f);
      bundle.outcome.resolve(a.bundle);
      expect(await run).toMatchObject(LOST_ATTEMPT);
      expect(paidCalls(a)).toMatchObject({ ocrSdk: 0, provider: 0 });
      expect(await snapshot(f)).toEqual(successor);
    });

    it.each(['success', 'error'] as const)(
      'a late OCR %s after the lease expired starts no next paid call and cannot touch the successor',
      async (outcome) => {
        const f = await fixture({ image: true, statuses: ['stored', 'stored'] });
        const a = harness();
        const ocr = gate<Record<string, unknown>>(a.ocrSdk);
        const run = attempt(a, f);
        await ocr.entered;
        const successor = await reclaimByRetry(f);
        if (outcome === 'success')
          ocr.outcome.resolve({ id: 'late-ocr', status: 'completed', output_text: 'ABC-12 3' });
        else ocr.outcome.reject(new Error('synthetic late OCR failure'));
        expect(await run).toMatchObject(LOST_ATTEMPT);
        expect(paidCalls(a)).toMatchObject({ ocrSdk: 1, provider: 0 });
        expect(await snapshot(f)).toEqual(successor);
      },
    );

    it('a model configuration delayed after OCR is rechecked against the successor before the chat call', async () => {
      const f = await fixture({ image: true });
      const a = harness();
      a.getBundle.mockResolvedValueOnce(a.bundle);
      const bundle = gate<typeof a.bundle>(a.getBundle);
      const run = attempt(a, f);
      await bundle.entered;
      expect(a.ocrSdk).toHaveBeenCalledTimes(1);
      const successor = await reclaimByRetry(f);
      bundle.outcome.resolve(a.bundle);
      expect(await run).toMatchObject(LOST_ATTEMPT);
      expect(a.provider).not.toHaveBeenCalled();
      expect(await snapshot(f)).toEqual(successor);
    });

    it('a route disabled after OCR starts no structured call and does not fall back', async () => {
      const f = await fixture({ image: true });
      const h = harness();
      h.getBundle.mockResolvedValueOnce(h.bundle).mockRejectedValueOnce(new Error('synthetic disabled configuration'));
      expect(await extract(h, f)).toMatchObject({ status: 'disabled' });
      expect(paidCalls(h)).toMatchObject({ ocrSdk: 1, provider: 0 });
      expect((await snapshot(f)).errorCode).toBe('AI_PROVIDER_NOT_CONFIGURED');
    });

    it.each(['authority', 'disk', 'descriptor', 'hash', 'status'] as const)(
      'a %s change during OCR fails the attempt if legal, or is refused by the database if sealed',
      async (change) => {
        const f = await fixture({ image: true });
        const h = harness();
        const ocr = gate<Record<string, unknown>>(h.ocrSdk);
        const run = attempt(h, f);
        await ocr.entered;
        const before = await snapshot(f);
        if (change === 'authority') await revokeGrant(f);
        else if (change === 'disk') overwrite(f, 'changed bytes');
        else await expect(immutableChanges[change](f)).rejects.toThrow(/immutable/);
        ocr.outcome.resolve({ id: 'fixture-ocr', status: 'completed', output_text: 'ABC-12 3' });
        if (change === 'authority' || change === 'disk') {
          expect(await run).toMatchObject({ status: change === 'authority' ? 403 : 409 });
          expect(await snapshot(f)).toEqual(before);
        } else expect(await run).toMatchObject({ status: 'completed', items: [{ sku: 'ABC-12', quantity: 3 }] });
      },
    );

    it.each(['empty', 'failure', 'resource'] as const)(
      'an OCR %s outcome with no eligible text still fences the consumed image bytes',
      async (outcome) => {
        const f = await fixture({ image: true });
        const h = harness();
        if (outcome === 'failure') h.ocrSdk.mockRejectedValue(new Error('synthetic failure'));
        else
          h.ocrSdk.mockResolvedValue({
            id: 'no-text', status: outcome === 'resource' ? 'incomplete' : 'completed', output_text: '',
            ...(outcome === 'resource' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
          });
        const seen = changeBytesAfterPrepare(h, f, (prepared) => {
          expect(prepared.consumedSourceIds).toEqual([`attachment:${f.sources[0]!.manifestId}`]);
        });
        await expect(extract(h, f)).rejects.toMatchObject({ status: 409 });
        expect(h.provider).not.toHaveBeenCalled();
        expect(await snapshot(f)).toEqual(seen.before);
      },
    );
  });

  describe('DOCX and XLSX', () => {
    it.each(['', 'BODY-SKU 4'])(
      'extracts a captured DOCX with body %j and replays exact evidence with no new provider call',
      async (body) => {
        const f = await fixture({ docxBody: ordinaryDocx, freshCapture: true, body });
        const h = harness();
        const result = await extract(h, f);
        expect(result).toMatchObject({
          status: 'completed', generation: 1, promptVersion: CURRENT_POLICY,
          sourceCoverage: {
            status: 'complete',
            sources: [
              { outcome: body ? 'included' : 'empty' },
              {
                fileName: 'quote.docx', outcome: 'included', method: DOCX_METHOD, nativeCoverage: 'complete',
                coverageReasons: [],
              },
            ],
          },
          items: [{
            sku: 'ABC-12', quantity: 3, unit: null, unitPrice: null, currencyCode: null,
            sourceEvidence: {
              sourceId: `attachment:${f.sources[0]!.manifestId}`, quote: 'ABC-12 3\n', start: 0, end: 9,
              segments: [{ start: 0, end: 8, kind: 'literal' }],
            },
          }],
        });
        const row = await snapshot(f);
        expect(row.sourceSnapshotJson).toMatchObject({
          sourceSchemaVersion: 2, policyVersion: CURRENT_POLICY, generation: 1,
        });
        expect(JSON.stringify(row.sourceSnapshotJson)).not.toMatch(/storageKey|untrustedSourceWindows|"text":|ABC-12/);
        await expectReplays(h, f, result);
        expect(await snapshot(f)).toEqual(row);
        expect(h.provider).toHaveBeenCalledTimes(1);
      },
    );

    const DELETED = `<w:p><w:del>${textRun('DELETED')}</w:del></w:p>`;
    const UNKNOWN_PROPERTY = '<w:p><w:r><w:rPr><w:unknownProperty/></w:rPr></w:r></w:p>';
    it.each([
      { content: 'nothing', body: '', coverage: 'complete' },
      { content: 'a drawing', body: '<w:p><w:r><w:drawing/></w:r></w:p>', coverage: 'partial' },
      { content: 'a tracked deletion', body: DELETED, coverage: 'partial' },
      {
        content: 'a cached field',
        body: `<w:p><w:fldSimple w:instr="DATE">${textRun('CACHED')}</w:fldSimple></w:p>`, coverage: 'partial',
      },
      { content: 'an unknown run property', body: UNKNOWN_PROPERTY, coverage: 'unknown' },
    ])('a DOCX holding $content and no text persists $coverage coverage, no model', async ({ body, coverage }) => {
      const f = await fixture({ docxBody: body, freshCapture: true });
      const h = harness();
      const result = await extract(h, f);
      expect(result).toMatchObject({
        status: coverage === 'complete' ? 'no_text' : 'completed', items: [],
        sourceCoverage: {
          status: coverage,
          sources: [{ outcome: 'empty' }, { outcome: 'empty', nativeCoverage: coverage }],
        },
      });
      await expectReplays(h, f, result);
      expect(h.provider).not.toHaveBeenCalled();
    });

    it.each([
      { content: 'a tracked deletion', body: ordinaryDocx + DELETED, coverage: 'partial' },
      { content: 'an unknown run property', body: ordinaryDocx + UNKNOWN_PROPERTY, coverage: 'unknown' },
    ])('a DOCX with text plus $content persists items under $coverage coverage', async ({ body, coverage }) => {
      const f = await fixture({ docxBody: body, freshCapture: true });
      expect(await extract(harness(), f)).toMatchObject({
        status: 'completed',
        sourceCoverage: {
          status: coverage,
          sources: [{ outcome: 'empty' }, { outcome: 'included', nativeCoverage: coverage }],
        },
        items: [{ sku: 'ABC-12', quantity: 3 }],
      });
    });

    it('extracts an attachment-only XLSX with exact cell evidence and a null absent currency', async () => {
      const f = await fixture({ xlsx: true });
      const h = harness();
      const result = await extract(h, f);
      expect(result).toMatchObject({
        status: 'completed', generation: 1, sourceCoverage: { status: 'complete' },
        items: [{
          sku: 'ABC-12', quantity: 3, currencyCode: null,
          sourceEvidence: {
            sourceId: `attachment:${f.sources[0]!.manifestId}`,
            segments: expect.arrayContaining([
              expect.objectContaining({ sheet: 'Offer', cell: 'A1' }),
              expect.objectContaining({ sheet: 'Offer', cell: 'B1' }),
            ]),
          },
        }],
      });
      const row = await snapshot(f);
      expect(row.sourceSnapshotJson).toMatchObject({ sourceHash: result.currentSourceHash, generation: 1 });
      expect(JSON.stringify(row.sourceSnapshotJson)).not.toMatch(/storageKey|untrustedSourceWindows|"text":/);
      await expectReplays(h, f, result);
      expect(h.provider).toHaveBeenCalledTimes(1);
    });
  });

  describe('older policies', () => {
    it.each(cross(['email-native-v2-evidence-v1', 'email-native-v4-ocr-evidence-v1'], DOCX_OR_WORD))(
      'a result from %s needs an explicit generation and hash to refresh, and the sealed %s source survives',
      async (policy, kind) => {
        const f = await fixture({ ...sourceOptions(kind), freshCapture: true });
        const h = harness();
        const first = await extract(h, f);
        const descriptor = await messageRow(f);
        const oldHash = hash('previous-v2-source-policy');
        await prisma.emailExtractionJob.update({
          where: jobKey(f),
          data: {
            sourceContentHash: oldHash, promptVersion: policy,
            sourceSnapshotJson: { sourceHash: oldHash, sourceSchemaVersion: 2, policyVersion: policy, generation: 1 },
          },
        });
        const before = await snapshot(f);
        const diskRead = jest.spyOn(attachments, 'readVerifiedInboundIntakeSource');
        const current = await view(h, f);
        expect(current).toMatchObject({ status: 'source_changed', generation: 1, items: [] });
        await expect(extract(h, f)).rejects.toMatchObject({ response: { code: 'EMAIL_EXTRACTION_SOURCE_CHANGED' } });
        await expect(extract(h, f, refresh(1, oldHash))).rejects.toMatchObject({
          response: { code: 'EMAIL_EXTRACTION_SOURCE_VERSION_CONFLICT' },
        });
        expect(diskRead).not.toHaveBeenCalled();
        expect(h.provider).toHaveBeenCalledTimes(1);
        expect(await snapshot(f)).toEqual(before);
        const refreshed = await extract(h, f, refresh(first.generation, current.currentSourceHash));
        expect(refreshed).toMatchObject({ status: 'completed', generation: 2, promptVersion: CURRENT_POLICY });
        expect(await messageRow(f)).toEqual(descriptor);
        expect(await extract(h, f)).toEqual(refreshed);
        expect(h.provider).toHaveBeenCalledTimes(2);
      },
    );

    it.each(DOCX_OR_WORD)(
      'a legacy null receipt for a %s source reads with stable item IDs and no binary work until refreshed',
      async (kind) => {
        const f = await fixture({ ...sourceOptions(kind), body: 'BODY-SKU 4', freshCapture: true });
        const h = harness();
        await extract(h, f);
        await prisma.emailExtractionJob.update({
          where: jobKey(f),
          data: {
            sourceSchemaVersion: null, sourceSnapshotJson: Prisma.DbNull, sourceContentHash: hash('BODY-SKU 4'),
            promptVersion: 'email-products-v1',
          },
        });
        const before = await snapshot(f);
        const diskRead = jest.spyOn(attachments, 'readVerifiedInboundIntakeSource');
        const legacy = await view(h, f);
        expect(legacy).toMatchObject({
          status: 'completed', generation: 1, sourceCoverage: { status: 'unknown' },
          items: [{ id: before.items[0]!.id }],
        });
        expect(await extract(h, f)).toEqual(legacy);
        expect(diskRead).not.toHaveBeenCalled();
        expect(h.provider).toHaveBeenCalledTimes(1);
        expect(await snapshot(f)).toEqual(before);
        expect(await extract(h, f, refresh(legacy.generation, legacy.currentSourceHash))).toMatchObject({
          status: 'completed', generation: 2,
          sourceCoverage: { status: kind === 'word' ? 'unknown' : 'complete' },
        });
        expect(h.provider).toHaveBeenCalledTimes(2);
      },
    );
  });

  describe('publication fences', () => {
    it('shows body evidence and every observed, failed and quarantined source as partial coverage', async () => {
      const f = await fixture({ body: 'ABC-12 3', statuses: ['observed', 'failed', 'quarantined'] });
      expect(await extract(harness(), f)).toMatchObject({
        status: 'completed',
        sourceCoverage: {
          status: 'partial',
          sources: [
            { sourceId: 'body', outcome: 'included' },
            { outcome: 'pending' },
            { outcome: 'failed' },
            { outcome: 'quarantined' },
          ],
        },
        items: [{ sourceEvidence: { sourceId: 'body' } }],
      });
    });

    it.each(['observed', 'failed', 'quarantined'] as const)(
      'a legal body change is fenced when the only manifest is %s',
      async (status) => {
        const f = await fixture({ body: 'ABC-12 3', statuses: [status] });
        await expectFenced(f, () =>
          prisma.salesIntakeMessage.update({ where: { id: f.messageId }, data: { bodyText: 'ABC-12 3 changed' } }),
        );
      },
    );

    it.each(['failed', 'quarantined'] as const)(
      'a legal lease-owned move of the manifest from observed to %s is fenced',
      async (status) => {
        const f = await fixture({ body: 'ABC-12 3', statuses: ['observed'] });
        const manifestId = f.sources[0]!.manifestId;
        await expectFenced(f, () => finishObserved(manifestId, status));
        expect(await prisma.salesIntakeEmailAttachment.findUniqueOrThrow({ where: { id: manifestId } })).toMatchObject({
          status, processingLeaseToken: null,
          processingLeaseUntil: null,
        });
      },
    );

    it.each(cross(['missing-bytes', 'changed-bytes'] as const, ORDINARY))(
      '%s on disk for a %s source is rejected before publication with no failure or items written',
      async (change, kind) => {
        const f = await fixture(sourceOptions(kind));
        await expectFenced(f, () => {
          if (change === 'missing-bytes') fs.unlinkSync(f.sources[0]!.storagePath!);
          else overwrite(f, 'XYZ-12 3');
        });
      },
    );

    it.each(cross(['descriptor', 'hash', 'status', 'parent', 'attachment-delete', 'retention'] as const, ORDINARY))(
      'the database refuses a %s change on a sealed %s source and the attempt still completes',
      async (change, kind) => {
        const f = await fixture(sourceOptions(kind));
        const source = f.sources[0]!;
        const sealedRows = () =>
          Promise.all([
            messageRow(f),
            prisma.salesIntakeEmailAttachment.findUniqueOrThrow({ where: { id: source.manifestId } }),
            prisma.attachment.findUniqueOrThrow({ where: { id: source.attachmentId! } }),
          ]);
        const p = await pending(harness(), f);
        const before = await sealedRows();
        // This is database refusal evidence, not a successful application drift.
        await expect(immutableChanges[change](f)).rejects.toThrow(/immutable/);
        expect(await sealedRows()).toEqual(before);
        expect(fs.readFileSync(source.storagePath!)).toEqual(f.bytes);
        succeed(p);
        expect(await p.run).toMatchObject({
          status: 'completed', generation: 1, items: [{ sku: 'ABC-12', quantity: 3 }],
        });
      },
    );

    const GRANT_SOURCES: ManifestStatus[][] = [[], ['observed'], ['failed'], ['quarantined'], ['stored']];
    it.each(GRANT_SOURCES.map((statuses) => ({ statuses })))(
      'a mailbox grant revoked during the model call is enforced for sources $statuses',
      async ({ statuses }) => {
        const f = await fixture({ body: 'ABC-12 3', statuses });
        await expectFenced(f, () => revokeGrant(f), 403);
      },
    );

    it.each(cross(['source', 'authority'] as const, ORDINARY))(
      'a %s change on a %s source is not turned into an owned provider failure',
      async (change, kind) => {
        const f = await fixture({
          body: 'ABC-12 3', statuses: change === 'authority' ? [] : ['stored'],
          ...sourceOptions(kind),
        });
        await expectFenced(
          f,
          () => (change === 'source' ? overwrite(f, 'XYZ-12 3') : revokeGrant(f, { isActive: false })),
          change === 'source' ? 409 : 403,
          (p) => p.result.reject(new Error('private provider failure')),
        );
      },
    );

    it.each(['docx', 'ocr', 'word'] as const)(
      'denied mailbox permission starts no binary preparation, reservation or provider work for %s',
      async (kind) => {
        const f = await fixture({ ...sourceOptions(kind), freshCapture: true });
        await revokeGrant(f);
        const h = harness();
        const diskRead = jest.spyOn(attachments, 'readVerifiedInboundIntakeSource');
        await expect(extract(h, f)).rejects.toMatchObject({ status: 403 });
        expect(diskRead).not.toHaveBeenCalled();
        expect(h.available).not.toHaveBeenCalled();
        expect(paidCalls(h)).toMatchObject({ provider: 0, ocrSdk: 0, wordSdk: 0 });
        expect(await jobCount(f)).toBe(0);
      },
    );

    it.each(DOCX_OR_WORD)('current authority is rechecked before a successful %s publication', async (kind) => {
      const f = await fixture({ ...sourceOptions(kind), freshCapture: true });
      await expectFenced(f, () => revokeGrant(f), 403);
    });

    it('fences the bytes of a DOCX refused for size even when only body evidence reaches the model', async () => {
      const f = await fixture({ body: 'ABC-12 3', docxBody: '<w:p>'.repeat(65) + '</w:p>'.repeat(65) });
      await expectFenced(f, () => overwrite(f, 'changed DOCX'));
    });

    it('fences an earlier prepared TXT after a later DOCX exhausts the preparation budget', async () => {
      const text = 'TXT-SKU 3';
      const f = await fixture({ leadingText: text, docxBody: ordinaryDocx, statuses: ['stored', 'stored'] });
      await expectFencedWhenBudgetExpires(f, f.sources[1]!.attachmentId!, (prepared) => {
        expect(prepared).toMatchObject({
          outcome: 'incomplete', windows: [], inputCharCount: 0,
          sourceCoverage: {
            sources: [
              { outcome: 'empty' },
              {
                outcome: 'resource_limit', method: 'native_txt', textHash: hash(text), includedCharCount: 0,
                windows: [],
              },
              { outcome: 'resource_limit', method: DOCX_METHOD },
            ],
          },
        });
      });
    });

    it('fences verified DOCX bytes when preparation expires right after the disk read', async () => {
      const f = await fixture({ body: 'ABC-12 3', docxBody: ordinaryDocx, freshCapture: true });
      await expectFencedWhenBudgetExpires(f, f.sources[0]!.attachmentId!, (prepared) => {
        expect(prepared).toMatchObject({
          windows: [], sourceCoverage: { sources: [{}, { outcome: 'resource_limit', method: DOCX_METHOD }] },
        });
      });
    });
  });

  describe('retries and rollback', () => {
    it.each(cross(['success', 'error'] as const, ORDINARY))(
      'an old attempt ending in %s on a %s source cannot change the completed refreshed successor',
      async (outcome, kind) => {
        const f = await fixture(sourceOptions(kind));
        const h = harness();
        const a = await pending(h, f);
        const winner = await reclaimByRefresh(h, f);
        if (outcome === 'success') a.result.resolve(answer(a.request));
        else a.result.reject(new Error('private old failure'));
        expect(await a.run).toMatchObject(LOST_ATTEMPT);
        expect(await snapshot(f)).toEqual(winner);
      },
    );

    it('admits one concurrent refresh and rejects a duplicate or lost ack without paying twice', async () => {
      const f = await fixture();
      const h = harness();
      const old = await extract(h, f);
      const request = refresh(old.generation, old.currentSourceHash);
      const p = await pending(h, f, request);
      await expect(extract(h, f, request)).rejects.toMatchObject({ status: 409 });
      expect(await view(h, f)).toMatchObject({ generation: 2, items: [], sourceCoverage: { status: 'unknown' } });
      expect((await snapshot(f)).sourceSnapshotJson).toMatchObject({ generation: 1 });
      succeed(p);
      await p.run;
      const completed = await snapshot(f);
      await expect(extract(h, f, request)).rejects.toMatchObject({
        response: { code: 'EMAIL_EXTRACTION_SOURCE_VERSION_CONFLICT' },
      });
      expect(await extract(h, f)).toEqual(await view(h, f));
      expect(await snapshot(f)).toEqual(completed);
      expect(h.provider).toHaveBeenCalledTimes(2);
    });

    it.each(cross(['zero-cas', 'insert', 'post-write-expiry'] as const, [...WITH_OCR, 'regex'] as const))(
      'a %s fault rolls back the %s snapshot and prior items together',
      async (fault, kind) => {
        const f = await fixture(sourceOptions(kind));
        const first = await extract(harness(), f);
        let inserted = false;
        // post-write-expiry: the lease must be live at the claim and expire during the write.
        // It is set 2 s ahead and the write waits on the database clock until it has passed,
        // so the window is hit regardless of host load (a fixed 150 ms lease raced the claim).
        let leaseEnd: Date | undefined;
        const h = harness(hookedClient({
          updateJobs: fault !== 'zero-cas' ? undefined : async (args, tx) =>
            args.data.status === 'completed' ? { count: 0 } : tx.emailExtractionJob.updateMany(args),
          createItems: async (args, tx) => {
            const result = await tx.emailExtractedItem.createMany(args);
            inserted = true;
            if (fault === 'insert') throw new Error('synthetic insert failure');
            if (fault === 'post-write-expiry')
              await tx.$queryRaw`SELECT 1 FROM pg_sleep(
                GREATEST(0, EXTRACT(EPOCH FROM (${leaseEnd}::timestamptz - clock_timestamp()))) + 0.05)`;
            return result;
          },
        }));
        const p = await pending(h, f, refresh(first.generation, first.currentSourceHash));
        if (fault === 'post-write-expiry') {
          const rows = await prisma.$queryRaw<Array<{ until: Date }>>`
            UPDATE email_extraction_jobs SET "leaseUntil" = clock_timestamp() + interval '2 seconds'
            WHERE "tenantId" = ${tenantId} AND "messageId" = ${f.messageId}::uuid
            RETURNING "leaseUntil" AS until`;
          expect(rows).toHaveLength(1);
          leaseEnd = rows[0]!.until;
        }
        const before = await snapshot(f);
        if (kind === 'regex') p.result.reject(new APIConnectionError({}));
        else succeed(p);
        const error = await p.run;
        if (fault === 'insert') expect(error).toEqual(new Error('synthetic insert failure'));
        else expect(error).toMatchObject({ status: 409 });
        expect(inserted).toBe(fault !== 'zero-cas');
        expect(await snapshot(f)).toEqual(before);
      },
    );

    it.each(WITH_OCR)('recovers the exact %s receipt after an unknown commit acknowledgement', async (kind) => {
      const f = await fixture(sourceOptions(kind));
      const h = harness(hookedClient({
        afterCompleted: () => {
          throw new Error('synthetic lost acknowledgement');
        },
      }));
      await expect(extract(h, f)).rejects.toThrow('synthetic lost acknowledgement');
      const before = await snapshot(f);
      expect(before.status).toBe('completed');
      expect(await extract(h, f)).toEqual(await view(h, f));
      expect(await snapshot(f)).toEqual(before);
      expect(paidCalls(h)).toMatchObject({ provider: 1, ocrSdk: kind === 'ocr' ? 1 : 0 });
    });
  });

  describe('nothing to extract', () => {
    it.each(['complete', 'partial', 'unknown'])('records empty %s coverage with no provider call', async (coverage) => {
      const f = await fixture({
        statuses: coverage === 'partial' ? ['quarantined'] : [], unknown: coverage === 'unknown',
      });
      const h = harness();
      expect(await extract(h, f)).toMatchObject({
        status: coverage === 'complete' ? 'no_text' : 'completed', sourceCoverage: { status: coverage },
        items: [],
      });
      expect(h.provider).not.toHaveBeenCalled();
    });

    it('persists and replays no_text for a verified empty TXT attachment', async () => {
      const f = await fixture({ text: ' ' });
      const h = harness();
      const result = await extract(h, f);
      expect(result).toMatchObject({
        status: 'no_text', generation: 1,
        sourceCoverage: { status: 'complete', sources: [{ outcome: 'empty' }, { outcome: 'empty' }] },
      });
      expect((await snapshot(f)).sourceSnapshotJson).toMatchObject({ outcome: 'no_text', generation: 1 });
      await expectReplays(h, f, result);
      expect(paidCalls(h)).toMatchObject({ provider: 0, ocrSdk: 0, wordSdk: 0 });
    });

    it.each(WITH_OCR)('a disabled provider reads no bytes and acquires no job for a %s source', async (kind) => {
      const f = await fixture(sourceOptions(kind));
      const h = harness();
      h.available.mockResolvedValue(false);
      fs.unlinkSync(f.sources[0]!.storagePath!);
      expect(await extract(h, f)).toMatchObject({ status: 'disabled' });
      expect(await jobCount(f)).toBe(0);
      expect(paidCalls(h)).toMatchObject({ provider: 0, ocrSdk: 0, wordSdk: 0 });
    });
  });
});
