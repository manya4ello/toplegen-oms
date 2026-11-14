import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as docxAdmission from './bounded-docx-admission';
import { DOCX_MIME_TYPE } from './bounded-docx-admission';
import { assertSupplierEvidenceNameAndMime } from './upload-safety';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { RemoteLegacyWordParser } from './legacy-word-worker.client';
import { LegacyWordError, LEGACY_WORD_FAILURE_CODES } from './legacy-word-native';
import {
  validateInboundEmailAttachmentEnvelope,
  validateCleanInboundEmailAttachment,
  validateInboundEmailAttachmentForStorage,
} from './inbound-email-attachment-admission';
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

describe('Inbox-specific attachment admission', () => {
  const supplier = new SupplierDocumentExtractionService();

  it('admits the genuine binary Word envelope in Inbox without widening supplier policy', () => {
    const bytes = readFileSync(join(__dirname, '../../test/fixtures/bug167-upload-compat/legacy.doc'));
    expect(bytes.length).toBe(19456);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('4876e828e62d490fa188c7c4e47013e2e0dfdf02f5903dfd374bc0d2b2049ca1');
    expect(validateInboundEmailAttachmentEnvelope('fresh.doc', 'application/msword', bytes, supplier)).toEqual({
      format: 'doc', detectedMimeType: 'application/msword', byteSize: bytes.length,
      byteHash: '4876e828e62d490fa188c7c4e47013e2e0dfdf02f5903dfd374bc0d2b2049ca1',
    });
    expect(() => supplier.validateEvidenceEnvelope('fresh.doc', 'application/msword', bytes)).toThrow();
  });

  // Parser doubles below exercise the admission boundary, not real conversion.
  function wordBytes() {
    return readFileSync(join(__dirname, '../../test/fixtures/bug167-upload-compat/legacy.doc'));
  }

  it.each(['native text', ''])('requires isolated admission for Word with %s and independently repeats it for storage', async (text) => {
    const bytes = wordBytes();
    const parser = { getText: jest.fn(async () => ({ text, segments: [], coverage: 'unknown' as const })) };
    const envelope = validateInboundEmailAttachmentEnvelope('quote.doc', 'application/msword', bytes, supplier);
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier, parser)).resolves.toBeUndefined();
    await expect(validateInboundEmailAttachmentForStorage('quote.doc', 'application/msword', bytes, parser)).resolves.toBeUndefined();
    expect(parser.getText).toHaveBeenCalledTimes(2);
    expect(parser.getText.mock.calls.map(([buffer]) => buffer)).toEqual([bytes, bytes]);
  });

  it.each([
    ['MIME', 'quote.doc', 'application/octet-stream', wordBytes()],
    ['MIME parameters', 'quote.doc', 'application/msword; charset=utf-8', wordBytes()],
    ['extension', 'quote.txt', 'application/msword', wordBytes()],
    ['magic', 'quote.doc', 'application/msword', Buffer.from('not CFB')],
    ['renamed ZIP', 'quote.doc', 'application/msword', docx('')],
    ['empty', 'quote.doc', 'application/msword', Buffer.alloc(0)],
    ['size', 'quote.doc', 'application/msword', Buffer.alloc(25 * 1024 * 1024 + 1)],
  ])('refuses Word %s before converter work', async (_label, fileName, mimeType, bytes) => {
    const parser = { getText: jest.fn() };
    expect(() => validateInboundEmailAttachmentEnvelope(fileName, mimeType, bytes, supplier)).toThrow();
    await expect(validateInboundEmailAttachmentForStorage(fileName, mimeType, bytes, parser)).rejects.toThrow();
    expect(parser.getText).not.toHaveBeenCalled();
  });

  it.each(LEGACY_WORD_FAILURE_CODES)('retains finite isolated Word refusal %s in both admission paths', async (code) => {
    const bytes = wordBytes();
    const parser = { getText: jest.fn(async () => { throw new LegacyWordError(code); }) };
    const envelope = validateInboundEmailAttachmentEnvelope('quote.doc', 'application/msword', bytes, supplier);
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier, parser)).rejects.toMatchObject({ response: { code } });
    await expect(validateInboundEmailAttachmentForStorage('quote.doc', 'application/msword', bytes, parser)).rejects.toMatchObject({ response: { code } });
  });

  it('fails closed for absent or unconfigured Word worker', async () => {
    const bytes = wordBytes();
    const envelope = validateInboundEmailAttachmentEnvelope('quote.doc', 'application/msword', bytes, supplier);
    for (const parser of [undefined, new RemoteLegacyWordParser({})]) {
      await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier, parser)).rejects.toMatchObject({ response: { code: 'WORD_SANDBOX_UNAVAILABLE' } });
      await expect(validateInboundEmailAttachmentForStorage('quote.doc', 'application/msword', bytes, parser)).rejects.toMatchObject({ response: { code: 'WORD_SANDBOX_UNAVAILABLE' } });
    }
  });

  it('rejects Word byte mutation before converter work', async () => {
    const bytes = wordBytes();
    const envelope = validateInboundEmailAttachmentEnvelope('quote.doc', 'application/msword', bytes, supplier);
    const parser = { getText: jest.fn() };
    bytes[bytes.length - 1] ^= 1;
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier, parser)).rejects.toMatchObject({ response: { code: 'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION' } });
    expect(parser.getText).not.toHaveBeenCalled();
  });

  it.each(['capture', 'storage'] as const)('rejects Word mutation across awaited %s converter verdict', async (kind) => {
    const bytes = wordBytes();
    const envelope = validateInboundEmailAttachmentEnvelope('quote.doc', 'application/msword', bytes, supplier);
    let release!: () => void;
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const parser = { getText: jest.fn(async () => { started(); await pending; return { text: '', segments: [], coverage: 'unknown' as const }; }) };
    const result = kind === 'capture'
      ? validateCleanInboundEmailAttachment(envelope, bytes, supplier, parser)
      : validateInboundEmailAttachmentForStorage('quote.doc', 'application/msword', bytes, parser);
    const refused = expect(result).rejects.toMatchObject({ response: { code: 'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION' } });
    await running;
    bytes[bytes.length - 1] ^= 1;
    release();
    await refused;
  });

  it('admits genuine DOCX independently in capture and storage, bound to exact bytes', async () => {
    const bytes = docx('<w:p><w:r><w:t>АБ12 שלום 😀</w:t></w:r></w:p>');
    const envelope = validateInboundEmailAttachmentEnvelope('quote.docx', DOCX_MIME_TYPE, bytes, supplier);
    expect(envelope).toEqual({ format: 'docx', detectedMimeType: DOCX_MIME_TYPE, byteSize: bytes.length, byteHash: createHash('sha256').update(bytes).digest('hex') });
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier)).resolves.toBeUndefined();
    await expect(validateInboundEmailAttachmentForStorage('quote.docx', DOCX_MIME_TYPE, bytes)).resolves.toBeUndefined();
    expect(() => supplier.validateEvidenceEnvelope('quote.docx', DOCX_MIME_TYPE, bytes)).toThrow();
  });

  it.each([
    ['quote.pdf', 'application/pdf'],
    ['quote.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['quote.csv', 'text/csv'], ['quote.txt', 'text/plain'],
    ['quote.png', 'image/png'], ['quote.jpg', 'image/jpeg'],
    ['quote.jpeg', 'image/jpeg'], ['quote.webp', 'image/webp'],
  ])('retains the original supplier storage policy for %s', async (fileName, mimeType) => {
    expect(() => assertSupplierEvidenceNameAndMime({ originalname: fileName, mimetype: mimeType })).not.toThrow();
    await expect(validateInboundEmailAttachmentForStorage(fileName, mimeType, Buffer.from('existing storage policy'))).resolves.toBeUndefined();
  });

  it.each([['quote.txt', 'text/plain'], ['quote.csv', 'text/csv']])('delegates real existing capture admission for %s', async (fileName, mimeType) => {
    const bytes = Buffer.from('SKU,quantity\nАБ12,3');
    const envelope = validateInboundEmailAttachmentEnvelope(fileName, mimeType, bytes, supplier);
    expect(envelope).toEqual(supplier.validateEvidenceEnvelope(fileName, mimeType, bytes));
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier)).resolves.toBeUndefined();
  });

  it.each([
    ['quote.doc', DOCX_MIME_TYPE, docx('')],
    ['quote.docx', 'application/octet-stream', docx('')],
    ['quote.docx', `${DOCX_MIME_TYPE}; charset=utf-8`, docx('')],
    ['quote.docx', DOCX_MIME_TYPE, Buffer.from('not ZIP')],
    ['quote.docx', DOCX_MIME_TYPE, Buffer.from('d0cf11e0a1b11ae1', 'hex')],
  ])('refuses incompatible DOCX envelope %s / %s', async (fileName, mimeType, bytes) => {
    expect(() => validateInboundEmailAttachmentEnvelope(fileName, mimeType, bytes, supplier)).toThrow();
    await expect(validateInboundEmailAttachmentForStorage(fileName, mimeType, bytes)).rejects.toThrow();
  });

  it.each([
    ['DTD', docx('<!DOCTYPE x [<!ENTITY y "bad">]><w:p/>'), 'DOCX_INVALID'],
    ['depth', docx('<w:p>'.repeat(65) + '</w:p>'.repeat(65)), 'DOCX_RESOURCE_LIMIT'],
    ['truncation', docx('').subarray(0, 80), 'DOCX_INVALID'],
  ])('rejects hostile DOCX %s in both deep admission paths', async (_label, bytes, code) => {
    const envelope = validateInboundEmailAttachmentEnvelope('quote.docx', DOCX_MIME_TYPE, bytes, supplier);
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier)).rejects.toMatchObject({ response: { code } });
    await expect(validateInboundEmailAttachmentForStorage('quote.docx', DOCX_MIME_TYPE, bytes)).rejects.toMatchObject({ response: { code } });
  });

  it('rejects scanner-side byte drift before deep admission', async () => {
    const bytes = docx('');
    const envelope = validateInboundEmailAttachmentEnvelope('quote.docx', DOCX_MIME_TYPE, bytes, supplier);
    bytes[bytes.length - 1] ^= 1;
    await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier)).rejects.toMatchObject({ response: { code: 'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION' } });
  });

  it('rejects byte drift after the real asynchronous structural verdict', async () => {
    const bytes = docx('');
    const envelope = validateInboundEmailAttachmentEnvelope('quote.docx', DOCX_MIME_TYPE, bytes, supplier);
    const actualAdmission = docxAdmission.admitBoundedDocx;
    const race = jest.spyOn(docxAdmission, 'admitBoundedDocx').mockImplementation(async (buffer, options) => {
      const admitted = await actualAdmission(buffer, options);
      buffer[buffer.length - 1] ^= 1;
      return admitted;
    });
    try {
      await expect(validateCleanInboundEmailAttachment(envelope, bytes, supplier)).rejects.toMatchObject({ response: { code: 'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION' } });
    } finally {
      race.mockRestore();
    }
  });
});
