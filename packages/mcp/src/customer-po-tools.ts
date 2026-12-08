import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import type { ToplegenClient } from './client.js';
import { fail, ok } from './tool-result.js';

const uuid = z.string().uuid();
const key = z.string().min(1).max(160);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const maxBytes = 25 * 1024 * 1024;
const original = z.strictObject({
  fileName: z.string().min(1),
  mimeType: z.string(),
  base64: z
    .string()
    .min(4)
    .max(4 * Math.ceil(maxBytes / 3))
    .base64(),
});
function addFile(
  form: FormData,
  field: string,
  file: z.infer<typeof original>,
) {
  const bytes = Buffer.from(file.base64, 'base64');
  if (!bytes.length || bytes.length > maxBytes)
    throw new Error('File exceeds original size limit');
  form.append(
    field,
    new Blob([new Uint8Array(bytes)], { type: file.mimeType }),
    file.fileName,
  );
}
const base = '/api/v1/sales-orders';
const intake = base + '/customer-po-import';
const options = (idempotencyKey: string) => ({
  idempotencyKey,
  timeoutMs: 35_000,
});
async function execute(work: () => Promise<unknown>) {
  try {
    return ok(await work());
  } catch (error) {
    return fail(error);
  }
}
export function registerCustomerPoTools(
  server: McpServer,
  client: ToplegenClient,
) {
  const source = z.looseObject({
    customerCompanyId: uuid.nullable().optional(),
    customerTaxId: z.string().min(1).max(100).optional(),
    sourceReference: z.string().min(1),
    sourceIssuedAt: z.string().date(),
    executionAssessment: z.enum(['not_executed', 'executed', 'unknown']),
    currencyCode: z.string(),
    paymentTerms: z.string(),
    incoterm: z.string(),
    sourceFacts: z.record(z.string(), z.string()).optional(),
    lines: z
      .array(
        z.looseObject({
          lineId: z.string(),
          requestedText: z.string(),
          productId: uuid.nullable().optional(),
          quantity: z.number().positive(),
          uom: z.string().optional(),
          unitPrice: z.number().positive(),
        }),
      )
      .min(1),
    files: z
      .array(
        z.strictObject({
          fileId: z.string(),
          fileName: z.string(),
          mimeType: z.string(),
          fileSize: z.number().int().positive().max(maxBytes),
          contentHash: hash,
          upstreamAttachmentId: uuid.optional(),
        }),
      )
      .min(1)
      .max(10),
  });
  server.registerTool(
    'preview_customer_po_import',
    {
      title: 'Review a customer PO',
      description:
        'Transcribe literal source facts and file hashes. To leave a draft unmatched, omit customerCompanyId and provide sourceFacts.customerParty. Selecting a CRM company requires the exact PO customerTaxId.',
      inputSchema: z.strictObject({ source }),
    },
    async ({ source }) =>
      execute(() =>
        client.post(intake + '/preview', source, { timeoutMs: 30_000 }),
      ),
  );
  server.registerTool(
    'get_customer_po_import',
    {
      title: 'Read customer PO review and receipt',
      description:
        'Recover the actor-bound reviewed facts, original file descriptors and completed order.',
      inputSchema: z.strictObject({ previewId: uuid }),
    },
    async ({ previewId }) =>
      execute(() =>
        client.get(intake + '/preview/' + previewId, { timeoutMs: 30_000 }),
      ),
  );
  server.registerTool(
    'apply_customer_po_import',
    {
      title: 'Import reviewed customer PO',
      description:
        'Apply the reviewed preview with the exact original bytes and acknowledged unmatched lines. Preserve the operation key. If acknowledgement is uncertain, read the review before explicitly replaying.',
      inputSchema: z.strictObject({
        confirmed: z.literal(true),
        idempotencyKey: key,
        previewId: uuid,
        previewHash: hash,
        acknowledgedLineIds: z.array(z.string()),
        files: z.array(original.extend({ fileId: z.string() })).max(10),
      }),
    },
    async ({ files, confirmed: _confirmed, idempotencyKey, ...payload }) =>
      execute(() => {
        const form = new FormData();
        form.set('payload', JSON.stringify(payload));
        form.set('fileIds', JSON.stringify(files.map((file) => file.fileId)));
        if (
          files.reduce((n, file) => n + file.base64.length, 0) >
          4 * Math.ceil((50 * 1024 * 1024) / 3) + 40
        )
          throw new Error('Original package exceeds 50 MB');
        for (const file of files) addFile(form, 'files', file);
        return client.post(intake + '/apply', form, options(idempotencyKey));
      }),
  );
  server.registerTool(
    'attach_customer_po_buyer_evidence',
    {
      title: 'Attach separate buyer identification',
      description:
        'Attach an independent supporting document to the unmatched draft when the original PO has no tax ID. Preserve its returned attachment ID.',
      inputSchema: z.strictObject({
        orderId: uuid,
        idempotencyKey: key,
        file: original,
      }),
    },
    async ({ orderId, idempotencyKey, file }) =>
      execute(() => {
        const form = new FormData();
        addFile(form, 'file', file);
        return client.post(
          base + '/' + orderId + '/customer-evidence',
          form,
          options(idempotencyKey),
        );
      }),
  );
  server.registerTool(
    'resolve_customer_po_buyer',
    {
      title: 'Link the reviewed buyer or create its CRM company',
      description:
        'Bind an existing customer with exact tax ID, or create from reviewed buyer name and number. A missing PO tax ID requires confirmedTaxId, a distinct supportingAttachmentId and reason. A create requires companies.write; both require sales_order.manage, sales_order.read and companies.read.',
      inputSchema: z.strictObject({
        confirmed: z.literal(true),
        orderId: uuid,
        idempotencyKey: key,
        mode: z.enum(['bind', 'create']),
        companyId: uuid.optional(),
        confirmedTaxId: z.string().min(1).max(100).optional(),
        supportingAttachmentId: uuid.optional(),
        reason: z.string().min(1).max(2000).optional(),
      }),
    },
    async ({ confirmed: _confirmed, orderId, idempotencyKey, ...body }) =>
      execute(() =>
        client.post(
          base + '/' + orderId + '/customer-resolution',
          body,
          options(idempotencyKey),
        ),
      ),
  );
}
