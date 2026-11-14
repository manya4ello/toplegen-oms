import { InboxDocxSourceService } from './inbox-docx-source.service';
import { InboxOcrProvider } from './inbox-ocr.provider';
import { extractRegexEvidence } from './regex-extractor';
import sharp from 'sharp';
import { DOCX_MIME_TYPE } from '../../common/bounded-docx-admission';
import { resolveExtractionEvidence, ExtractionProviderResponseError, parseExtractionRequest } from './inbox-extraction-evidence';
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { createHash } from 'node:crypto';
import { InboxExtractionSourceService } from './inbox-extraction-source.service';
import type { PreparedInboxSources } from './inbox-extraction-source.service';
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
  const native = new SupplierDocumentExtractionService();
  const access = {
    requireThreadCapability: jest.fn().mockResolvedValue(undefined),
  };
  const service = new InboxExtractionSourceService(
    prisma as unknown as PrismaService,
    attachments as unknown as AttachmentsService,
    native,
    access as unknown as EmailConnectorAccessService,
    new InboxDocxSourceService(),
    ocr,
  );
  return { service, prisma, attachments, native, access, message };
}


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


async function prepareDocx(body: string, emailBody = '') {
  const f = setup([stored(0, docx(body), 'quote.docx', DOCX_MIME_TYPE)], emailBody);
  const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
  const prepared = await f.service.prepare(snapshot, actor);
  return { ...f, snapshot, prepared };
}
const sku = 'SKU-АБ12 שלום 😀';
const table = `<w:p>${run('SKU-')}${run('АБ12 שלום 😀')}</w:p><w:tbl><w:tr><w:tc><w:p>${run('12')}</w:p></w:tc><w:tc><w:p>${run('34.50')}</w:p></w:tc></w:tr></w:tbl>`;
function evidence(prepared: Awaited<ReturnType<typeof prepareDocx>>['prepared'], overrides: Record<string, unknown> = {}, claim: Record<string, unknown> = {}) {
  const window = prepared.windows.find((w) => w.sourceId.startsWith('attachment:'))!;
  return JSON.stringify({ items: [{ rawText: sku, sku, quantity: 12, unitPrice: 34.5, ...overrides, evidence: { sourceId: window.sourceId, windowId: window.windowId, quote: window.text, occurrence: 0, ...claim } }] });
}

