/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as ExcelJS from 'exceljs';
import sharp from 'sharp';
import PDFDocument from 'pdfkit';
import { InboxOcrProvider } from './inbox-ocr.provider';
import { InboxDocxSourceService } from './inbox-docx-source.service';
import { InboxLegacyWordSourceService } from './inbox-legacy-word-source.service';
import { RemoteLegacyWordParser } from '../../common/legacy-word-worker.client';
import { LegacyWordError } from '../../common/legacy-word-native';
import { DOCX_MIME_TYPE } from '../../common/bounded-docx-admission';
import { InboxExtractionSourceService } from './inbox-extraction-source.service';
import { SupplierDocumentExtractionService } from '../../procurement/supplier-document-extraction.service';
import type { PrismaService } from '../../database/prisma.service';
import type { AttachmentsService } from '../../attachments/attachments.service';
import type { EmailConnectorAccessService } from '../../email/email-connector-access.service';
import type { AuthUser } from '../../auth/auth.types';

// Unit boundary only: verified storage and mailbox authority have their own
// integration contracts; keep their application-wide dependency graphs out.
jest.mock('../../attachments/attachments.service', () => ({
  AttachmentsService: class {},
}));
jest.mock('../../database/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../../email/email-connector-access.service', () => ({
  EmailConnectorAccessService: class {},
}));
jest.mock('../../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('node:perf_hooks', () => ({ performance: { now: () => Date.now() } }));

const actor = { id: 'user', tenantId: 'tenant' } as AuthUser;
const hash = (bytes: string | Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
function stored(
  index: number,
  bytes = Buffer.from('ABC-12 3 PCS'),
  fileName = 'offer.txt',
  mimeType = 'text/plain',
) {
  return {
    id: `manifest-${index}`,
    tenantId: 'tenant',
    threadId: 'thread',
    messageId: 'message',
    ordinal: index,
    status: 'stored',
    attachmentId: `attachment-${index}`,
    fileName,
    mimeType,
    declaredSize: bytes.length,
    actualSize: bytes.length,
    contentHash: hash(bytes),
    provider: 'imap',
    connectorId: 'connector',
    providerMessageId: 'provider-message',
    providerPartPath: String(index),
    providerAttachmentId: null,
    attachment: {
      id: `attachment-${index}`,
      uploadState: 'ready',
      entityType: 'sales_intake_message',
      entityId: 'message',
      fileName,
      mimeType,
      fileSize: bytes.length,
      contentHash: hash(bytes),
      storageKey: '/secret/storage',
    },
    bytes,
  };
}
type FixtureManifest = ReturnType<typeof stored>;
function setup(
  manifests: FixtureManifest[] = [],
  body = '',
  messageOverrides: Record<string, unknown> = {},
  ocr?: InboxOcrProvider,
  nativeOverride?: SupplierDocumentExtractionService,
  word?: InboxLegacyWordSourceService,
) {
  const message = {
    id: 'message',
    threadId: 'thread',
    bodyText: body,
    direction: 'incoming',
    emailAttachmentDescriptorHash: 'sealed-hash',
    emailAttachmentDescriptorCount: manifests.length,
    emailAttachmentDeclaredTotalSize: BigInt(
      manifests.reduce((total, row) => total + row.declaredSize, 0),
    ),
    emailAttachmentDescriptorSealedAt: new Date(),
    emailAttachmentDescriptorStatus: 'accepted',
    ...messageOverrides,
  };
  const prisma = {
    connectionEnabled: true,
    salesIntakeMessage: { findFirst: jest.fn().mockResolvedValue(message) },
    salesIntakeEmailAttachment: {
      count: jest.fn().mockResolvedValue(manifests.length),
      findMany: jest
        .fn()
        .mockImplementation(() => Promise.resolve(manifests.slice(0, 10))),
    },
  };
  const attachments = {
    readVerifiedInboundIntakeSource: jest
      .fn()
      .mockImplementation((id: string) => {
        const row = manifests.find((manifest) => manifest.attachmentId === id)!;
        return Promise.resolve({
          binary: {
            attachmentId: id,
            tenantId: 'tenant',
            entityType: 'sales_intake_message',
            entityId: 'message',
            contentHash: row.contentHash,
            buffer: row.bytes,
          },
          provenance: {
            manifestId: row.id,
            messageId: 'message',
            threadId: 'thread',
          },
        });
      }),
  };
  const native = nativeOverride ?? new SupplierDocumentExtractionService();
  const docxAdapter = new InboxDocxSourceService();
  const access = {
    requireThreadCapability: jest.fn().mockResolvedValue(undefined),
  };
  const service = new InboxExtractionSourceService(
    prisma as unknown as PrismaService,
    attachments as unknown as AttachmentsService,
    native,
    access as unknown as EmailConnectorAccessService,
    docxAdapter,
    ocr,
    word,
  );
  return { service, prisma, attachments, native, docxAdapter, access, message };
}

async function image(format: 'png' | 'jpeg' | 'webp' = 'png') {
  return sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).toFormat(format).toBuffer();
}
async function scanPdf() {
  const png = await image();
  const document = new PDFDocument();
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.on('end', () => resolve(Buffer.concat(chunks)));
    document.on('error', reject);
  });
  document.image(png, 20, 20);
  document.end();
  return done;
}
function ocrBoundary(text = 'SKU: АБ-12 שלום 😀\nQuantity: [unreadable]') {
  const create = jest.fn().mockResolvedValue({ id: 'synthetic-ocr', status: 'completed', output_text: text,
    usage: { input_tokens: 9, output_tokens: 12, total_tokens: 21 } });
  const factory = { getClientBundle: jest.fn().mockResolvedValue({ config: { providerCode: 'synthetic', model: 'synthetic-vision' }, client: { responses: { create } } }) };
  return { create, factory, provider: new InboxOcrProvider(factory as never), text };
}

