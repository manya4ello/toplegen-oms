import { createHash } from 'node:crypto';
import { AttachmentsController } from './attachments.controller';
import type { AuthUser } from '../auth/auth.types';

// The keyed-upload state machine (pending, ready, recoverable, quota, leases, crash repair) lives in the
// database and on disk, so it is proven on real PostgreSQL in attachments.shared-upload.pg.spec.ts.
// This file covers what the controller decides before the service is called.

const RFQ_ID = '20000000-0000-0000-0000-000000000001';
const actor: AuthUser = {
  id: 'user-1', tenantId: 'tenant-1', login: 'sales@example.com', displayName: 'Sales manager',
  roles: ['sales_manager'], permissions: ['rfq.read', 'rfq.write'],
};
const body = { entityType: 'rfq' as const, entityId: RFQ_ID, category: 'specification' as const };
const file = (content = 'request') => ({
  originalname: 'request.txt', mimetype: 'text/plain', size: content.length, buffer: Buffer.from(content),
}) as Express.Multer.File;

/** A controller whose collaborators are plain stand-ins; `store.run` behaves like the shared idempotency store. */
function makeController() {
  const attachment = { id: 'attachment-1' };
  const attachments = {
    uploadBinary: jest.fn().mockResolvedValue(attachment),
    findUploadByIdempotencyKey: jest.fn().mockResolvedValue(attachment),
    listByEntity: jest.fn().mockResolvedValue({ items: [], totalCount: 0 }),
  };
  const store = {
    run: jest.fn(async (_context: unknown, operation: () => Promise<unknown>) => ({ response: await operation(), replayed: false })),
  };
  return { controller: new AttachmentsController(attachments as never, store as never), attachments, store, attachment };
}

describe('attachment upload through the controller', () => {
  it('sends a keyed upload through the shared idempotency store, fingerprinted by who, what and the file\'s content', async () => {
    const { controller, store, attachments, attachment } = makeController();
    const upload = file();

    await expect(controller.uploadBinary(upload, body, actor, 'submission:attachment:file')).resolves.toEqual(attachment);

    expect(store.run).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1', userId: 'user-1', key: 'submission:attachment:file', method: 'POST', path: '/attachments/upload',
        requestBody: expect.objectContaining({
          entityType: 'rfq', entityId: RFQ_ID, fileName: 'request.txt', fileSize: 7, mimeType: 'text/plain',
          fileHash: createHash('sha256').update(upload.buffer).digest('hex'),
        }),
      }),
      expect.any(Function),
    );
    expect(attachments.uploadBinary).toHaveBeenCalledWith(body, upload, actor, expect.objectContaining({
      keyHash: createHash('sha256').update('submission:attachment:file').digest('hex'),
      contentHash: createHash('sha256').update(upload.buffer).digest('hex'),
    }));
    expect(attachments.uploadBinary).toHaveBeenCalledTimes(1);
  });

  it('fingerprints two different files differently, so one key cannot be reused for another file', async () => {
    const { controller, store } = makeController();

    await controller.uploadBinary(file('first content'), body, actor, 'same-key');
    await controller.uploadBinary(file('other content'), body, actor, 'same-key');

    const [first, second] = store.run.mock.calls.map(([context]) => (context as { requestBody: { fileHash: string } }).requestBody.fileHash);
    expect(first).not.toEqual(second);
  });

  it('keeps unkeyed uploads working without the idempotency store', async () => {
    const { controller, store, attachments, attachment } = makeController();

    await expect(controller.uploadBinary(file(), body, actor)).resolves.toEqual(attachment);

    expect(store.run).not.toHaveBeenCalled();
    expect(attachments.uploadBinary).toHaveBeenCalledTimes(1);
  });

  it('keeps supplier evidence uploads behind the dedicated strict route', async () => {
    const { controller, attachments } = makeController();

    await expect(controller.uploadBinary(file(), { entityType: 'proc_supplier_response', entityId: RFQ_ID },
      { ...actor, permissions: ['purchase_order.write'] })).rejects.toThrow('dedicated evidence upload route');

    expect(attachments.uploadBinary).not.toHaveBeenCalled();
  });
});

describe('finding a keyed upload again through the entity route', () => {
  it('returns only the keyed upload result, for the trimmed key, instead of the entity list', async () => {
    const { controller, attachments, attachment } = makeController();

    await expect(controller.listByEntity('rfq', RFQ_ID, actor, '  durable-upload-operation  ')).resolves.toEqual({ uploadResult: attachment });

    expect(attachments.findUploadByIdempotencyKey).toHaveBeenCalledWith('rfq', RFQ_ID, 'durable-upload-operation', actor);
    expect(attachments.listByEntity).not.toHaveBeenCalled();
  });

  it('lists the entity\'s attachments when no key is given', async () => {
    const { controller, attachments } = makeController();

    await controller.listByEntity('rfq', RFQ_ID, actor);

    expect(attachments.listByEntity).toHaveBeenCalledWith('rfq', RFQ_ID, actor);
    expect(attachments.findUploadByIdempotencyKey).not.toHaveBeenCalled();
  });

  it('rejects a malformed key without touching attachment state', async () => {
    const { controller, attachments } = makeController();

    await expect(controller.listByEntity('rfq', RFQ_ID, actor, 'bad\nkey')).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_KEY_INVALID' },
    });

    expect(attachments.findUploadByIdempotencyKey).not.toHaveBeenCalled();
    expect(attachments.listByEntity).not.toHaveBeenCalled();
  });
});