describe('DOCX source preparation and actual exact evidence resolver', () => {
  it('integrates verified package bytes, native split runs and adjacent numeric cells with null absent facts', async () => {
    const f = await prepareDocx(table);
    expect(f.prepared).toMatchObject({ outcome: 'ready', sourceSchemaVersion: 2, sourceCoverage: { status: 'complete', sources: [{ outcome: 'empty' }, { outcome: 'included', method: 'inbox-docx-native-v1', version: '1', nativeCoverage: 'complete', coverageReasons: [] }] } });
    const window = f.prepared.windows[0]!;
    expect(window.text).toBe(sku + '\n12\n\n34.50\n\n\n');
    expect(window.segments.filter((s) => s.kind === 'literal').map((s) => window.text.slice(s.start, s.end))).toEqual(['SKU-АБ12 שלום 😀', '12', '34.50']);
    const [item] = resolveExtractionEvidence(evidence(f.prepared), f.prepared);
    expect(item).toMatchObject({ sku, quantity: 12, unitPrice: 34.5, unit: null, currencyCode: null, sourceEvidenceJson: { start: 0, end: window.text.length, quote: window.text } });
    expect((item!.sourceEvidenceJson.segments as unknown as Array<Record<string, unknown>>).every((s) => s.kind === 'literal' && !('page' in s) && !('sheet' in s) && !('cell' in s))).toBe(true);
    expect(f.prepared.sourceCoverage.sources[1]!.textHash).toBe(hash(window.text));
    const receipt = JSON.stringify(f.service.toSnapshotJson(f.snapshot, f.prepared, 1));
    expect(receipt).toContain('email-native-v5-ocr-word-evidence-v1');
    expect(receipt).not.toContain(sku);
    expect(receipt).not.toContain('/secret/storage');
    expect(receipt).not.toContain('buffer');
  });
  it.each([
    [{ quantity: 1234.5 }, {}],
    [{ unit: 'PCS' }, {}],
    [{ currencyCode: 'ILS' }, {}],
    [{}, { quote: 'invented quote' }],
    [{}, { sourceId: 'attachment:foreign' }],
    [{}, { windowId: 'invented-window' }],
    [{}, { page: 1 }],
    [{}, { cell: 'A1' }],
    [{ rawText: '\n', sku: null, quantity: null, unitPrice: null }, { quote: '\n' }],
  ])('rejects invented, scaffold-only or foreign evidence %j %j from actual DOCX windows', async (item, claim) => {
    const { prepared } = await prepareDocx(table);
    expect(() => resolveExtractionEvidence(evidence(prepared, item, claim), prepared)).toThrow(ExtractionProviderResponseError);
  });
  it('fairly allocates actual DOCX and body Unicode windows without inventing coordinates', async () => {
    const f = await prepareDocx(`<w:p>${run('😀'.repeat(15_000))}</w:p>`, 'א'.repeat(15_000));
    expect(f.prepared.inputCharCount).toBe(12_000);
    expect(f.prepared.windows.map((w) => Array.from(w.text).length)).toEqual([6_000, 6_000]);
    expect(f.prepared.windows[1]!.end).toBe(12_000);
    expect(f.prepared.sourceCoverage.status).toBe('partial');
    expect(f.prepared.sourceCoverage.sources[1]).toMatchObject({ nativeCoverage: 'complete', includedCharCount: 6_000, truncatedCharCount: 9_001 });
  });
  it.each([
    ['', 'complete', 'no_text'],
    ['<w:p><w:r><w:drawing/></w:r></w:p>', 'partial', 'incomplete'],
    [`<w:p><w:del>${run('DELETED')}</w:del></w:p>`, 'partial', 'incomplete'],
    [`<w:p><w:fldSimple w:instr="DATE">${run('CACHED')}</w:fldSimple></w:p>`, 'partial', 'incomplete'],
    ['<w:p><w:r><w:rPr><w:unknownProperty/></w:rPr></w:r></w:p>', 'unknown', 'incomplete'],
  ])('folds empty %s DOCX coverage into honest %s aggregate instead of false no_text', async (body, coverage, outcome) => {
    const { prepared } = await prepareDocx(body);
    expect(prepared.outcome).toBe(outcome);
    expect(prepared.windows).toEqual([]);
    expect(prepared.sourceCoverage.status).toBe(coverage);
    expect(prepared.sourceCoverage.sources[1]).toMatchObject({ outcome: 'empty', nativeCoverage: coverage });
  });
  it.each([
    [`<w:p>${run('VISIBLE')}<w:del>${run('DELETED')}</w:del></w:p>`, 'partial'],
    [`<w:p>${run('VISIBLE')}<w:r><w:rPr><w:unknownProperty/></w:rPr></w:r></w:p>`, 'unknown'],
  ])('retains incomplete native coverage even with included DOCX text: %s', async (body, coverage) => {
    const { prepared } = await prepareDocx(body);
    expect(prepared.outcome).toBe('ready');
    expect(prepared.sourceCoverage.status).toBe(coverage);
    expect(prepared.sourceCoverage.sources[1]).toMatchObject({ outcome: 'included', nativeCoverage: coverage });
    expect(prepared.windows[0]!.text).toBe('VISIBLE\n');
  });
});

describe('explicit rerank extraction request', () => {
  it.each([undefined, {}, { rerank: false }, { rerank: true }])('keeps ordinary request %j distinct from refresh assertions', (body) => {
    const parsed = parseExtractionRequest(body);
    expect(parsed && 'mode' in parsed).toBeFalsy();
  });
  it.each([true, false])('preserves generation/hash with refresh rerank=%s', (rerank) => {
    const input = { mode: 'refresh_sources', expectedGeneration: 3, expectedSourceHash: 'a'.repeat(64), rerank };
    expect(parseExtractionRequest(input)).toEqual(input);
  });
  it.each([{ rerank: true, expectedGeneration: 3 }, { rerank: true, surprise: 1 }, { rerank: true, mode: 'refresh_sources' }, { rerank: 'false' }])('rejects incomplete/unknown request %j', (body) => {
    expect(() => parseExtractionRequest(body)).toThrow();
  });
});

describe('legacy Word entire-quote evidence', () => {
  it.each(['[pic]', '[?]', '[ii]', '[]', '\n', '\t'])(
    'rejects a quote touching or crossing scaffold %j even with individually literal facts',
    (marker) => {
      const text = `АБ-12${marker}שלום`;
      const segments = [
        { start: 0, end: 5, kind: 'literal' as const },
        { start: 5, end: 5 + marker.length, kind: 'scaffold' as const },
        { start: 5 + marker.length, end: text.length, kind: 'literal' as const },
      ];
      const prepared: PreparedInboxSources = {
        sourceHash: 'a'.repeat(64), sourceSchemaVersion: 2,
        inputCharCount: text.length, inputTruncated: false, outcome: 'ready',
        windows: [{ sourceId: 'attachment:word', windowId: 'word:w0', text, start: 0, end: text.length, segments }],
        sourceCoverage: { status: 'unknown', declaredAttachmentCount: 1, representedAttachmentCount: 1, unrepresentedAttachmentCount: 0,
          sources: [{ sourceId: 'attachment:word', kind: 'attachment', fileName: 'quote.doc', outcome: 'included', method: 'inbox-legacy-word-native-v1', version: '1', byteHash: 'b'.repeat(64), textHash: hash(text), nativeCharCount: text.length, includedCharCount: text.length, truncatedCharCount: 0, nativeCoverage: 'unknown', windows: [] }] },
      };
      const input = (quote: string) => JSON.stringify({ items: [{ rawText: 'АБ-12', sku: 'АБ-12', evidence: { sourceId: 'attachment:word', windowId: 'word:w0', quote, occurrence: 0 } }] });
      expect(resolveExtractionEvidence(input('АБ-12'), prepared)[0]).toMatchObject({ sku: 'АБ-12', quantity: null, currencyCode: null });
      for (const quote of [text, text.slice(0, 6)])
        expect(() => resolveExtractionEvidence(input(quote), prepared)).toThrow(ExtractionProviderResponseError);
      prepared.windows[0]!.segments = [{ start: 0, end: text.length, kind: 'literal' }, segments[1]!];
      expect(() => resolveExtractionEvidence(input(text), prepared)).toThrow(ExtractionProviderResponseError);
      prepared.windows[0]!.segments = [];
      expect(() => resolveExtractionEvidence(input('АБ-12'), prepared)).toThrow(ExtractionProviderResponseError);
    },
  );
});

