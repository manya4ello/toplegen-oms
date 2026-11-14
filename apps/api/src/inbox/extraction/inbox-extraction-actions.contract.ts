import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { postgresUuidSchema } from './inbox-extraction-review.types';

const revision = z.number().int().nonnegative().max(2147483646);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const text = (max: number) => z.string().trim().min(1).max(max);
// PostgreSQL uuid columns retain one lowercase identity regardless of input case.
const uuid = postgresUuidSchema.transform((value) => value.toLowerCase());
const operationUuid = z.string().uuid().transform((value) => value.toLowerCase());
const base = {
  operationId: operationUuid,
  reviewId: uuid,
  expectedGeneration: revision,
  expectedSourceHash: hash,
  expectedOriginalHash: hash,
  expectedReviewRevision: revision,
  expectedCounterpartyRevision: revision,
  items: z
    .array(
      z
        .object({
          originalItemId: uuid,
          expectedRevision: revision,
        })
        .strict(),
    )
    .min(1)
    .max(40)
    .refine(
      (items) =>
        new Set(items.map((item) => item.originalItemId)).size === items.length,
      'Duplicate original item',
    ),
};
const createInput = z
  .object({
    responsibleUserId: uuid,
    responsibleRoleCode: text(80),
    nextAction: text(2000),
    notes: z.string().optional(),
    sourceNotes: text(10000),
    targetResponseAt: z.string().datetime({ offset: true }).optional(),
    waitingPartyType: z
      .enum(['customer', 'supplier', 'internal', 'system', 'other'])
      .optional(),
    waitingPartyId: text(200).optional(),
    waitingPartyName: text(500).optional(),
    waitingReason: text(2000).optional(),
    incotermCode: text(3).optional(),
    incotermPlace: text(200).optional(),
  })
  .strict();
const proposal = z.object({ id: uuid, expectedRevision: revision }).strict();
const optionalText = (max: number) => z.string().trim().max(max);
const productInput = z.object({
  defaultName: text(500), baseUom: text(40), isActive: z.boolean(),
  internalCode: optionalText(200), manufacturerPartNumber: optionalText(500).nullable(),
  brand: optionalText(500), manufacturer: optionalText(500), category: optionalText(500),
  description: optionalText(10000), tracksSerial: z.boolean(), tracksBatch: z.boolean(),
}).strict();
const companyInput = z.object({
  legalName: text(500), displayName: text(500), isActive: z.boolean(),
  roles: z.array(text(80)).min(1).max(40),
  countryCode: optionalText(2), taxId: optionalText(200), manager: optionalText(500), city: optionalText(500),
  notes: optionalText(10000).optional(),
  creditLimit: z.string().regex(/^\d{1,16}(\.\d{1,2})?$/).nullable().optional(),
  creditLimitCurrency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
  defaultPaymentTerms: optionalText(500).nullable().optional(),
  defaultIncoterm: optionalText(200).nullable().optional(),
}).strict();
const sellingPrices = z.array(z.object({
  originalItemId: uuid,
  // This is a separate customer sale decision, never the extracted supplier price.
  unitPrice: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/),
  reason: text(500),
}).strict()).min(1).max(40).refine(
  rows => new Set(rows.map(row => row.originalItemId)).size === rows.length,
  'Duplicate customer selling price',
);
const quotationInput = z.object({
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
  sellingPrices,
}).strict();
const salesOrderInput = quotationInput.extend({
  approvalContext: z.object({ decision: z.enum(['approved', 'not_required']), reason: text(2000) }).strict(),
}).strict();
export const prepareSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('supplier_price.update'), items: base.items.length(1),
    target: z.object({ id: uuid, updatedAt: z.string().datetime({ offset: true }),
      lastKnownPrice: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/).nullable(),
      currencyCode: z.string().regex(/^[A-Z]{3}$/).nullable(),
    }).strict(),
    operatorInput: z.object({ priceRole: z.literal('supplier_purchase'), reason: text(2000) }).strict(),
  }).strict(),
  z.object({ ...base, kind: z.literal('sales_order.create'), operatorInput: salesOrderInput.extend({
    responsibleUserId: uuid,
    sourceType: z.enum(['contract', 'repeat_order', 'manual_commitment', 'import']),
    sourceReference: text(500), sourceIssuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    paymentTerms: text(500), incoterm: text(200),
    promisedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), notes: optionalText(10000),
  }).strict() }).strict(),
  z.object({ ...base, kind: z.literal('sales_order.add'), operatorInput: salesOrderInput,
    target: z.object({ id: uuid, updatedAt: z.string().datetime({ offset: true }), snapshotHash: hash }).strict(),
  }).strict(),
  z.object({ ...base, kind: z.literal('quotation.create'), operatorInput: quotationInput.extend({
    responsibleUserId: uuid,
    validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    incoterm: text(200), paymentTerms: text(500), notes: optionalText(10000),
    linkedRfqId: uuid.nullable(),
  }).strict() }).strict(),
  z.object({ ...base, kind: z.literal('quotation.add'), operatorInput: quotationInput,
    target: z.object({ id: uuid, revisionId: text(160), revisionNo: revision.min(1), baseSnapshotHash: hash }).strict(),
  }).strict(),
  z.object({ ...base, kind: z.literal('product.create'), proposal,
    items: base.items.length(1), operatorInput: productInput }).strict(),
  z.object({ ...base, kind: z.literal('company.create'), proposal,
    items: z.array(z.never()).length(0), expectedSenderHash: hash,
    operatorInput: companyInput }).strict(),
  z
    .object({
      ...base,
      kind: z.literal('rfq.create'),
      operatorInput: createInput,
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('rfq.add'),
      target: z
        .object({
          id: uuid,
          updatedAt: z.string().datetime({ offset: true }),
          linesHash: hash,
          lineIds: z
            .array(uuid)
            .max(500)
            .refine(
              (ids) => new Set(ids).size === ids.length,
              'Duplicate target line',
            ),
        })
        .strict(),
      operatorInput: z.object({}).strict(),
    })
    .strict(),
]);
export const lookupSchema = z.union([
  z.object({ actionId: uuid }).strict(),
  z.object({ operationId: operationUuid }).strict(),
]);
export const confirmSchema = z.object({
  actionId: uuid, preparedHash: hash,
  operationId: operationUuid, confirmed: z.literal(true),
}).strict();
export type ExtractionActionPrepare = z.infer<typeof prepareSchema>;
export type ExtractionActionLookup = z.infer<typeof lookupSchema>;
export type ExtractionActionConfirm = z.infer<typeof confirmSchema>;

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new BadRequestException({
      code: 'EMAIL_ACTION_INVALID_REQUEST',
      issues: result.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
  return result.data;
}
export const parseExtractionActionPrepare = (value: unknown) =>
  parse(prepareSchema, value);
export const parseExtractionActionLookup = (value: unknown) =>
  parse(lookupSchema, value);
export const parseExtractionActionConfirm = (value: unknown) =>
  parse(confirmSchema, value);
