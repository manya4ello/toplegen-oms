import { AttachmentsController } from '../attachments/attachments.controller';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesController } from '../companies/companies.controller';
import { CustomerPoImportController } from '../sales-orders/customer-po-import.controller';
import type { CustomerPoImportApplyRequest } from '../sales-orders/customer-po-import.types';
import { WikiController } from '../wiki/wiki.controller';

// These are direct controller-method checks, not HTTP, guard, storage or DB proof.
// The real common upload helper is deliberately not mocked.
const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-1',
  login: 'sales@example.com',
  displayName: 'Sales manager',
  roles: ['sales_manager'],
  permissions: ['rfq.read', 'rfq.write', 'companies.write', 'sales_order.manage', 'settings.manage'],
};
const attachmentBody = {
  entityType: 'rfq' as const,
  entityId: '20000000-0000-0000-0000-000000000001',
  category: 'specification' as const,
  entityLabel: 'Customer request',
  notes: 'Original source',
};
const customerPoPayload: CustomerPoImportApplyRequest = {
  previewId: '20000000-0000-4000-8000-000000000002',
  previewHash: 'a'.repeat(64),
  acknowledgedLineIds: [],
};
const customerPoPayloadRaw = JSON.stringify(customerPoPayload);
const idempotencyKey = 'upload-type-admission-1';

function file(originalname: string, mimetype: string): Express.Multer.File {
  const fixture = originalname.toLowerCase().endsWith('.png') ? 'small.png' : 'sample.pdf';
  const buffer = readFileSync(resolve(__dirname, '../../test/fixtures/bug167-upload-compat', fixture));
  return {
    fieldname: 'file', originalname, mimetype, encoding: '7bit',
    size: buffer.length, buffer,
    stream: null as never, destination: '', filename: '', path: '',
  };
}

function idempotencySpy() {
  // Execute the real controller's callback so an accepted file reaches dispatch.
  return jest.fn(async (_context: unknown, operation: () => unknown) => ({
    response: await operation(), replayed: false,
  }));
}

type UploadConsumer = {
  invoke: (upload: Express.Multer.File) => unknown;
  dispatch: jest.Mock;
  idempotency?: jest.Mock;
};

const consumers: Array<[string, () => UploadConsumer]> = [
  ['attachments', () => {
    const dispatch = jest.fn().mockResolvedValue({ id: 'attachment-1' });
    const idempotency = idempotencySpy();
    const controller = new AttachmentsController({ uploadBinary: dispatch } as never, { run: idempotency } as never);
    return {
      invoke: (upload) => controller.uploadBinary(upload, attachmentBody, actor, idempotencyKey),
      dispatch, idempotency,
    };
  }],
  ['wiki', () => {
    const dispatch = jest.fn().mockResolvedValue({ id: 'document-1' });
    const controller = new WikiController({ uploadDocument: dispatch } as never);
    return {
      invoke: (upload) => controller.uploadDocument(upload, 'ru', 'contracts/source.pdf', actor),
      dispatch,
    };
  }],
  ['activity', () => {
    const dispatch = jest.fn().mockResolvedValue({ id: 'activity-file-1' });
    const controller = new CompaniesController({ uploadActivityAttachment: dispatch } as never);
    return {
      invoke: (upload) => controller.uploadAttachment('company-1', 'activity-1', upload, actor),
      dispatch,
    };
  }],
  ['customer PO', () => {
    const dispatch = jest.fn().mockResolvedValue({ id: 'sales-order-1' });
    const controller = new CustomerPoImportController({ apply: dispatch } as never);
    return {
      invoke: (upload) => controller.apply(customerPoPayloadRaw, [upload], actor, idempotencyKey, '["original-1"]'),
      dispatch,
    };
  }],
];

describe.each(consumers)('%s common upload admission', (_name, createConsumer) => {
  it.each([
    ['evil.exe', 'image/png'],
    ['evil.exe', 'application/pdf'],
    ['invoice.pdf', 'text/html'],
    ['invoice.pdf', 'application/x-msdownload'],
    ['invoice.pdf', 'image/png'],
  ])('rejects %s / %s before dispatch or idempotency', async (originalname, mimetype) => {
    const consumer = createConsumer();
    const upload = file(originalname, mimetype);
    await expect(Promise.resolve().then(() => consumer.invoke(upload))).rejects.toMatchObject({
      status: 400,
      response: {
        statusCode: 400,
        error: 'Bad Request',
        message: expect.stringContaining('File type not allowed'),
      },
    });
    expect(consumer.dispatch).not.toHaveBeenCalled();
    if (consumer.idempotency) expect(consumer.idempotency).not.toHaveBeenCalled();
  });
});

