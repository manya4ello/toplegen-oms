import { z } from 'zod';

const decimal = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
const text = z.string().max(4000).nullish();
const tier = z.strictObject({ fromQuantity: decimal, unitPrice: decimal });
const line = z.strictObject({
  inquiryLineId: z.uuid(),
  disposition: z.enum(['quoted', 'no_bid', 'unresolved']),
  description: z.string().min(1),
  priceSchedule: z
    .strictObject({
      mode: z.enum(['all_units', 'graduated']),
      tiers: z.array(tier).min(1).max(100),
    })
    .nullish(),
  supplierProductCode: text,
  quotedQty: decimal.nullish(),
  uom: text,
  unitPrice: decimal.nullish(),
  currencyCode: text,
  leadTimeDays: z.number().int().nonnegative().nullish(),
  moq: decimal.nullish(),
  qtyMultiple: decimal.nullish(),
  validUntil: text,
  alternativeProductId: z.uuid().nullish(),
  supplierNote: text,
});
export const manualSupplierResponseSchema = z.strictObject({
  sourceChannel: z.enum(['phone', 'whatsapp', 'manual']),
  sourceOccurredAt: z.iso.datetime({ offset: true }),
  sourceExternalId: text,
  senderSnapshot: z.string().trim().min(1).max(500),
  attestationNote: z.string().trim().min(1).max(2000),
  responseText: z.string().trim().min(1),
  supplierReference: text,
  currencyCode: text,
  validUntil: text,
  leadTimeDays: z.number().int().nonnegative().nullish(),
  paymentTerms: text,
  incoterm: text,
  notes: text,
  lines: z.array(line).min(1),
});

export function supplierResponsePaths() {
  return {
    '/api/v1/supplier-inquiries/{id}/manual-responses': {
      post: {
        operationId: 'recordManualSupplierResponse',
        summary: 'Record an attested supplier response for review',
        'x-required-permissions': [
          'inbox.write',
          'purchase_order.write',
          'tasks.write',
        ],
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: z.toJSONSchema(manualSupplierResponseSchema),
            },
          },
        },
        responses: {
          '201': {
            description:
              'Saved manual response, revision, task and replay state',
          },
          '400': { description: 'Invalid response or tier method' },
          '403': { description: 'Missing permissions' },
          '404': { description: 'Supplier inquiry unavailable' },
          '409': { description: 'Conflicting response or replay' },
        },
      },
    },
  };
}
