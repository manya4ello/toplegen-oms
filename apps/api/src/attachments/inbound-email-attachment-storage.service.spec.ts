import { DOCX_MIME_TYPE } from '../common/bounded-docx-admission';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { InboundEmailAttachmentStorageService } from './inbound-email-attachment-storage.service';
import { AttachmentsService } from './attachments.service';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import { LegacyWordError, LEGACY_WORD_FAILURE_CODES } from '../common/legacy-word-native';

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
function supportsDirectoryJunctions(): boolean {
  const probeRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'u14-junction-probe-'),
  );
  const target = path.join(probeRoot, 'target');
  const link = path.join(probeRoot, 'link');
  fs.mkdirSync(target);
  try {
    fs.symlinkSync(target, link, 'junction');
    return fs.lstatSync(link).isSymbolicLink();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') return false;
    throw error;
  } finally {
    fs.rmSync(probeRoot, { recursive: true, force: true });
  }
}

const junctionTest = supportsDirectoryJunctions() ? it : it.skip;

describe('InboundEmailAttachmentStorageService filesystem boundary', () => {
  let root: string;
  let previousUploadsDir: string | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'u14-email-storage-'));
    previousUploadsDir = process.env.UPLOADS_DIR;
    process.env.UPLOADS_DIR = root;
  });

  afterEach(() => {
    if (previousUploadsDir === undefined) delete process.env.UPLOADS_DIR;
    else process.env.UPLOADS_DIR = previousUploadsDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  function service() {
    return new InboundEmailAttachmentStorageService(
      {} as never,
      { getTenantId: () => 'tenant-1' } as never,
    ) as unknown as {
      writeAtomically: (dir: string, target: string, buffer: Buffer) => void;
    };
  }

  function docxInput(buffer: Buffer, mimeType = DOCX_MIME_TYPE) {
    return {
      manifestId: 'manifest-1', manifestLeaseToken: 'lease-1',
      threadId: 'thread-1', messageId: 'message-1', providerIdentity: 'gmail:connector:message:part:0',
      fileName: 'quote.docx', mimeType, buffer,
      ownerUserId: 'owner-1', uploadedBy: 'Synthetic Gmail connector',
    };
  }

  function wordInput() {
    const bytes = fs.readFileSync(path.join(__dirname, '../../test/fixtures/bug167-upload-compat/legacy.doc'));
    return { ...docxInput(bytes), fileName: 'quote.doc', mimeType: 'application/msword' };
  }

  // Converter doubles prove direct storage admission, never actual conversion.
  it.each(LEGACY_WORD_FAILURE_CODES)('independently refuses Word %s before quota, database claim or file IO', async (code) => {
    const transaction = jest.fn();
    const parser = { getText: jest.fn(async () => { throw new LegacyWordError(code); }) };
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never, parser as never);
    await expect(storage.storeAndFinalize(wordInput())).rejects.toMatchObject({ response: { code } });
    expect(parser.getText).toHaveBeenCalledTimes(1);
    expect(transaction).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([undefined, new RemoteLegacyWordParser({})])('refuses direct Word without a configured worker before quota or files', async (parser) => {
    const transaction = jest.fn();
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never, parser);
    await expect(storage.storeAndFinalize(wordInput())).rejects.toMatchObject({ response: { code: 'WORD_SANDBOX_UNAVAILABLE' } });
    expect(transaction).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each(['MIME', 'magic'] as const)('refuses direct Word %s before converter work or quota', async (kind) => {
    const request = wordInput();
    if (kind === 'MIME') request.mimeType = 'application/octet-stream';
    else request.buffer.fill(0);
    const transaction = jest.fn();
    const parser = { getText: jest.fn() };
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never, parser as never);
    await expect(storage.storeAndFinalize(request)).rejects.toMatchObject({ response: { code: 'CONTENT_TYPE_MISMATCH' } });
    expect(parser.getText).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('refuses changed Word bytes after an awaited verdict before quota or file IO', async () => {
    const transaction = jest.fn();
    const parser = { getText: jest.fn(async (bytes: Buffer) => {
      await Promise.resolve();
      bytes[bytes.length - 1] ^= 1;
      return { text: '', segments: [], coverage: 'unknown' as const };
    }) };
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never, parser as never);
    await expect(storage.storeAndFinalize(wordInput())).rejects.toMatchObject({ response: { code: 'EVIDENCE_CHANGED_BEFORE_STRUCTURAL_VALIDATION' } });
    expect(transaction).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each(['native text', ''])('admits Word with %s and reaches the existing claim boundary with owned bytes', async (text) => {
    const request = wordInput();
    const original = Buffer.from(request.buffer);
    const transaction = jest.fn().mockRejectedValue(new Error('synthetic claim boundary'));
    const parser = { getText: jest.fn(async (_bytes: Buffer) => {
      await Promise.resolve();
      request.buffer.fill(0);
      return { text, segments: [], coverage: 'unknown' as const };
    }) };
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never, parser as never);
    await expect(storage.storeAndFinalize(request)).rejects.toThrow('synthetic claim boundary');
    expect(parser.getText.mock.calls[0]![0]).toEqual(original);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it.each([
    ['signature', Buffer.from('not ZIP'), DOCX_MIME_TYPE],
    ['MIME', docx(''), 'application/octet-stream'],
    ['XML', docx('<!DOCTYPE x><w:p/>'), DOCX_MIME_TYPE],
    ['resource', docx('<w:p>'.repeat(65) + '</w:p>'.repeat(65)), DOCX_MIME_TYPE],
  ])('independently rejects invalid DOCX %s before quota, database claim or filesystem storage', async (_label, bytes, mimeType) => {
    const transaction = jest.fn();
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never);
    await expect(storage.storeAndFinalize(docxInput(bytes, mimeType))).rejects.toThrow();
    expect(transaction).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('admits genuine DOCX before reaching the database claim boundary', async () => {
    const transaction = jest.fn().mockRejectedValue(new Error('synthetic claim boundary'));
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never);
    await expect(storage.storeAndFinalize(docxInput(docx('<w:p><w:r><w:t>АБ12 שלום 😀</w:t></w:r></w:p>')))).rejects.toThrow('synthetic claim boundary');
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it('refuses oversized direct storage before allocating an owned buffer copy', async () => {
    const bytes = Buffer.alloc(1);
    Object.defineProperty(bytes, 'length', { value: 25 * 1024 * 1024 + 1 });
    const transaction = jest.fn();
    const storage = new InboundEmailAttachmentStorageService({ $transaction: transaction } as never, { getTenantId: () => 'tenant-1' } as never);
    const copy = jest.spyOn(Buffer, 'from');
    try {
      await expect(storage.storeAndFinalize(docxInput(bytes))).rejects.toMatchObject({ response: { code: 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT' } });
      expect(copy.mock.calls.some(([value]) => value === bytes)).toBe(false);
      expect(transaction).not.toHaveBeenCalled();
      expect(fs.readdirSync(root)).toEqual([]);
    } finally {
      copy.mockRestore();
    }
  });

  it('writes through an exclusive temp file and leaves only the final file', () => {
    const dir = path.join(root, 'attachments', 'tenant-1', 'message-1');
    const target = path.join(dir, 'operation-safe.upload');

    service().writeAtomically(dir, target, Buffer.from('supplier quote'));

    expect(fs.readFileSync(target, 'utf8')).toBe('supplier quote');
    expect(fs.readdirSync(dir)).toEqual(['operation-safe.upload']);
  });

  junctionTest(
    'rejects a real link in the storage path before writing outside the root',
    () => {
      const outside = fs.mkdtempSync(
        path.join(os.tmpdir(), 'u14-email-outside-'),
      );
      const attachmentsDir = path.join(root, 'attachments');
      fs.mkdirSync(attachmentsDir, { recursive: true });
      const linked = path.join(attachmentsDir, 'linked');
      try {
        fs.symlinkSync(outside, linked, 'junction');
        expect(() =>
          service().writeAtomically(
            linked,
            path.join(linked, 'escaped.upload'),
            Buffer.from('must not escape'),
          ),
        ).toThrow(/link|escape/iu);
        expect(fs.existsSync(path.join(outside, 'escaped.upload'))).toBe(false);
      } finally {
        fs.rmSync(outside, { recursive: true, force: true });
      }
    },
  );

  it('reclaims an expired pending row, its file and reserved quota', async () => {
    const target = path.join(root, 'attachments', 'stale.upload');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'stale');
    const execute = jest.fn().mockResolvedValue(1);
    const remove = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      attachment: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'stale-1',
              tenantId: 'tenant-1',
              entityType: 'sales_intake_message',
              uploadState: 'pending',
              uploadLeaseUntil: new Date(0),
              storageKey: target,
              fileSize: 5,
              uploadedAt: new Date(0),
            },
          ])
          .mockResolvedValueOnce([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((operation: (tx: unknown) => unknown) =>
        operation({
          attachment: { deleteMany: remove },
          $executeRaw: execute,
        }),
      ),
    };
    const storage = new InboundEmailAttachmentStorageService(
      prisma as never,
      { getTenantId: () => 'tenant-1' } as never,
    ) as unknown as { cleanupStaleRows: () => Promise<void> };

    await storage.cleanupStaleRows();

    expect(fs.existsSync(target)).toBe(false);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('keeps cleanup state retryable when unlink safety fails', async () => {
    const unsafeTarget = path.join(root, 'attachments', 'not-a-file');
    fs.mkdirSync(unsafeTarget, { recursive: true });
    const remove = jest.fn();
    const prisma = {
      attachment: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'stale-2',
              tenantId: 'tenant-1',
              entityType: 'sales_intake_message',
              uploadState: 'cleanup',
              uploadLeaseUntil: new Date(0),
              storageKey: unsafeTarget,
              fileSize: 5,
              uploadedAt: new Date(0),
            },
          ])
          .mockResolvedValueOnce([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn((operation: (tx: unknown) => unknown) =>
        operation({
          attachment: { deleteMany: remove },
          $executeRaw: jest.fn(),
        }),
      ),
    };
    const storage = new InboundEmailAttachmentStorageService(
      prisma as never,
      { getTenantId: () => 'tenant-1' } as never,
    ) as unknown as { cleanupStaleRows: () => Promise<void> };

    await storage.cleanupStaleRows();

    expect(remove).not.toHaveBeenCalled();
    expect(fs.existsSync(unsafeTarget)).toBe(true);
  });

  it('drains more than one bounded stale batch', async () => {
    const rows = Array.from({ length: 205 }, (_, index) => ({
      id: `stale-${index}`,
      tenantId: 'tenant-1',
      entityType: 'sales_intake_message',
      uploadState: 'pending',
      uploadLeaseToken: null as string | null,
      uploadLeaseUntil: new Date(0),
      storageKey: null,
      fileSize: 1,
      uploadedAt: new Date(index),
    }));
    const findMany = jest.fn(() => Promise.resolve(rows.slice(0, 100)));
    const prisma = {
      attachment: {
        findMany,
        updateMany: jest.fn(
          ({ where, data }: { where: { id: string }; data: object }) => {
            const row = rows.find((candidate) => candidate.id === where.id);
            if (!row) return Promise.resolve({ count: 0 });
            Object.assign(row, data);
            return Promise.resolve({ count: 1 });
          },
        ),
      },
      $transaction: jest.fn(
        (operation: (tx: unknown) => unknown): Promise<unknown> =>
          Promise.resolve(
            operation({
              attachment: {
                deleteMany: ({ where }: { where: { id: string } }) => {
                  const index = rows.findIndex((row) => row.id === where.id);
                  if (index < 0) return Promise.resolve({ count: 0 });
                  rows.splice(index, 1);
                  return Promise.resolve({ count: 1 });
                },
              },
              $executeRaw: jest.fn().mockResolvedValue(1),
            }),
          ),
      ),
    };
    const storage = new InboundEmailAttachmentStorageService(
      prisma as never,
      { getTenantId: () => 'tenant-1' } as never,
    ) as unknown as { cleanupStaleRows: () => Promise<void> };

    await storage.cleanupStaleRows();

    expect(rows).toHaveLength(0);
    expect(findMany).toHaveBeenCalledTimes(3);
  });
});

describe('generic attachment sweeper isolation', () => {
  it('fences sales_intake_message out of selection, claim and delete', async () => {
    const genericRow = {
      id: '30000000-0000-0000-0000-000000000030',
      tenantId: '10000000-0000-0000-0000-000000000001',
      entityType: 'rfq',
      uploadState: 'pending',
      uploadLeaseToken: null,
      uploadLeaseUntil: new Date(0),
      storageKey: null,
      fileSize: 5,
      uploadedAt: new Date(0),
    };
    type SweepArgs = {
      where: { entityType?: { not: string } };
      [key: string]: unknown;
    };
    let findArgs: SweepArgs | null = null;
    let claimArgs: SweepArgs | null = null;
    let removeArgs: SweepArgs | null = null;
    const findMany = jest.fn((args: SweepArgs) => {
      findArgs = args;
      return Promise.resolve([genericRow]);
    });
    const claim = jest.fn((args: SweepArgs) => {
      claimArgs = args;
      return Promise.resolve({ count: 1 });
    });
    const remove = jest.fn((args: SweepArgs) => {
      removeArgs = args;
      return Promise.resolve({ count: 1 });
    });
    const prisma = {
      attachment: { findMany, updateMany: claim },
      $transaction: jest.fn((operation: (tx: unknown) => unknown) =>
        operation({
          attachment: { deleteMany: remove },
          $executeRaw: jest.fn().mockResolvedValue(1),
        }),
      ),
    };
    const service = new AttachmentsService(
      prisma as never,
      { recordEvent: jest.fn() } as never,
      {
        getTenantId: () => '10000000-0000-0000-0000-000000000001',
      } as never,
    ) as unknown as { cleanupStalePendingUploads: () => Promise<void> };

    await service.cleanupStalePendingUploads();

    expect(findArgs).toMatchObject({
      where: { entityType: { not: 'sales_intake_message' } },
    });
    expect(claimArgs).toMatchObject({
      where: { entityType: { not: 'sales_intake_message' } },
    });
    expect(removeArgs).toMatchObject({
      where: { entityType: { not: 'sales_intake_message' } },
    });
  });
});