describe('OCR source preparation and exact transcription evidence', () => {
  it('regex uses only actual prepared body/native/OCR windows with literal UTF16 evidence and unknown OCR coverage', async () => {
    const text = '🙂 שלום\nSKU: Ab-12';
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const provider = new InboxOcrProvider({ getClientBundle: async () => ({ config: { providerCode: 'synthetic', model: 'synthetic' }, client: { responses: { create: async () => ({ id: 'synthetic', status: 'completed', output_text: text }) } } }) } as never);
    const f = setup([stored(0, Buffer.from('MPN: Nat-9'), 'offer.txt'), stored(1, bytes, 'scan.png', 'image/png')], 'SKU: Body-1', {}, provider);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    const prepared = await f.service.prepare(snapshot, actor);
    const { items } = extractRegexEvidence(prepared, () => false);
    expect(items.map((i) => [i.sku, i.mpn])).toEqual([['Body-1', null], [null, 'Nat-9'], ['Ab-12', null]]);
    expect(items[2]).toMatchObject({ quantity: null, unitPrice: null, currencyCode: null, sourceEvidenceJson: { sourceId: 'attachment:manifest-1', quote: 'SKU: Ab-12', start: text.indexOf('SKU'), end: text.length, segments: [{ kind: 'literal', start: text.indexOf('SKU'), end: text.length }] } });
    expect(prepared.sourceCoverage.status).toBe('unknown');
    expect(prepared.sourceCoverage.sources[2]).toMatchObject({ basis: 'ocr_transcription', visualCoverage: 'unknown', nativeCharCount: Array.from(text).length });
    expect(f.attachments.readVerifiedInboundIntakeSource).toHaveBeenCalledTimes(2);
  });
  it('keeps Unicode offsets literal, unknown coordinates and absent commercial facts null through the actual resolver', async () => {
    const text = '😀 SKU: АБ-12 שלום\nQuantity: [unreadable]';
    const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const provider = new InboxOcrProvider({ getClientBundle: async () => ({ config: { providerCode: 'synthetic', model: 'synthetic' }, client: { responses: { create: async () => ({ id: 'synthetic', status: 'completed', output_text: text }) } } }) } as never);
    const f = setup([stored(0, bytes, 'scan.png', 'image/png')], '', {}, provider);
    const snapshot = await f.service.captureSnapshot('thread', 'message', actor);
    const prepared = await f.service.prepare(snapshot, actor);
    const window = prepared.windows[0]!;
    const quote = 'АБ-12 שלום';
    const input = (claim = {}, fact = {}) => JSON.stringify({ items: [{ rawText: quote, sku: 'АБ-12', ...fact, evidence: { sourceId: window.sourceId, windowId: window.windowId, quote, occurrence: 0, ...claim } }] });
    const [item] = resolveExtractionEvidence(input(), prepared);
    expect(item).toMatchObject({ sku: 'АБ-12', quantity: null, unit: null, unitPrice: null, currencyCode: null,
      sourceEvidenceJson: { quote, start: text.indexOf(quote), end: text.indexOf(quote) + quote.length,
        segments: [{ start: text.indexOf(quote), end: text.indexOf(quote) + quote.length, kind: 'literal' }] } });
    expect(prepared.sourceCoverage).toMatchObject({ status: 'unknown', sources: [{}, { basis: 'ocr_transcription', textHash: hash(text) }] });
    for (const claim of [{ page: 1 }, { cell: 'A1' }, { sourceId: 'foreign' }, { quote: 'invented' }])
      expect(() => resolveExtractionEvidence(input(claim), prepared)).toThrow(ExtractionProviderResponseError);
    expect(() => resolveExtractionEvidence(input({}, { quantity: 99 }), prepared)).toThrow(ExtractionProviderResponseError);
    expect(JSON.stringify(f.service.toSnapshotJson(snapshot, prepared, 1))).not.toContain(text);
  });
});
