import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import { LegacyWordError, LEGACY_WORD_FAILURE_CODES } from '../common/legacy-word-native';
import { Prisma, type SalesIntakeEmailAttachment } from '@prisma/client';
import { InboxEmailAttachmentService } from './inbox-email-attachment.service';
import { DOCX_MIME_TYPE } from '../common/bounded-docx-admission';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import type { IncomingEmailAttachmentEnvelope } from '../email/email.types';
import type {
  StoreInboundEmailAttachmentInput,
  StoredInboundEmailAttachment,
} from '../attachments/inbound-email-attachment-storage.service';
import {
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
} from '../procurement/supplier-response-evidence.types';

const tenantId = '10000000-0000-0000-0000-000000000001';
const threadId = '20000000-0000-0000-0000-000000000002';
const messageId = '30000000-0000-0000-0000-000000000003';

interface MessageState {
  id: string;
  emailAttachmentDescriptorHash: string | null;
  emailAttachmentDescriptorCount: number | null;
  emailAttachmentDeclaredTotalSize: bigint | null;
  emailAttachmentDescriptorStatus: string | null;
  emailAttachmentFailureCode: string | null;
  emailAttachmentFailureDetail: string | null;
}

interface ManifestWhere {
  id: string;
  status?: string;
  processingLeaseToken?: string | null;
  OR?: readonly unknown[];
}

type ManifestMutation = Partial<
  Pick<
    SalesIntakeEmailAttachment,
    | 'status'
    | 'attachmentId'
    | 'actualSize'
    | 'contentHash'
    | 'failureCode'
    | 'failureDetail'
    | 'processingLeaseToken'
    | 'processingLeaseUntil'
  >
>;

function envelope(ordinal: number, declaredSize = 6) {
  return {
    providerAttachmentId: `provider-att-${ordinal}`,
    providerPartPath: `gmail-part:${ordinal}`,
    ordinal,
    fileName: `quote-${ordinal}.txt`,
    mimeType: 'text/plain',
    contentId: null,
    disposition: 'attachment',
    declaredSize,
  } as const;
}