describe('legacy Word preparation (worker responses doubled)', () => {
  const bytes = Buffer.from('synthetic stored Word boundary');
  const text = '😀 SKU: АБ-12 שלום\n[pic]';
  const literalEnd = text.indexOf('\n');
  const segments = [{ start: 0, end: literalEnd, kind: 'literal' as const }, { start: literalEnd, end: text.length, kind: 'scaffold' as const }];
  function wordSource(response: { text: string; segments: typeof segments; coverage: 'unknown' } | Error = { text, segments, coverage: 'unknown' }) {
    const getText = jest.fn().mockImplementation(async () => { if (response instanceof Error) throw response; return response; });
    return { getText, adapter: new InboxLegacyWordSourceService({ getText } as unknown as RemoteLegacyWordParser) };
  }
  it('prepares verified bytes and exact native windows without OCR or native CFB parsing; GET remains metadata-only', async () => {
    const word = wordSource();
    const ocr = { transcribe: jest.fn() } as unknown as InboxOcrProvider;
    const f = setup([stored(0, bytes, 'quote.doc', 'application/msword')], '', {}, ocr, undefined, word.adapter);
    const native = jest.spyOn(f.native, 'validateEvidence');
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    expect(word.getText).not.toHaveBeenCalled();
    expect(f.attachments.readVerifiedInboundIntakeSource).not.toHaveBeenCalled();
    const prepared = await f.service.prepare(snapshot, actor);
    expect(prepared).toMatchObject({ outcome: 'ready', consumedSourceIds: ['attachment:manifest-0'], sourceCoverage: { status: 'unknown', sources: [{ outcome: 'empty' }, { outcome: 'included', method: 'inbox-legacy-word-native-v1', version: '1', nativeCoverage: 'unknown', byteHash: hash(bytes), textHash: hash(text) }] } });
    expect(prepared.windows[0]).toEqual({ sourceId: 'attachment:manifest-0', windowId: 'attachment:manifest-0:w0', start: 0, end: text.length, text, segments });
    expect(word.getText).toHaveBeenCalledWith(bytes, expect.objectContaining({ remainingBudgetMs: expect.any(Number) }));
    expect(native).not.toHaveBeenCalled();
    expect(ocr.transcribe).not.toHaveBeenCalled();
    const receipt = JSON.stringify(f.service.toSnapshotJson(snapshot, prepared, 1));
    expect(receipt).not.toContain(text);
    expect(receipt).not.toContain('/secret');
  });
  it.each(['', '[pic]\n'])('keeps empty/image-only Word %j incomplete with unknown coverage and no eligible windows', async (value) => {
    const word = wordSource({ text: value, segments: value ? [{ start: 0, end: value.length, kind: 'scaffold' }] : [], coverage: 'unknown' });
    const f = setup([stored(0, bytes, 'quote.doc', 'application/msword')], '', {}, undefined, undefined, word.adapter);
    expect(await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor)).toMatchObject({ outcome: 'incomplete', windows: [], consumedSourceIds: ['attachment:manifest-0'], sourceCoverage: { status: 'unknown', sources: [{}, { outcome: 'empty', nativeCoverage: 'unknown', textHash: hash(value) }] } });
  });
  it.each(['WORD_INVALID', 'WORD_UNSUPPORTED', 'WORD_INVALID_OUTPUT', 'WORD_RESOURCE_LIMIT_EXCEEDED', 'WORD_SANDBOX_UNAVAILABLE'] as const)('keeps %s explicit, consumed and incomplete with zero OCR', async (code) => {
    const word = wordSource(new LegacyWordError(code));
    const transcribe = jest.fn();
    const f = setup([stored(0, bytes, 'quote.doc', 'application/msword')], '', {}, { transcribe } as unknown as InboxOcrProvider, undefined, word.adapter);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result).toMatchObject({ outcome: 'incomplete', windows: [], consumedSourceIds: ['attachment:manifest-0'], sourceCoverage: { status: 'unknown', sources: [{}, { outcome: code.includes('RESOURCE') ? 'resource_limit' : 'failed', reason: code, method: 'inbox-legacy-word-native-v1', nativeCoverage: 'unknown', textHash: null }] } });
    expect(transcribe).not.toHaveBeenCalled();
  });
  it('retains consumed Word identity when the remaining budget ends after the disk read', async () => {
    const word = wordSource();
    const f = setup([stored(0, bytes, 'quote.doc', 'application/msword')], '', {}, undefined, undefined, word.adapter);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    const controller = new AbortController();
    const read = f.attachments.readVerifiedInboundIntakeSource.getMockImplementation()!;
    f.attachments.readVerifiedInboundIntakeSource.mockImplementation(async (...args) => { const result = await read(...args); controller.abort(); return result; });
    expect(await f.service.prepare(snapshot, actor, { signal: controller.signal })).toMatchObject({ outcome: 'incomplete', consumedSourceIds: ['attachment:manifest-0'], sourceCoverage: { sources: [{}, { outcome: 'resource_limit', method: 'inbox-legacy-word-native-v1', nativeCoverage: 'unknown' }] } });
    expect(word.getText).not.toHaveBeenCalled();
  });
});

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
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;


