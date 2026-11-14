import { z } from 'zod';

export const EXTRACTION_REVIEW_SCHEMA_VERSION = 1;
export const EXTRACTION_REVIEW_MAX_ITEMS = 40;
export const EXTRACTION_REVIEW_MAX_BYTES = 4 * 1024 * 1024;
/** Persisted PostgreSQL UUIDs need not carry RFC version or variant bits. */
export const postgresUuidSchema = z
  .string()
  .length(36)
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const id = postgresUuidSchema;
const nullableText = (max: number) => z.string().max(max).nullable();

/** Plain decimal strings keep PostgreSQL Decimal(18, scale) precision. */
export function reviewDecimalSchema(scale: number) {
  return z
    .string()
    .regex(
      new RegExp(`^(?:0|[1-9]\\d{0,${17 - scale}})(?:\\.\\d{1,${scale}})?$`),
    );
}
export const reviewFactsSchema = z
  .object({
    sku: nullableText(160),
    mpn: nullableText(160),
    brand: nullableText(160),
    description: nullableText(1000),
    quantity: reviewDecimalSchema(4).nullable(),
    unit: nullableText(40),
    unitPrice: reviewDecimalSchema(6).nullable(),
    currencyCode: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable(),
  })
  .strict();
export type ReviewFacts = z.infer<typeof reviewFactsSchema>;

export const productProposalPayloadSchema = z
  .object({
    name: z.string().trim().min(1).max(500),
    sku: nullableText(160),
    mpn: nullableText(160),
    brand: nullableText(160),
    description: nullableText(1000),
    unit: nullableText(40),
  })
  .strict();
export const companyProposalPayloadSchema = z
  .object({
    displayName: z.string().trim().min(1).max(500),
    senderEmail: z.string().email().max(254).nullable(),
    senderDomain: z.string().max(253).nullable(),
  })
  .strict();
export const entityProposalPayloadSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('product'), value: productProposalPayloadSchema })
    .strict(),
  z
    .object({ kind: z.literal('company'), value: companyProposalPayloadSchema })
    .strict(),
]);
export type ExtractionEntityProposalPayload = z.infer<
  typeof entityProposalPayloadSchema
>;
export const reviewProductChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unresolved') }).strict(),
  z
    .object({
      kind: z.literal('catalog'),
      productId: id,
      selection: z.enum(['suggestion', 'manual']),
    })
    .strict(),
  z.object({ kind: z.literal('proposal'), proposalId: id }).strict(),
]);
export const reviewCounterpartyChoiceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unresolved') }).strict(),
  z
    .object({
      kind: z.literal('company'),
      companyId: id,
      contactId: id.nullable(),
      selection: z.enum(['suggestion', 'manual']),
    })
    .strict(),
  z.object({ kind: z.literal('proposal'), proposalId: id }).strict(),
]);
export const reviewStateSchema = z
  .object({
    schemaVersion: z.literal(EXTRACTION_REVIEW_SCHEMA_VERSION),
    items: z
      .array(
        z
          .object({
            itemId: id,
            revision: z.number().int().nonnegative(),
            disposition: z.enum([
              'unreviewed',
              'confirmed',
              'corrected',
              'rejected',
            ]),
            facts: reviewFactsSchema,
            productChoice: reviewProductChoiceSchema,
            reason: nullableText(1000),
          })
          .strict(),
      )
      .max(EXTRACTION_REVIEW_MAX_ITEMS),
    counterparty: z
      .object({
        revision: z.number().int().nonnegative(),
        choice: reviewCounterpartyChoiceSchema,
        reason: nullableText(1000),
      })
      .strict(),
  })
  .strict()
  .refine(
    (state) =>
      new Set(state.items.map((item) => item.itemId)).size ===
      state.items.length,
    'Duplicate original item',
  );
export type ExtractionReviewState = z.infer<typeof reviewStateSchema>;

export type ExtractionReviewChangedCategory =
  | 'fact_fields'
  | 'product_override'
  | 'counterparty'
  | 'product_proposal'
  | 'company_proposal'
  | 'disposition';
export type ExtractionReviewTarget =
  | { kind: 'item'; itemId: string }
  | { kind: 'counterparty' }
  | { kind: 'proposal'; proposalId: string };