function harness(
  options: {
    failOrdinal?: number;
    loseFailureLease?: boolean;
    signatureInvalid?: boolean;
    contentInvalid?: boolean;
    malwareStatus?: 'clean' | 'infected' | 'unavailable';
    realAdmission?: boolean;
    onScan?: (bytes: Buffer) => void;
    wordParser?: Pick<RemoteLegacyWordParser, 'getText'>;
  } = {},
) {
  const securityEvents: string[] = [];
  const rows: SalesIntakeEmailAttachment[] = [];
  const message: MessageState = {
    id: messageId,
    emailAttachmentDescriptorHash: null as string | null,
    emailAttachmentDescriptorCount: null as number | null,
    emailAttachmentDeclaredTotalSize: null as bigint | null,
    emailAttachmentDescriptorStatus: null,
    emailAttachmentFailureCode: null,
    emailAttachmentFailureDetail: null,
  };
  const manifest = {
    createMany: jest.fn(
      ({
        data,
      }: {
        data: Prisma.SalesIntakeEmailAttachmentCreateManyInput[];
      }): Promise<{ count: number }> => {
        for (const item of data) {
          rows.push({
            id: item.id ?? `manifest-${rows.length}`,
            tenantId: item.tenantId,
            threadId: item.threadId,
            messageId: item.messageId,
            provider: item.provider,
            connectorId: item.connectorId,
            providerMessageId: item.providerMessageId,
            rfcMessageId: item.rfcMessageId ?? null,
            providerAttachmentId: item.providerAttachmentId ?? null,
            providerPartPath: item.providerPartPath,
            ordinal: item.ordinal,
            fileName: item.fileName,
            mimeType: item.mimeType,
            contentId: item.contentId ?? null,
            disposition: item.disposition ?? null,
            declaredSize: item.declaredSize,
            attachmentId: null,
            actualSize: null,
            contentHash: null,
            failureCode: null,
            failureDetail: null,
            processingLeaseToken: null,
            processingLeaseUntil: null,
            status: item.status ?? 'observed',
            createdAt: item.createdAt ?? new Date(),
            updatedAt: item.updatedAt ?? new Date(),
          });
        }
        return Promise.resolve({ count: data.length });
      },
    ),
    findMany: jest.fn(() =>
      Promise.resolve([...rows].sort((a, b) => a.ordinal - b.ordinal)),
    ),
    findUnique: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(rows.find((row) => row.id === where.id) ?? null),
    ),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: ManifestWhere;
        data: ManifestMutation;
      }): Promise<{ count: number }> => {
        const row = rows.find(
          (candidate) =>
            candidate.id === where.id &&
            (!where.status || candidate.status === where.status) &&
            (!where.processingLeaseToken ||
              candidate.processingLeaseToken === where.processingLeaseToken),
        );
        if (!row) return Promise.resolve({ count: 0 });
        if (
          where.OR &&
          row.processingLeaseToken &&
          row.processingLeaseUntil > new Date()
        ) {
          return Promise.resolve({ count: 0 });
        }
        Object.assign(row, data, { updatedAt: new Date() });
        return Promise.resolve({ count: 1 });
      },
    ),
  };
  const transaction = jest.fn(
    (operation: (tx: unknown) => unknown): Promise<unknown> =>
      Promise.resolve(operation(prisma)),
  );
  const prisma = {
    salesIntakeMessage: {
      update: jest.fn(
        ({
          data,
        }: {
          data: Partial<Omit<MessageState, 'id'>>;
        }): Promise<MessageState> => {
          Object.assign(message, data);
          return Promise.resolve(message);
        },
      ),
    },
    salesIntakeEmailAttachment: manifest,
    $queryRaw: jest.fn((sql: Prisma.Sql): Promise<unknown[]> => {
      const text = sql.strings.join('');
      if (text.includes('sales_intake_threads'))
        return Promise.resolve([{ id: threadId }]);
      if (text.includes('sales_intake_messages'))
        return Promise.resolve([message]);
      return Promise.resolve([]);
    }),
    $transaction: transaction,
    $executeRaw: jest.fn((sql: Prisma.Sql): Promise<number> => {
      const values = sql.values;
      const row = rows.find((candidate) => candidate.id === values[0]);
      if (
        !row || row.status !== 'observed' || row.processingLeaseToken !== values[2] ||
        !row.processingLeaseUntil || row.processingLeaseUntil <= new Date()
      ) return Promise.resolve(0);
      if (sql.strings.join('').includes('SET "status"')) {
        row.status = values[3] as string;
        row.failureCode = values[4] as string;
        row.failureDetail = values[5] as string;
        row.actualSize = (values[6] as number | null) ?? row.actualSize;
        row.contentHash = (values[7] as string | null) ?? row.contentHash;
      } else {
        row.failureCode = values[3] as string;
        row.failureDetail = values[4] as string;
      }
      row.processingLeaseToken = null;
      row.processingLeaseUntil = null;
      return Promise.resolve(1);
    }),
  };
  const storage = {
    storeAndFinalize: jest.fn(
      (
        input: StoreInboundEmailAttachmentInput,
      ): Promise<StoredInboundEmailAttachment> => {
        securityEvents.push('store');
        const row = rows.find(
          (candidate) => candidate.id === input.manifestId,
        )!;
        if (row.processingLeaseToken !== input.manifestLeaseToken || !row.processingLeaseUntil || row.processingLeaseUntil <= new Date()) {
          return Promise.reject(new ConflictException({ code: 'EMAIL_ATTACHMENT_LEASE_LOST' }));
        }
        if (row.ordinal === options.failOrdinal) {
          if (options.loseFailureLease) {
            row.processingLeaseToken = '80000000-0000-0000-0000-000000000008';
            row.processingLeaseUntil = new Date(Date.now() + 60_000);
          }
          return Promise.reject(new Error('disk unavailable'));
        }
        row.status = 'stored';
        row.attachmentId = `attachment-${row.ordinal}`;
        row.actualSize = input.buffer.length;
        row.contentHash = createHash('sha256')
          .update(input.buffer)
          .digest('hex');
        row.processingLeaseToken = null;
        row.processingLeaseUntil = null;
        return Promise.resolve({
          attachmentId: row.attachmentId,
          fileSize: row.actualSize,
          contentHash: row.contentHash,
          replayed: false,
        });
      },
    ),
  };
  const mockedDocumentExtraction = {
    validateEvidenceEnvelope: jest.fn(() => {
      securityEvents.push('signature');
      if (options.signatureInvalid) {
        throw new BadRequestException({
          code: 'CONTENT_TYPE_MISMATCH',
          message: 'Attachment signature does not match its declared type',
        });
      }
      return {
        format: 'txt',
        detectedMimeType: 'text/plain',
        byteSize: 6,
        byteHash: 'hash',
      };
    }),
    validateCleanEvidence: jest.fn(() => {
      securityEvents.push('content');
      if (options.contentInvalid) {
        throw new BadRequestException({
          code: 'TEXT_INVALID_UTF8',
          message: 'Attachment content is invalid',
        });
      }
      return Promise.resolve({ securityStatus: 'structurally_validated' });
    }),
  };
  const documentExtraction = options.realAdmission
    ? new SupplierDocumentExtractionService()
    : mockedDocumentExtraction;
  const malwareScanner = {
    scan: jest.fn((bytes: Buffer) => {
      securityEvents.push('malware');
      options.onScan?.(bytes);
      if (options.malwareStatus === 'infected') {
        return Promise.resolve({
          status: 'infected',
          scanner: 'clamav',
          scannerVersion: 'ClamAV test',
          threat: 'Eicar-Signature',
        });
      }
      if (options.malwareStatus === 'unavailable') {
        return Promise.resolve({
          status: 'unavailable',
          scanner: 'clamav',
          failureCode: 'MALWARE_SCANNER_UNAVAILABLE',
          failureDetail: 'scanner offline',
          retryable: true,
        });
      }
      return Promise.resolve({
        status: 'clean',
        scanner: 'clamav',
        scannerVersion: 'ClamAV test',
      });
    }),
  };
  const service = new InboxEmailAttachmentService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
    storage as never,
    documentExtraction as never,
    malwareScanner as never,
    options.wordParser as never,
  );
  return {
    service,
    rows,
    storage,
    documentExtraction,
    malwareScanner,
    securityEvents,
  };
}