describe('InboxExtractionSourceService', () => {
  it.each(['png', 'jpeg', 'webp'] as const)('admits actual decoded %s and retains exact transcription, usage, unknown coverage and no transcript in the receipt', async (format) => {
    const ocr = ocrBoundary();
    const bytes = await image(format);
    const f = setup([stored(0, bytes, `scan.${format}`, `image/${format}`)], '', {}, ocr.provider);
    const beforeDispatch = jest.fn().mockResolvedValue(undefined);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    const result = await f.service.prepare(snapshot, actor, { beforeDispatch });
    expect(result).toMatchObject({ outcome: 'ready', consumedSourceIds: ['attachment:manifest-0'], sourceCoverage: { status: 'unknown', sources: [{}, {
      outcome: 'included', basis: 'ocr_transcription', method: 'inbox-ocr-transcription-v1', visualCoverage: 'unknown', textHash: hash(ocr.text),
      ocr: { status: 'succeeded', provider: 'synthetic', model: 'synthetic-vision', responseId: 'synthetic-ocr', transcriptHash: hash(ocr.text), usage: { status: 'known', inputTokens: 9, outputTokens: 12 } },
    }] } });
    expect(result.windows[0]).toMatchObject({ text: ocr.text, start: 0, end: ocr.text.length, segments: [{ start: 0, end: ocr.text.length, kind: 'literal' }] });
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    expect(ocr.create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.service.toSnapshotJson(snapshot, result, 1))).not.toContain(ocr.text);
  });

  it('admits a genuine scanned PDF before sending the entire document once to OCR', async () => {
    const ocr = ocrBoundary();
    const bytes = await scanPdf();
    const native = new SupplierDocumentExtractionService({ getInfo: async () => ({ total: 1 }), getText: async () => ({ total: 1, text: '', segments: [] }) });
    const f = setup([stored(0, bytes, 'scan.pdf', 'application/pdf')], '', {}, ocr.provider, native);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result.windows[0]!.text).toBe(ocr.text);
    expect(result.sourceCoverage.status).toBe('unknown');
    expect(ocr.create.mock.calls[0]![0].input[0].content[0]).toMatchObject({ type: 'input_file', file_data: `data:application/pdf;base64,${bytes.toString('base64')}` });
    expect(ocr.create).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('preserves mixed PDF native text on unavailable OCR and replaces it rather than appending on success=%s', async (success) => {
    const text = 'Native ABC-12 product quotation with readable text';
    const ocr = ocrBoundary('OCR whole document ABC-12');
    if (!success) ocr.factory.getClientBundle.mockRejectedValue(new ForbiddenException());
    const native = new SupplierDocumentExtractionService({ getInfo: async () => ({ total: 2 }), getText: async () => ({ total: 2, text, segments: [{ start: 0, end: text.length, kind: 'literal', page: 1 }] }) });
    const f = setup([stored(0, await scanPdf(), 'mixed.pdf', 'application/pdf')], '', {}, ocr.provider, native);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result.windows).toHaveLength(1);
    expect(result.windows[0]!.text).toBe(success ? ocr.text : text);
    expect(result.sourceCoverage.status).toBe('unknown');
    expect(result.sourceCoverage.sources[1]!.basis).toBe(success ? 'ocr_transcription' : undefined);
    expect(result.sourceCoverage.sources[1]!.ocr!.status).toBe(success ? 'succeeded' : 'needs_manual');
  });

  it('retains unknown raster coverage for a nonempty PDF text layer without duplicating OCR', async () => {
    const text = 'Native ABC-12 product quotation with readable text';
    const ocr = ocrBoundary();
    const native = new SupplierDocumentExtractionService({ getInfo: async () => ({ total: 1 }), getText: async () => ({ total: 1, text, segments: [{ start: 0, end: text.length, kind: 'literal', page: 1 }] }) });
    const f = setup([stored(0, await scanPdf(), 'native.pdf', 'application/pdf')], '', {}, ocr.provider, native);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result.windows[0]!.text).toBe(text);
    expect(result.sourceCoverage).toMatchObject({ status: 'unknown', sources: [{}, { visualCoverage: 'unknown' }] });
    expect(ocr.create).not.toHaveBeenCalled();
  });

  it('reserves 2048 output tokens per serial document and never refunds a failed/unknown request', async () => {
    const ocr = ocrBoundary();
    ocr.create.mockRejectedValueOnce(new Error('synthetic failure'));
    const bytes = await image();
    const f = setup([0, 1, 2].map((i) => stored(i, bytes, `scan-${i}.png`, 'image/png')), '', {}, ocr.provider);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(ocr.create).toHaveBeenCalledTimes(2);
    expect(ocr.create.mock.calls.every((call) => call[0].max_output_tokens === 2048)).toBe(true);
    expect(result.sourceCoverage.sources.slice(1)).toMatchObject([{ outcome: 'failed', ocr: { usage: { status: 'unknown' } } }, { outcome: 'included' }, { outcome: 'resource_limit', reason: 'ocr_message_output_limit' }]);
    expect(result.consumedSourceIds).toHaveLength(3);
  });

  it.each(['', '   ', '[unreadable]'])('never labels OCR output %j complete no_text', async (text) => {
    const ocr = ocrBoundary(text);
    const f = setup([stored(0, await image(), 'scan.png', 'image/png')], '', {}, ocr.provider);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result.outcome).not.toBe('no_text');
    expect(result.sourceCoverage.status).toBe('unknown');
  });

  it.each([new ConflictException({ code: 'EMAIL_EXTRACTION_ATTEMPT_LOST' }), new Error('synthetic DB failure')])('does not launder the post-bundle callback failure: %p', async (error) => {
    const ocr = ocrBoundary();
    const f = setup([stored(0, await image(), 'scan.png', 'image/png')], '', {}, ocr.provider);
    await expect(f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor, { beforeDispatch: async () => { throw error; } })).rejects.toBe(error);
    expect(ocr.create).not.toHaveBeenCalled();
  });

  it('native encrypted PDF refusal never starts external OCR and retains consumed byte identity', async () => {
    const ocr = ocrBoundary();
    const bytes = Buffer.from('%PDF-1.7\n/Encrypt 1 0 R\n%%EOF');
    const f = setup([stored(0, bytes, 'encrypted.pdf', 'application/pdf')], '', {}, ocr.provider);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result.sourceCoverage.sources[1]).toMatchObject({ outcome: 'failed', reason: 'PDF_ENCRYPTED' });
    expect(result.consumedSourceIds).toEqual(['attachment:manifest-0']);
    expect(ocr.factory.getClientBundle).not.toHaveBeenCalled();
  });

  it('discards all windows and starts no next source after the OCR ownership callback exhausts preparation', async () => {
    const ocr = ocrBoundary();
    const bytes = await image();
    const f = setup([stored(0, bytes, 'scan.png', 'image/png'), stored(1)], 'BODY-SKU 3', {}, ocr.provider);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const result = await f.service.prepare(snapshot, actor, { beforeDispatch: async () => { now = 180_001; } });
      expect(result).toMatchObject({ outcome: 'incomplete', windows: [], consumedSourceIds: ['attachment:manifest-0'] });
      expect(result.sourceCoverage.sources.every((s) => s.reason === 'preparation_timeout')).toBe(true);
      expect(f.attachments.readVerifiedInboundIntakeSource).toHaveBeenCalledTimes(1);
      expect(ocr.create).not.toHaveBeenCalled();
    } finally { clock.mockRestore(); }
  });

  it('includes exact DOCX native bytes without supplier admission or invented coordinates', async () => {
    const bytes = docx(`<w:p>${run('SKU-')}${run('АБ12 שלום 😀')}</w:p>`);
    const f = setup([stored(0, bytes, 'quote.docx', DOCX_MIME_TYPE)]);
    const supplier = jest.spyOn(f.native, 'validateEvidence');
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result).toMatchObject({ outcome: 'ready', sourceCoverage: { status: 'complete', sources: [
      { outcome: 'empty' }, { outcome: 'included', method: 'inbox-docx-native-v1', version: '1', byteHash: hash(bytes), textHash: hash('SKU-АБ12 שלום 😀\n'), nativeCoverage: 'complete', coverageReasons: [] },
    ] } });
    expect(result.windows[0]!.text).toBe('SKU-АБ12 שלום 😀\n');
    expect(result.windows[0]!.segments.every((s) => !('page' in s) && !('cell' in s))).toBe(true);
    expect(supplier).not.toHaveBeenCalled();
  });

  it.each([
    ['<w:p>'.repeat(65) + '</w:p>'.repeat(65), 'resource_limit', 'DOCX_RESOURCE_LIMIT'],
    ['<w:p><w:r><w:t>broken</w:r></w:p>', 'failed', 'DOCX_INVALID'],
  ])('maps actual bounded DOCX refusal to %s without retaining native text', async (body, outcome, reason) => {
    const f = setup([stored(0, docx(body), 'quote.docx', DOCX_MIME_TYPE)]);
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor);
    expect(result).toMatchObject({ outcome: 'incomplete', windows: [], sourceCoverage: { status: 'partial', sources: [{},
      { outcome, reason, method: 'inbox-docx-native-v1', textHash: null, nativeCharCount: 0, windows: [] },
    ] } });
  });

  it('passes only remaining budget to actual DOCX adapter, discards late text and starts no next source', async () => {
    const bytes = docx(`<w:p>${run('SKU-12')}</w:p>`);
    const f = setup([stored(0, bytes, 'quote.docx', DOCX_MIME_TYPE), stored(1)]);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const real = f.docxAdapter.extractNative.bind(f.docxAdapter);
    const parse = jest.spyOn(f.docxAdapter, 'extractNative').mockImplementation(async (...args) => {
      const result = await real(...args);
      now = 10;
      return result;
    });
    const supplier = jest.spyOn(f.native, 'validateEvidence');
    try {
      const result = await f.service.prepare(snapshot, actor, { remainingBudgetMs: 5 });
      expect(result.windows).toEqual([]);
      expect(result.sourceCoverage.sources.slice(1).map((s) => s.reason)).toEqual(['preparation_timeout', 'preparation_timeout']);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(parse.mock.calls[0]![3]).toMatchObject({ remainingBudgetMs: 5 });
      expect(f.attachments.readVerifiedInboundIntakeSource).toHaveBeenCalledTimes(1);
      expect(supplier).not.toHaveBeenCalled();
    } finally { parse.mockRestore(); clock.mockRestore(); supplier.mockRestore(); }
  });

  it('starts no DOCX read or adapter call for a cancelled source budget', async () => {
    const f = setup([stored(0, docx(''), 'quote.docx', DOCX_MIME_TYPE)]);
    const controller = new AbortController();
    controller.abort();
    const parse = jest.spyOn(f.docxAdapter, 'extractNative');
    const result = await f.service.prepare(await f.service.captureSnapshot('thread', 'message', actor), actor, { signal: controller.signal });
    expect(result).toMatchObject({ outcome: 'incomplete', windows: [] });
    expect(f.attachments.readVerifiedInboundIntakeSource).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
  });

  it('records verified DOCX consumption when read exhausts budget and removes earlier body model windows', async () => {
    const f = setup([stored(0, docx(''), 'quote.docx', DOCX_MIME_TYPE), stored(1)], 'BODY-SKU 3');
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    const controller = new AbortController();
    const read = f.attachments.readVerifiedInboundIntakeSource.getMockImplementation()!;
    f.attachments.readVerifiedInboundIntakeSource.mockImplementation(async (...args: unknown[]) => {
      const result: unknown = await read(...args);
      controller.abort();
      return result;
    });
    const parse = jest.spyOn(f.docxAdapter, 'extractNative');
    const result = await f.service.prepare(snapshot, actor, { signal: controller.signal });
    expect(result).toMatchObject({ outcome: 'incomplete', windows: [], inputCharCount: 0,
      sourceCoverage: { status: 'partial', sources: [
        { outcome: 'resource_limit', reason: 'preparation_timeout', includedCharCount: 0, windows: [] },
        { outcome: 'resource_limit', reason: 'preparation_timeout', method: 'inbox-docx-native-v1', version: '1' },
        { outcome: 'resource_limit', reason: 'preparation_timeout' },
      ] } });
    expect(f.attachments.readVerifiedInboundIntakeSource).toHaveBeenCalledTimes(1);
    expect(parse).not.toHaveBeenCalled();
  });

  it('retains prepared TXT text identity when later DOCX expires budget and removes both model windows', async () => {
    const text = 'TXT-SKU 3';
    const f = setup([stored(0, Buffer.from(text)), stored(1, docx(''), 'quote.docx', DOCX_MIME_TYPE)]);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    const controller = new AbortController();
    const read = f.attachments.readVerifiedInboundIntakeSource.getMockImplementation()!;
    f.attachments.readVerifiedInboundIntakeSource.mockImplementation(async (...args: unknown[]) => {
      const result: unknown = await read(...args);
      if (args[0] === 'attachment-1') controller.abort();
      return result;
    });
    const parse = jest.spyOn(f.docxAdapter, 'extractNative');
    const result = await f.service.prepare(snapshot, actor, { signal: controller.signal });
    expect(result).toMatchObject({ outcome: 'incomplete', windows: [], inputCharCount: 0,
      sourceCoverage: { sources: [{ outcome: 'empty' },
        { outcome: 'resource_limit', reason: 'preparation_timeout', method: 'native_txt', textHash: hash(text), includedCharCount: 0, truncatedCharCount: text.length, windows: [] },
        { outcome: 'resource_limit', method: 'inbox-docx-native-v1', textHash: null },
      ] } });
    expect(f.attachments.readVerifiedInboundIntakeSource).toHaveBeenCalledTimes(2);
    expect(parse).not.toHaveBeenCalled();
  });

  it('derives a stable metadata-only hash including pending manifests and ready state', async () => {
    const manifests = [stored(0), { ...stored(1), status: 'observed' }];
    const f = setup(manifests, 'body');
    const first = await f.service.captureSnapshot('thread', 'message', actor);
    f.message.emailAttachmentDescriptorSealedAt = new Date(0);
    expect(
      (await f.service.captureSnapshot('thread', 'message', actor)).sourceHash,
    ).toBe(first.sourceHash);
    expect(
      f.attachments.readVerifiedInboundIntakeSource,
    ).not.toHaveBeenCalled();
    manifests[1]!.status = 'failed';
    expect(
      (await f.service.captureSnapshot('thread', 'message', actor)).sourceHash,
    ).not.toBe(first.sourceHash);
    expect(f.prisma.salesIntakeMessage.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'message',
          threadId: 'thread',
          direction: 'incoming',
          thread: { tenantId: 'tenant', sourceType: 'email' },
        },
      }),
    );
  });

  it('extracts genuine XLSX attachment-only text with real cells and typed formula provenance', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('הצעה');
    sheet.addRow(['АБВ-12', 3, { formula: '1+2', result: 3 }]);
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    const f = setup([
      stored(
        0,
        bytes,
        'offer.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ]);
    const snapshot = await f.service.captureSnapshot(
      'thread',
      'message',
      actor,
    );
    const result = await f.service.prepare(snapshot, actor);
    expect(result.outcome).toBe('ready');
    expect(result.sourceCoverage.status).toBe('complete');
    expect(result.windows).toHaveLength(1);
    expect(result.windows[0]!.text).toContain('АБВ-12\t3');
    expect(result.windows[0]!.segments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sheet: 'הצעה',
          row: 1,
          cell: 'A1',
          kind: 'literal',
        }),
        expect.objectContaining({
          sheet: 'הצעה',
          row: 1,
          cell: 'C1',
          kind: 'formula',
          valueType: 'number',
        }),
      ]),
    );
    for (const segment of result.windows[0]!.segments.filter(
      (s) => s.cell === 'A1',
    ))
      expect(result.windows[0]!.text.slice(segment.start, segment.end)).toBe(
        'АБВ-12',
      );
    const receipt = f.service.toSnapshotJson(snapshot, result, 1);
    expect(receipt).toMatchObject({
      sourceHash: snapshot.sourceHash,
      generation: 1,
      sourceSchemaVersion: 2,
    });
    expect(JSON.stringify(receipt)).not.toContain('АБВ-12');
    expect(JSON.stringify(receipt)).not.toContain('/secret/storage');
  });

  it.each([
    ['offer.csv', 'text/csv', 'sku,qty\nאבג-12,3'],
    ['offer.txt', 'text/plain', 'АБВ-12 3 штуки'],
  ])(
    'preserves genuine UTF-8 %s bytes and exact text',
    async (name, mime, text) => {
      const f = setup([stored(0, Buffer.from(text), name, mime)]);
      const result = await f.service.prepare(
        await f.service.captureSnapshot('thread', 'message', actor),
        actor,
      );
      expect(result.windows[0]!.text).toBe(text);
      expect(result.sourceCoverage.status).toBe('complete');
    },
  );

  it('represents stored, pending, failed, quarantined and missing sources explicitly', async () => {
    const rows = [
      stored(0),
      { ...stored(1), status: 'observed' },
      { ...stored(2), status: 'failed' },
      { ...stored(3), status: 'quarantined' },
      {
        ...stored(4),
        attachment: null as unknown as FixtureManifest['attachment'],
      },
    ];
    const f = setup(rows, 'SKU-BODY 1');
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.sourceCoverage.status).toBe('partial');
    expect(
      result.sourceCoverage.sources.map((source) => source.outcome),
    ).toEqual([
      'included',
      'included',
      'pending',
      'failed',
      'quarantined',
      'missing',
    ]);
    expect(f.attachments.readVerifiedInboundIntakeSource).toHaveBeenCalledTimes(
      1,
    );
  });

  it('reports missing storage bytes without passing them to the native parser', async () => {
    const f = setup([stored(0)]);
    f.attachments.readVerifiedInboundIntakeSource.mockRejectedValue(
      new ConflictException({ code: 'INTAKE_SOURCE_BINARY_UNREADABLE' }),
    );
    const spy = jest.spyOn(f.native, 'extractNative');
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.sourceCoverage.sources[1]!.outcome).toBe('missing');
    expect(result.outcome).toBe('incomplete');
    expect(spy).not.toHaveBeenCalled();
  });

  it('leaves legacy capture unknown, while a sealed empty set permits no_text', async () => {
    const legacy = setup([], '', {
      emailAttachmentDescriptorSealedAt: null,
      emailAttachmentDescriptorHash: null,
      emailAttachmentDescriptorCount: null,
      emailAttachmentDescriptorStatus: null,
    });
    const result = await legacy.service.prepare(
      await legacy.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.sourceCoverage).toMatchObject({
      status: 'unknown',
      declaredAttachmentCount: null,
      unrepresentedAttachmentCount: null,
    });
    expect(result.outcome).toBe('incomplete');
    const empty = setup([], '   ');
    const complete = await empty.service.prepare(
      await empty.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(complete.sourceCoverage.status).toBe('complete');
    expect(complete.outcome).toBe('no_text');
  });

  it('exposes rejected descriptors without inventing per-file identities', async () => {
    const f = setup([], '', {
      emailAttachmentDescriptorCount: 12,
      emailAttachmentDescriptorStatus: 'rejected',
    });
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.sourceCoverage).toMatchObject({
      status: 'partial',
      declaredAttachmentCount: 12,
      representedAttachmentCount: 0,
      unrepresentedAttachmentCount: 12,
    });
    expect(result.sourceCoverage.sources).toHaveLength(1);
    expect(result.outcome).toBe('incomplete');
  });

  it('keeps valid OCR-needed and unsupported attachments visible when no OCR adapter is installed', async () => {
    const f = setup([
      stored(0, await image(), 'image.png', 'image/png'),
      stored(
        1,
        Buffer.from('fixture'),
        'word.docx',
        'application/octet-stream',
      ),
    ]);
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(
      result.sourceCoverage.sources.slice(1).map((source) => source.outcome),
    ).toEqual(['needs_ocr', 'unsupported']);
    expect(
      f.attachments.readVerifiedInboundIntakeSource,
    ).toHaveBeenCalledTimes(1);
  });

  it('rejects wrong parent provenance and tampered bytes before native parsing', async () => {
    for (const mutate of [
      (value: Record<string, any>) => {
        value.provenance.messageId = 'other-message';
      },
      (value: Record<string, any>) => {
        value.binary.buffer = Buffer.from('tampered');
      },
    ]) {
      const f = setup([stored(0)]);
      const verified =
        await f.attachments.readVerifiedInboundIntakeSource('attachment-0');
      mutate(verified);
      f.attachments.readVerifiedInboundIntakeSource.mockResolvedValue(verified);
      const spy = jest.spyOn(f.native, 'extractNative');
      await expect(
        f.service.prepare(
          await f.service.captureSnapshot('thread', 'message', actor),
          actor,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('enforces mailbox authority and tenant ownership before reading any source', async () => {
    const f = setup([stored(0)]);
    f.access.requireThreadCapability.mockRejectedValue(
      new ForbiddenException(),
    );
    await expect(
      f.service.captureSnapshot('thread', 'message', actor),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.prisma.salesIntakeMessage.findFirst).not.toHaveBeenCalled();
    expect(
      f.attachments.readVerifiedInboundIntakeSource,
    ).not.toHaveBeenCalled();
  });

  it('fairly distributes 12k Unicode code points and retains UTF-16 coordinates', async () => {
    const f = setup(
      [stored(0, Buffer.from('😀'.repeat(20_000)))],
      'א'.repeat(100_001),
    );
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.inputCharCount).toBe(12_000);
    expect(
      result.windows.map((window) => Array.from(window.text).length),
    ).toEqual([6_000, 6_000]);
    expect(result.windows[1]!.end).toBe(12_000);
    expect(result.sourceCoverage.status).toBe('partial');
    expect(result.sourceCoverage.sources[0]!.truncatedCharCount).toBe(94_001);
  });

  it('redistributes unused short-source quota in stable order', async () => {
    const f = setup([stored(0, Buffer.from('B'.repeat(20_000)))], 'A');
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.windows.map((window) => window.text.length)).toEqual([
      1, 11_999,
    ]);
  });

  it('cannot report no_text when usable body text was outside the 100k admission prefix', async () => {
    const f = setup([], ' '.repeat(100_000) + 'SKU-TAIL');
    const result = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(result.outcome).toBe('incomplete');
    expect(result.sourceCoverage.status).toBe('partial');
    expect(result.sourceCoverage.sources[0]!.truncatedCharCount).toBe(8);
    expect(result.windows).toEqual([]);
  });

  it('admits 10 files and exactly 50 MiB declared, but rejects larger packages', async () => {
    const rows = Array.from({ length: 10 }, (_, index) => stored(index));
    rows[0]!.declaredSize = 25 * 1024 * 1024;
    rows[1]!.declaredSize =
      25 * 1024 * 1024 -
      rows.slice(2).reduce((sum, row) => sum + row.declaredSize, 0);
    const f = setup(rows);
    const admitted = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(admitted.sourceCoverage.status).toBe('complete');
    f.message.emailAttachmentDeclaredTotalSize += BigInt(1);
    const refused = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
    );
    expect(
      refused.sourceCoverage.sources
        .slice(1)
        .every((source) => source.outcome === 'resource_limit'),
    ).toBe(true);
    expect(refused.sourceCoverage.status).toBe('partial');
  });

  it('marks remaining sources after deadline and discards a late bounded native result', async () => {
    const f = setup([stored(0), stored(1)]);
    const noBudget = await f.service.prepare(
      await f.service.captureSnapshot('thread', 'message', actor),
      actor,
      { remainingBudgetMs: 0 },
    );
    expect(
      noBudget.sourceCoverage.sources.slice(1).map((source) => source.reason),
    ).toEqual(['preparation_timeout', 'preparation_timeout']);
    expect(
      f.attachments.readVerifiedInboundIntakeSource,
    ).not.toHaveBeenCalled();
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    const real = f.native.extractNative.bind(f.native);
    const spy = jest
      .spyOn(f.native, 'extractNative')
      .mockImplementation(async (...args) => {
        const result = await real(...args);
        now = 10;
        return result;
      });
    try {
      const late = await f.service.prepare(
        await f.service.captureSnapshot('thread', 'message', actor),
        actor,
        { remainingBudgetMs: 5 },
      );
      expect(late.windows).toEqual([]);
      expect(
        late.sourceCoverage.sources.slice(1).map((source) => source.reason),
      ).toEqual(['preparation_timeout', 'preparation_timeout']);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
      spy.mockRestore();
    }
  });
});
