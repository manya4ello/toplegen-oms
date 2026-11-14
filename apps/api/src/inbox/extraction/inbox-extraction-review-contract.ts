import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import {
  postgresUuidSchema,
  reviewFactsSchema,
  reviewProductChoiceSchema,
  reviewCounterpartyChoiceSchema,
  entityProposalPayloadSchema,
} from './inbox-extraction-review.types';

const revision = z.number().int().min(0).max(2147483646);
const reason = z.string().trim().min(1).max(1000);
const base = {
  operationId: z.string().uuid(),
  expectedGeneration: revision,
  expectedSourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  expectedRevision: revision,
};
const item = {
  ...base,
  command: z.literal('item'),
  itemId: postgresUuidSchema,
  expectedItemRevision: revision,
};
const sender = {
  ...base,
  command: z.literal('counterparty'),
  expectedCounterpartyRevision: revision,
  expectedSenderHash: z.string().regex(/^[a-f0-9]{64}$/),
  choice: reviewCounterpartyChoiceSchema,
  reason: reason.optional(),
};
const commandSchema = z.union([
  z
    .object({
      ...item,
      action: z.literal('accept'),
      facts: reviewFactsSchema.partial().optional(),
      productChoice: reviewProductChoiceSchema,
      reason: reason.optional(),
    })
    .strict(),
  z.object({ ...item, action: z.enum(['reject', 'reopen']), reason }).strict(),
  z.object(sender).strict(),
  z
    .object({
      ...base,
      command: z.literal('proposal'),
      action: z.literal('create'),
      itemId: postgresUuidSchema.nullable(),
      expectedTargetRevision: revision,
      expectedSenderHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      payload: entityProposalPayloadSchema,
      reason: reason.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      command: z.literal('proposal'),
      action: z.literal('edit'),
      proposalId: postgresUuidSchema,
      expectedProposalRevision: revision,
      expectedTargetRevision: revision,
      expectedSenderHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      payload: entityProposalPayloadSchema,
      reason: reason.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      command: z.literal('proposal'),
      action: z.literal('withdraw'),
      proposalId: postgresUuidSchema,
      expectedProposalRevision: revision,
      expectedTargetRevision: revision,
      expectedSenderHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      reason,
    })
    .strict(),
]);
export type ExtractionReviewCommand = z.infer<typeof commandSchema>;
const integerQuery = z
  .string()
  .regex(/^(0|[1-9]\d{0,9})$/)
  .transform(Number)
  .pipe(revision);
const querySchema = z
  .object({
    generation: integerQuery.optional(),
    beforeRevision: integerQuery.optional(),
    beforeGeneration: integerQuery.optional(),
    limit: integerQuery.pipe(z.number().min(1).max(100)).default(20),
    operationId: z.string().uuid().optional(),
  })
  .strict();
export type ExtractionReviewQuery = z.infer<typeof querySchema>;
export function parseReviewCommand(value: unknown): ExtractionReviewCommand {
  const parsed = commandSchema.safeParse(value);
  if (!parsed.success)
    throw new BadRequestException({
      code: 'EMAIL_REVIEW_INVALID_COMMAND',
      message: 'Invalid bounded review command',
    });
  const command = parsed.data;
  if (
    command.command === 'proposal' &&
    command.action === 'create' &&
    (command.payload.kind === 'product') !== (command.itemId !== null)
  )
    throw new BadRequestException({
      code: 'EMAIL_REVIEW_INVALID_COMMAND',
      message: 'Proposal anchor does not match its kind',
    });
  return command;
}
export function parseReviewQuery(value: unknown = {}): ExtractionReviewQuery {
  const parsed = querySchema.safeParse(value);
  if (!parsed.success)
    throw new BadRequestException({
      code: 'EMAIL_REVIEW_INVALID_QUERY',
      message: 'Invalid review selector or cursor',
    });
  return parsed.data;
}