function input(attachments: readonly IncomingEmailAttachmentEnvelope[] = [envelope(0), envelope(1)]) {
  return {
    threadId,
    messageId,
    provider: 'gmail' as const,
    connectorId: 'connector-1',
    providerMessageId: 'gmail-message-1',
    rfcMessageId: '<message@example.test>',
    ownerUserId: 'mail-owner-1',
    attachments,
    loadAttachment: jest.fn((descriptor: { ordinal: number }) =>
      Promise.resolve({
        encoding: 'buffer' as const,
        data: Buffer.from(`file-${descriptor.ordinal}`),
      }),
    ),
  };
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
describe('InboxEmailAttachmentService', () => {
  function wordRequest() {
    const bytes = readFileSync(join(__dirname, '../../test/fixtures/bug167-upload-compat/legacy.doc'));
    return {
      ...input([{ ...envelope(0, bytes.length), fileName: 'quote.doc', mimeType: 'application/msword' }]),
      loadAttachment: jest.fn(async () => ({ encoding: 'buffer' as const, data: bytes })),
    };
  }

  // Converter doubles establish capture wiring; actual worker proof is separate.
  it.each(['native text', ''])('stores genuine Word bytes with %s after scan and isolated-client verdict', async (text) => {
    const request = wordRequest();
    const original = Buffer.from((await request.loadAttachment()).data);
    request.loadAttachment.mockClear();
    const parser = { getText: jest.fn(async (_bytes: Buffer) => ({ text, segments: [], coverage: 'unknown' as const })) };
    const h = harness({ realAdmission: true, wordParser: parser });
    expect(await h.service.ingest(request)).toEqual({ stored: 1, failed: 0, replayed: 0, pending: 0 });
    expect(h.rows[0]).toMatchObject({ status: 'stored', actualSize: original.length, contentHash: createHash('sha256').update(original).digest('hex') });
    expect(h.storage.storeAndFinalize.mock.calls[0]![0].buffer).toEqual(original);
    expect(h.malwareScanner.scan.mock.invocationCallOrder[0]).toBeLessThan(parser.getText.mock.invocationCallOrder[0]!);
    expect(await h.service.ingest(request)).toEqual({ stored: 1, failed: 0, replayed: 1, pending: 0 });
    expect(request.loadAttachment).toHaveBeenCalledTimes(1);
    expect(parser.getText).toHaveBeenCalledTimes(1);
  });

  it.each(['infected', 'unavailable'] as const)('starts zero Word converter work when scanner is %s', async (malwareStatus) => {
    const parser = { getText: jest.fn() };
    const h = harness({ realAdmission: true, malwareStatus, wordParser: parser });
    expect(await h.service.ingest(wordRequest())).toMatchObject({ stored: 0, ...(malwareStatus === 'infected' ? { failed: 1 } : { pending: 1 }) });
    expect(parser.getText).not.toHaveBeenCalled();
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it.each(LEGACY_WORD_FAILURE_CODES)('quarantines finite Word client refusal %s without storage', async (code) => {
    const h = harness({ realAdmission: true, wordParser: { getText: jest.fn(async () => { throw new LegacyWordError(code); }) } });
    expect(await h.service.ingest(wordRequest())).toEqual({ stored: 0, failed: 1, replayed: 0, pending: 0 });
    expect(h.rows[0]).toMatchObject({ status: 'quarantined', failureCode: code });
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('refuses Word capture when no worker was injected', async () => {
    const h = harness({ realAdmission: true });
    expect(await h.service.ingest(wordRequest())).toMatchObject({ stored: 0, failed: 1 });
    expect(h.rows[0]).toMatchObject({ status: 'quarantined', failureCode: 'WORD_SANDBOX_UNAVAILABLE' });
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('refuses Word mutation during scanner verdict before conversion', async () => {
    const parser = { getText: jest.fn() };
    const h = harness({ realAdmission: true, wordParser: parser, onScan: (bytes) => { bytes[bytes.length - 1] ^= 1; } });
    expect(await h.service.ingest(wordRequest())).toMatchObject({ stored: 0, failed: 1 });
    expect(h.rows[0]?.failureCode).toBe('EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION');
    expect(parser.getText).not.toHaveBeenCalled();
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('refuses Word mutation across an awaited converter verdict without storage', async () => {
    const parser = { getText: jest.fn(async (bytes: Buffer) => {
      await Promise.resolve();
      bytes[bytes.length - 1] ^= 1;
      return { text: '', segments: [], coverage: 'unknown' as const };
    }) };
    const h = harness({ realAdmission: true, wordParser: parser });
    expect(await h.service.ingest(wordRequest())).toMatchObject({ stored: 0, failed: 1 });
    expect(h.rows[0]?.failureCode).toBe('EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION');
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('owns Word provider bytes across an awaited client verdict', async () => {
    const request = wordRequest();
    const providerBytes = (await request.loadAttachment()).data;
    const original = Buffer.from(providerBytes);
    const parser = { getText: jest.fn(async () => {
      await Promise.resolve();
      providerBytes.fill(0);
      return { text: '', segments: [], coverage: 'unknown' as const };
    }) };
    const h = harness({ realAdmission: true, wordParser: parser });
    expect(await h.service.ingest(request)).toMatchObject({ stored: 1, failed: 0 });
    expect(h.storage.storeAndFinalize.mock.calls[0]![0].buffer).toEqual(original);
  });

  it.each(['success', 'refusal'] as const)('cannot store or terminalize Word after capture lease expires during %s', async (outcome) => {
    const parser = { getText: jest.fn(async () => {
      await Promise.resolve();
      h.rows[0]!.processingLeaseUntil = new Date(0);
      if (outcome === 'refusal') throw new LegacyWordError('WORD_UNSUPPORTED');
      return { text: '', segments: [], coverage: 'unknown' as const };
    }) };
    const h = harness({ realAdmission: true, wordParser: parser });
    expect(await h.service.ingest(wordRequest())).toEqual({ stored: 0, failed: 0, replayed: 0, pending: 1 });
    expect(h.rows[0]).toMatchObject({ status: 'observed', attachmentId: null, failureCode: null });
  });

  it.each(['failed', 'quarantined'])('retains historical %s Word manifests without reload or conversion', async (status) => {
    const request = wordRequest();
    const parser = { getText: jest.fn(async () => ({ text: '', segments: [], coverage: 'unknown' as const })) };
    const h = harness({ realAdmission: true, wordParser: parser });
    await h.service.ingest(request);
    Object.assign(h.rows[0]!, { status, attachmentId: null, actualSize: null, contentHash: null, failureCode: 'SUPPLIER_EVIDENCE_TYPE_MISMATCH' });
    const before = { ...h.rows[0]! };
    parser.getText.mockClear();
    request.loadAttachment.mockClear();
    h.storage.storeAndFinalize.mockClear();
    expect(await h.service.ingest(request)).toEqual({ stored: 0, failed: 1, replayed: 1, pending: 0 });
    expect(h.rows[0]).toEqual(before);
    expect(request.loadAttachment).not.toHaveBeenCalled();
    expect(parser.getText).not.toHaveBeenCalled();
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  function docxRequest(bytes = docx('<w:p><w:r><w:t>SKU-АБ12 שלום 😀</w:t></w:r></w:p>')) {
    return {
      ...input([{ ...envelope(0, bytes.length), fileName: 'quote.docx', mimeType: DOCX_MIME_TYPE }]),
      loadAttachment: jest.fn(async () => ({ encoding: 'buffer' as const, data: bytes })),
    };
  }

  it('DOCX_U2_CAUSAL stores genuine canonical DOCX through real admission with original byte provenance', async () => {
    const request = docxRequest();
    const bytes = (await request.loadAttachment()).data;
    const h = harness({ realAdmission: true });

    await expect(h.service.ingest(request)).resolves.toEqual({ stored: 1, failed: 0, replayed: 0, pending: 0 });
    expect(h.rows[0]).toMatchObject({ status: 'stored', actualSize: bytes.length, contentHash: createHash('sha256').update(bytes).digest('hex') });
    expect(h.storage.storeAndFinalize.mock.calls[0]?.[0].buffer).toEqual(bytes);
    expect(h.malwareScanner.scan).toHaveBeenCalledTimes(1);
  });

  it('refuses a provider buffer over the byte ceiling before allocating its owned copy', async () => {
    const bytes = Buffer.alloc(1);
    Object.defineProperty(bytes, 'length', { value: SUPPLIER_EVIDENCE_MAX_FILE_BYTES + 1 });
    const request = { ...input([envelope(0, 1)]), loadAttachment: jest.fn(async () => ({ encoding: 'buffer' as const, data: bytes })) };
    const h = harness();
    const copy = jest.spyOn(Buffer, 'from');
    try {
      expect(await h.service.ingest(request)).toMatchObject({ stored: 0, failed: 1 });
      expect(h.rows[0]?.failureCode).toBe('SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT');
      expect(copy.mock.calls.some(([value]) => value === bytes)).toBe(false);
      expect(h.malwareScanner.scan).not.toHaveBeenCalled();
      expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
  });

  it.each([
    ['extension', 'quote.doc', DOCX_MIME_TYPE, Buffer.from('PK\x03\x04')],
    ['MIME', 'quote.docx', 'application/octet-stream', docx('')],
    ['magic', 'quote.docx', DOCX_MIME_TYPE, Buffer.from('not a zip')],
  ])('refuses DOCX %s disagreement before scanner or storage', async (_label, fileName, mimeType, bytes) => {
    const h = harness({ realAdmission: true });
    const request = { ...docxRequest(bytes), attachments: [{ ...envelope(0, bytes.length), fileName, mimeType }] };
    expect(await h.service.ingest(request)).toEqual({ stored: 0, failed: 1, replayed: 0, pending: 0 });
    expect(h.rows[0]?.status).toBe('quarantined');
    expect(h.malwareScanner.scan).not.toHaveBeenCalled();
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('scans DOCX before structural rejection and never readies hostile XML', async () => {
    const h = harness({ realAdmission: true });
    const bytes = docx('<!DOCTYPE x [<!ENTITY e "hostile">]><w:p/>');
    expect(await h.service.ingest(docxRequest(bytes))).toEqual({ stored: 0, failed: 1, replayed: 0, pending: 0 });
    expect(h.malwareScanner.scan).toHaveBeenCalledTimes(1);
    expect(h.rows[0]).toMatchObject({ status: 'quarantined', failureCode: 'DOCX_INVALID' });
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it.each([
    ['infected', { stored: 0, failed: 1, replayed: 0, pending: 0 }, 'quarantined', 'EMAIL_ATTACHMENT_MALWARE_DETECTED'],
    ['unavailable', { stored: 0, failed: 0, replayed: 0, pending: 1 }, 'observed', 'MALWARE_SCANNER_UNAVAILABLE'],
  ] as const)('keeps DOCX scanner %s outcome before deep admission', async (malwareStatus, expected, status, failureCode) => {
    const h = harness({ realAdmission: true, malwareStatus });
    // Invalid XML proves that scan refusal takes precedence over deep admission.
    expect(await h.service.ingest(docxRequest(docx('<!DOCTYPE x><w:p/>')))).toEqual(expected);
    expect(h.rows[0]).toMatchObject({ status, failureCode });
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('refuses bytes altered by the scanner before structural admission', async () => {
    const h = harness({ realAdmission: true, onScan: (bytes) => { bytes[bytes.length - 1] ^= 1; } });
    expect(await h.service.ingest(docxRequest())).toMatchObject({ stored: 0, failed: 1 });
    expect(h.rows[0]).toMatchObject({ status: 'quarantined', failureCode: 'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION' });
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('owns provider bytes while the scanner and asynchronous parser are pending', async () => {
    const request = docxRequest();
    const original = Buffer.from((await request.loadAttachment()).data);
    const providerBytes = (await request.loadAttachment()).data;
    const h = harness({ realAdmission: true, onScan: () => providerBytes.fill(0) });
    expect(await h.service.ingest(request)).toMatchObject({ stored: 1, failed: 0 });
    expect(h.storage.storeAndFinalize.mock.calls[0]?.[0].buffer).toEqual(original);
    expect(h.rows[0]?.contentHash).toBe(createHash('sha256').update(original).digest('hex'));
  });

  it('does not rewrite or reload historical failed and quarantined DOCX on replay', async () => {
    for (const status of ['failed', 'quarantined']) {
      const h = harness({ realAdmission: true });
      const request = docxRequest();
      await h.service.ingest(request);
      Object.assign(h.rows[0]!, { status, attachmentId: null, actualSize: null, contentHash: null, failureCode: 'SUPPLIER_EVIDENCE_TYPE_MISMATCH' });
      const before = { ...h.rows[0]! };
      request.loadAttachment.mockClear();
      h.storage.storeAndFinalize.mockClear();
      expect(await h.service.ingest(request)).toEqual({ stored: 0, failed: 1, replayed: 1, pending: 0 });
      expect(h.rows[0]).toEqual(before);
      expect(request.loadAttachment).not.toHaveBeenCalled();
      expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
    }
  });

  it('replays exact DOCX once and refuses changed sealed metadata before reload', async () => {
    const h = harness({ realAdmission: true });
    const request = docxRequest();
    await h.service.ingest(request);
    expect(await h.service.ingest(request)).toEqual({ stored: 1, failed: 0, replayed: 1, pending: 0 });
    await expect(h.service.ingest({ ...request, attachments: [{ ...request.attachments[0]!, fileName: 'changed.docx' }] })).rejects.toMatchObject({ response: { code: 'EMAIL_ATTACHMENT_DESCRIPTOR_SET_DRIFT' } });
    expect(request.loadAttachment).toHaveBeenCalledTimes(1);
    expect(h.storage.storeAndFinalize).toHaveBeenCalledTimes(1);
  });

  it('does not terminalize a DOCX refusal after its manifest lease expires', async () => {
    const h = harness({ realAdmission: true, malwareStatus: 'infected', onScan: () => { h.rows[0]!.processingLeaseUntil = new Date(0); } });
    expect(await h.service.ingest(docxRequest())).toEqual({ stored: 0, failed: 0, replayed: 0, pending: 1 });
    expect(h.rows[0]?.status).toBe('observed');
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
  });

  it('stores bytes only after signature, malware and deep content verdicts are clean', async () => {
    const { service, securityEvents } = harness();

    await service.ingest(input([envelope(0)]));

    expect(securityEvents).toEqual([
      'signature',
      'malware',
      'content',
      'store',
    ]);
  });

  it.each([
    ['signature/type validation', { signatureInvalid: true }, 'quarantined'],
    ['malware verdict', { malwareStatus: 'infected' as const }, 'quarantined'],
    ['deep content validation', { contentInvalid: true }, 'quarantined'],
  ])(
    'never persists bytes rejected by %s',
    async (_label, options, expectedStatus) => {
      const h = harness(options);

      await expect(h.service.ingest(input([envelope(0)]))).resolves.toEqual({
        stored: 0,
        failed: 1,
        replayed: 0,
        pending: 0,
      });
      expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
      expect(h.rows[0]?.status).toBe(expectedStatus);
    },
  );

  it('keeps scanner outages retryable without making bytes ready', async () => {
    const h = harness({ malwareStatus: 'unavailable' });

    await expect(h.service.ingest(input([envelope(0)]))).resolves.toEqual({
      stored: 0,
      failed: 0,
      replayed: 0,
      pending: 1,
    });
    expect(h.storage.storeAndFinalize).not.toHaveBeenCalled();
    expect(h.rows[0]).toMatchObject({
      status: 'observed',
      failureCode: 'MALWARE_SCANNER_UNAVAILABLE',
      processingLeaseToken: null,
    });
  });

  it('continues after one file failure and leaves both manifests terminal', async () => {
    const { service, rows } = harness({ failOrdinal: 0 });
    const result = await service.ingest(input());

    expect(result).toEqual({ stored: 1, failed: 1, replayed: 0, pending: 0 });
    expect(rows.map((row) => row.status)).toEqual(['failed', 'stored']);
  });

  it('seals the complete ordered descriptor set and rejects addition, omission or reorder', async () => {
    const { service, rows } = harness();
    const first = input();
    await service.ingest(first);

    await expect(service.ingest(input([envelope(0)]))).rejects.toMatchObject({
      response: {
        code: 'EMAIL_ATTACHMENT_DESCRIPTOR_SET_DRIFT',
      },
    });
    await expect(
      service.ingest(input([envelope(1), envelope(0)])),
    ).rejects.toMatchObject({
      response: {
        code: 'EMAIL_ATTACHMENT_DESCRIPTOR_ORDER_DRIFT',
      },
    });
    expect(rows).toHaveLength(2);
  });

  it('rejects count and declared-byte excess before invoking the loader', async () => {
    const countHarness = harness();
    const countInput = input(
      Array.from({ length: 11 }, (_, ordinal) => envelope(ordinal, 1)),
    );
    await expect(countHarness.service.ingest(countInput)).resolves.toEqual({
      stored: 0,
      failed: 11,
      replayed: 0,
      pending: 0,
    });
    expect(countInput.loadAttachment).not.toHaveBeenCalled();
    expect(countHarness.rows).toHaveLength(0);

    const sizeHarness = harness();
    const sizeInput = input([
      envelope(0, SUPPLIER_EVIDENCE_MAX_FILE_BYTES + 1),
    ]);
    await sizeHarness.service.ingest(sizeInput);
    expect(sizeInput.loadAttachment).not.toHaveBeenCalled();

    const exactTotalHarness = harness();
    const exactTotalInput = input([
      envelope(0, SUPPLIER_EVIDENCE_MAX_FILE_BYTES),
      envelope(1, SUPPLIER_EVIDENCE_MAX_FILE_BYTES),
    ]);
    expect(
      exactTotalInput.attachments.reduce(
        (sum, item) => sum + item.declaredSize,
        0,
      ),
    ).toBe(SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES);
    await exactTotalHarness.service.ingest(exactTotalInput);
    expect(exactTotalInput.loadAttachment).toHaveBeenCalledTimes(2);

    const excessTotalHarness = harness();
    const excessTotalInput = input([
      envelope(0, SUPPLIER_EVIDENCE_MAX_FILE_BYTES),
      envelope(1, SUPPLIER_EVIDENCE_MAX_FILE_BYTES),
      envelope(2, 1),
    ]);
    await excessTotalHarness.service.ingest(excessTotalInput);
    expect(excessTotalInput.loadAttachment).not.toHaveBeenCalled();
    expect(excessTotalHarness.rows).toHaveLength(0);
  });

  it('seals thousands of rejected descriptors with zero part rows and stable replay', async () => {
    const { service, rows } = harness();
    const oversized = input(
      Array.from({ length: 5_000 }, (_, ordinal) => envelope(ordinal, 1)),
    );

    await expect(service.ingest(oversized)).resolves.toEqual({
      stored: 0,
      failed: 5_000,
      replayed: 0,
      pending: 0,
    });
    await expect(service.ingest(oversized)).resolves.toEqual({
      stored: 0,
      failed: 5_000,
      replayed: 5_000,
      pending: 0,
    });
    expect(rows).toHaveLength(0);
    expect(oversized.loadAttachment).not.toHaveBeenCalled();

    const drifted = [...oversized.attachments];
    drifted[4_999] = { ...drifted[4_999]!, fileName: 'changed.txt' };
    await expect(
      service.ingest({ ...oversized, attachments: drifted }),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_ATTACHMENT_DESCRIPTOR_SET_DRIFT' },
    });
  });

  it('does not let a changed owner create a second operation on replay', async () => {
    const { service, rows, storage } = harness();
    const first = input([envelope(0)]);
    await service.ingest(first);
    const replay = await service.ingest({ ...first, ownerUserId: 'new-owner' });

    expect(replay).toEqual({ stored: 1, failed: 0, replayed: 1, pending: 0 });
    expect(rows).toHaveLength(1);
    expect(storage.storeAndFinalize).toHaveBeenCalledTimes(1);
  });

  it('does not terminalize a manifest while another live lease owns it', async () => {
    const { service, rows, storage } = harness();
    const first = input([envelope(0)]);
    await service.ingest(first);
    rows[0]!.status = 'observed';
    rows[0]!.processingLeaseToken = '70000000-0000-0000-0000-000000000007';
    rows[0]!.processingLeaseUntil = new Date(Date.now() + 60_000);

    const replay = await service.ingest(first);

    expect(replay).toEqual({ stored: 0, failed: 0, replayed: 0, pending: 1 });
    expect(rows[0]!.status).toBe('observed');
    expect(storage.storeAndFinalize).toHaveBeenCalledTimes(1);
  });

  it('reports pending instead of failed when failure finalization loses its lease', async () => {
    const { service, rows } = harness({
      failOrdinal: 0,
      loseFailureLease: true,
    });

    await expect(service.ingest(input([envelope(0)]))).resolves.toEqual({
      stored: 0,
      failed: 0,
      replayed: 0,
      pending: 1,
    });
    expect(rows[0]?.status).toBe('observed');
  });
});
