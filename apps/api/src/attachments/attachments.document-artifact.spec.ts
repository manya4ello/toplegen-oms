import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AttachmentsService } from './attachments.service';

describe('published PDF native binary boundary', () => {
  const tenantId = randomUUID(), attachmentId = randomUUID(), entityId = randomUUID();
  const bytes = Buffer.from('%PDF-1.4\nSynthetic file\n%%EOF');
  const original = process.env.UPLOADS_DIR;
  let root: string, row: Record<string, unknown>, service: AttachmentsService;
  const input = { tenantId, attachmentId, entityId, entityType: 'company' as const };
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-binary-')); process.env.UPLOADS_DIR = root;
    const storageKey = path.join(root, 'source.pdf'); fs.writeFileSync(storageKey, bytes);
    row = { id: attachmentId, tenantId, entityId, entityType: 'company', mimeType: 'application/pdf', fileName: 'source.pdf', storageKey,
      uploadState: 'ready', piiErasureOperationId: null, retentionDeletionDigest: null, fileSize: bytes.length, contentHash: createHash('sha256').update(bytes).digest('hex') };
    const db = { connectionEnabled: true, attachment: { findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => Object.entries(where).every(([key, value]) => row[key] === value) ? row : null) } };
    service = new AttachmentsService(db as never, {} as never, { getTenantId: () => tenantId } as never);
  });
  afterEach(() => { fs.rmSync(root, { force: true, recursive: true }); if (original === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = original; });
  it('returns exact stored bytes with actual hash', async () => {
    expect((await service.readPublishedDocumentBinary(input)).buffer).toEqual(bytes);
  });
  it('legacy hash-null reads require a pinned hash; a portal caller cannot request unreviewed bytes', async () => {
    row.contentHash = null;
    await expect(service.readPublishedDocumentBinary({ ...input, reviewUnhashed: true })).rejects.toMatchObject({ status: 409 });
    expect((await service.readPublishedDocumentBinary({ ...input, expectedHash: createHash('sha256').update(bytes).digest('hex'), expectedSize: bytes.length })).buffer).toEqual(bytes);
    await expect(service.readPublishedDocumentBinary({ ...input, expectedHash: '0'.repeat(64) })).rejects.toMatchObject({ status: 409 });
    expect(row.contentHash).toBeNull();
  });
  it.each([{ uploadState: 'pending' }, { piiErasureOperationId: randomUUID() }, { retentionDeletionDigest: 'erased' }, { entityId: randomUUID() }, { tenantId: randomUUID() }, { mimeType: 'text/plain' }])('rejects unavailable metadata %j', async patch => {
    Object.assign(row, patch); await expect(service.readPublishedDocumentBinary(input)).rejects.toMatchObject({ status: 404 });
  });
  it('fails closed for changed bytes, size, missing file, wrong PDF signature and outside root', async () => {
    row.contentHash = '0'.repeat(64); await expect(service.readPublishedDocumentBinary(input)).rejects.toMatchObject({ status: 409 });
    row.contentHash = createHash('sha256').update(bytes).digest('hex'); row.fileSize = bytes.length + 1;
    await expect(service.readPublishedDocumentBinary(input)).rejects.toMatchObject({ status: 409 });
    row.fileSize = bytes.length; fs.unlinkSync(row.storageKey as string);
    await expect(service.readPublishedDocumentBinary(input)).rejects.toMatchObject({ status: 409 });
    const bad = Buffer.from('<html>'); fs.writeFileSync(row.storageKey as string, bad); row.fileSize = bad.length; row.contentHash = createHash('sha256').update(bad).digest('hex');
    await expect(service.readPublishedDocumentBinary(input)).rejects.toMatchObject({ status: 409 });
    row.storageKey = path.resolve(root, '..', 'outside.pdf'); await expect(service.readPublishedDocumentBinary(input)).rejects.toMatchObject({ status: 409 });
  });
});