describe('accepted metadata reaches the existing consumer unchanged', () => {
  it.each([
    ['Договор.PDF', 'application/pdf'],
    ['Договор.PDF', 'application/octet-stream'],
    ['Фото.PNG', ' IMAGE/PNG '],
  ])('attachments forwards %s / %s with the existing actor, body and idempotency identity', async (originalname, mimetype) => {
    const result = { id: 'attachment-1' };
    const service = { uploadBinary: jest.fn().mockResolvedValue(result) };
    const run = idempotencySpy();
    const controller = new AttachmentsController(service as never, { run } as never);
    const upload = file(originalname, mimetype);
    const snapshot = { ...upload };
    Object.freeze(upload);

    await expect(controller.uploadBinary(upload, attachmentBody, actor, idempotencyKey)).resolves.toBe(result);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: actor.tenantId, userId: actor.id, key: idempotencyKey,
      method: 'POST', path: '/attachments/upload',
      requestBody: expect.objectContaining({
        ...attachmentBody, fileName: originalname, fileSize: upload.size, mimeType: mimetype,
      }),
    }), expect.any(Function));
    expect(service.uploadBinary).toHaveBeenCalledTimes(1);
    const [body, forwardedFile, forwardedActor, operation] = service.uploadBinary.mock.calls[0];
    expect(body).toBe(attachmentBody);
    expect(forwardedFile).toBe(upload);
    expect(forwardedActor).toBe(actor);
    expect(operation).toEqual(expect.objectContaining({
      keyHash: expect.any(String), requestHash: expect.any(String), contentHash: expect.any(String),
    }));
    expect(upload).toEqual(snapshot);
  });

  it('attachments preserves direct dispatch when no idempotency key is supplied', async () => {
    const result = { id: 'attachment-direct' };
    const service = { uploadBinary: jest.fn().mockResolvedValue(result) };
    const run = idempotencySpy();
    const controller = new AttachmentsController(service as never, { run } as never);
    const upload = file('document.pdf', 'application/octet-stream');

    await expect(controller.uploadBinary(upload, attachmentBody, actor)).resolves.toBe(result);
    expect(run).not.toHaveBeenCalled();
    expect(service.uploadBinary).toHaveBeenCalledWith(attachmentBody, upload, actor);
  });

  it.each([
    ['Договор.PDF', 'application/pdf'],
    ['הזמנה.PDF', 'application/octet-stream'],
  ])('wiki forwards %s / %s with its locale, author and relative path', async (originalname, mimetype) => {
    const result = { id: 'document-1' };
    const service = { uploadDocument: jest.fn().mockResolvedValue(result) };
    const controller = new WikiController(service as never);
    const upload = file(originalname, mimetype);

    await expect(controller.uploadDocument(upload, 'ru', 'contracts/source.pdf', actor)).resolves.toBe(result);
    expect(service.uploadDocument).toHaveBeenCalledTimes(1);
    expect(service.uploadDocument).toHaveBeenCalledWith('ru', upload, actor.displayName, 'contracts/source.pdf');
    expect(service.uploadDocument.mock.calls[0][1]).toBe(upload);
    expect(upload.originalname).toBe(originalname);
    expect(upload.mimetype).toBe(mimetype);
  });

  it.each([['photo.png', 'image/png'], ['drawing.svg', 'image/svg+xml']])(
    'wiki rejects image %s before document service dispatch', async (originalname, mimetype) => {
      const service = { uploadDocument: jest.fn() };
      const controller = new WikiController(service as never);
      await expect(controller.uploadDocument(file(originalname, mimetype), 'ru', undefined, actor))
        .rejects.toMatchObject({ status: 400 });
      expect(service.uploadDocument).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['Договор.PDF', 'application/pdf'],
    ['הזמנה.PDF', 'application/octet-stream'],
    ['Фото.PNG', ' IMAGE/PNG '],
  ])('activity forwards %s / %s with its company, activity and actor', async (originalname, mimetype) => {
    const result = { id: 'activity-file-1' };
    const service = { uploadActivityAttachment: jest.fn().mockResolvedValue(result) };
    const controller = new CompaniesController(service as never);
    const upload = file(originalname, mimetype);

    await expect(controller.uploadAttachment('company-1', 'activity-1', upload, actor)).resolves.toBe(result);
    expect(service.uploadActivityAttachment).toHaveBeenCalledTimes(1);
    expect(service.uploadActivityAttachment).toHaveBeenCalledWith('company-1', 'activity-1', upload, actor);
    expect(service.uploadActivityAttachment.mock.calls[0][2]).toBe(upload);
    expect(service.uploadActivityAttachment.mock.calls[0][3]).toBe(actor);
    expect(upload.originalname).toBe(originalname);
    expect(upload.mimetype).toBe(mimetype);
  });

  it.each([
    ['Договор.PDF', 'application/pdf'],
    ['הזמנה.PDF', 'application/octet-stream'],
    ['Фото.PNG', ' IMAGE/PNG '],
  ])('customer PO applies %s / %s through its required key and parsed payload', async (originalname, mimetype) => {
    const result = { id: 'sales-order-1' };
    const service = { apply: jest.fn().mockResolvedValue(result) };
    const controller = new CustomerPoImportController(service as never);
    const upload = file(originalname, mimetype);
    const snapshot = { ...upload };
    Object.freeze(upload);

    await expect(controller.apply(customerPoPayloadRaw, [upload], actor, idempotencyKey, '["original-1"]')).resolves.toBe(result);
    expect(service.apply).toHaveBeenCalledTimes(1);
    expect(service.apply).toHaveBeenCalledWith(
      { ...customerPoPayload, operationKey: idempotencyKey },
      [{ fileId: 'original-1', file: upload }],
      actor,
    );
    expect(service.apply.mock.calls[0][1][0].file).toBe(upload);
    expect(service.apply.mock.calls[0][2]).toBe(actor);
    expect(upload).toEqual(snapshot);
  });
});
