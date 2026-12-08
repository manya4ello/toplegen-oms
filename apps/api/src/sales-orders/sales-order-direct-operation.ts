import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { stableStringify } from '../common/idempotency.service';
import type { CreateDirectSalesOrderInput } from './sales-orders.types';
import { normalizeSourceReference } from './sales-order-source-reference';
import { CUSTOMER_PO_CONFIRMED_APPROVAL_REASON, CUSTOMER_PO_UNCONFIRMED_APPROVAL_REASON } from './customer-po-import-reasons';

/**
 * The idempotency contract for direct sales-order creation (BUG-205).
 *
 * Mirrors the procurement sourcing contract deliberately: an operation row keyed
 * by tenant, actor and key hash, a request hash that decides replay from
 * conflict, and a bounded retry for serialization failures. Creating an order is
 * a pure database write with nothing external in the critical path, so the whole
 * thing fits in one transaction — no reserve/finalize split, no sweeper for rows
 * left half-written, and none of the states those would introduce.
 *
 * Kept as pure functions rather than private service methods so the rules can be
 * tested without a Nest module, and so a later extraction of one shared
 * primitive across the three copies has something to lift.
 */

/** Long enough for any client-generated key; short enough to index. */
export const MAX_OPERATION_KEY_LENGTH = 160;

export function salesOrderOperationHash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/**
 * The key is required. An unkeyed create cannot be replayed, and accepting one
 * silently would leave the caller believing they are protected against a retry
 * when they are not.
 */
export function assertOperationKey(key: string | undefined): string {
  const trimmed = key?.trim();
  if (!trimmed) {
    throw new BadRequestException({
      code: 'IDEMPOTENCY_KEY_REQUIRED',
      message: 'Idempotency-Key is required for direct sales-order creation',
    });
  }
  if (trimmed.length > MAX_OPERATION_KEY_LENGTH) {
    throw new BadRequestException({
      code: 'IDEMPOTENCY_KEY_INVALID',
      message: `Idempotency-Key must be ${MAX_OPERATION_KEY_LENGTH} characters or less`,
    });
  }
  return trimmed;
}

/**
 * What makes two attempts "the same request".
 *
 * Only the fields that decide what gets created. Presentation-only input — the
 * customer's display name, free-text notes — is excluded on purpose: a retry
 * that differs only in those has not asked for a different order, and treating
 * it as a conflict would strand the caller.
 */
export function directOrderRequestFingerprint(
  input: CreateDirectSalesOrderInput,
): string {
  return directOrderFingerprint(
    input,
    true,
    true,
    Boolean(input.sourceDocumentHash?.trim()),
  );
}

/**
 * Fingerprint version written before approval reason and source-issued date
 * were added to the hash. A request carrying a source date includes it even in
 * this compatibility hash, so it can never replay a pre-date operation whose
 * stored payload did not preserve that fact.
 */
export function directOrderLegacyRequestHash(
  input: CreateDirectSalesOrderInput,
): string {
  return salesOrderOperationHash(
    directOrderFingerprint(
      input,
      false,
      Boolean(input.sourceIssuedAt?.trim()),
      Boolean(input.sourceDocumentHash?.trim()),
    ),
  );
}

function directOrderFingerprint(
  input: CreateDirectSalesOrderInput,
  includeApprovalReason: boolean,
  includeSourceIssuedAt = true,
  includeSourceDocumentHash = true,
): string {
  const fingerprint = {
    ...(input.historicalFacts ? {
      historicalFacts: {
        ...input.historicalFacts,
        source: {
          ...input.historicalFacts.source,
          sourceReference: normalizeSourceReference(input.historicalFacts.source.sourceReference as string),
          // Preview-local IDs do not identify source facts. Keep stored literals intact.
          lines: input.historicalFacts.source.lines.map(({ lineId: _lineId, ...facts }) => facts),
        },
      },
      mode: 'external_history',
    } : {}),
    ...(input.poBuyer ? { poBuyer: input.poBuyer } : {}),
    customerCompanyId: input.customerCompanyId?.trim() ?? null,
    // Source-file-bound imports are deduplicated by the source identity and
    // file hash, not by whichever authorized user initiated the request.
    responsibleUserId: input.sourceDocumentHash?.trim()
      ? null
      : (input.responsibleUserId?.trim() ?? null),
    currencyCode: input.currencyCode?.trim().toUpperCase() ?? null,
    paymentTerms: input.paymentTerms?.trim() ?? null,
    incoterm: input.incoterm?.trim() ?? null,
    promisedDate: input.promisedDate?.trim() || null,
    sourceType: input.sourceType ?? null,
    sourceReference: normalizeSourceReference(input.sourceReference),
    ...(includeSourceIssuedAt
      ? { sourceIssuedAt: input.sourceIssuedAt?.trim() || null }
      : {}),
    ...(includeSourceDocumentHash
      ? { sourceDocumentHash: input.sourceDocumentHash?.trim() || null }
      : {}),
    approvalDecision: input.approvalContext?.decision ?? null,
    lines: (Array.isArray(input.lines) ? input.lines : []).map((line) => ({
      productId: line.productId?.trim() || null,
      requestedText: line.requestedText?.trim() ?? null,
      quantity: line.quantity ?? null,
      uom: line.uom?.trim() ?? null,
      unitPrice: line.unitPrice ?? null,
    })),
  };

  const reason = input.approvalContext?.reason?.trim() ?? null;
  // An explicit PO date is already fingerprinted. Preserve existing source
  // operation identities when only the automatic approval explanation changes.
  const approvalReason = input.sourceType === 'customer_purchase_order' && input.sourceDocumentHash && input.promisedDate &&
    reason === CUSTOMER_PO_CONFIRMED_APPROVAL_REASON ? CUSTOMER_PO_UNCONFIRMED_APPROVAL_REASON : reason;
  return stableStringify(
    includeApprovalReason
      ? {
          ...fingerprint,
          approvalReason,
        }
      : fingerprint,
  );
}

export function directOrderRequestHash(
  input: CreateDirectSalesOrderInput,
): string {
  return salesOrderOperationHash(directOrderRequestFingerprint(input));
}

function matchesLegacyRequest(
  existingHash: string,
  legacyRequestHash: string | undefined,
  savedApprovalReason: string | null | undefined,
  requestedApprovalReason: string | null | undefined,
): boolean {
  if (!legacyRequestHash || existingHash !== legacyRequestHash) return false;
  const savedReason = savedApprovalReason?.trim() || null;
  const requestedReason = requestedApprovalReason?.trim() || null;
  return savedReason !== null && savedReason === requestedReason;
}

/**
 * The advisory-lock key. Scoped to the customer and the canonical reference, so
 * two people entering the same customer document serialize against each other
 * while unrelated orders never wait.
 */
export function directOrderLockKey(
  tenantId: string,
  companyId: string,
  normalizedReference: string,
): string {
  return `sales-order-source:${tenantId}:${companyId}:${normalizedReference}`;
}

function isSerializationFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const dbError = error as {code?:string; meta?:{code?:string}};
  // Prisma reports serialization/deadlock from raw row-lock SQL as P2010.
  return dbError.code === 'P2034' || (dbError.code === 'P2010' &&
    (dbError.meta?.code === '40001' || dbError.meta?.code === '40P01'));
}

/** A P2002 is retryable only when PostgreSQL rejected the generated SO number. */
function isSalesOrderNumberCollision(error: unknown): boolean {
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    (error as { code?: unknown }).code !== 'P2002' ||
    !('meta' in error)
  ) {
    return false;
  }

  const target = (error as { meta?: { target?: unknown } }).meta?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 2 &&
      target.includes('tenantId') &&
      target.includes('orderNo')
    );
  }
  return (
    typeof target === 'string' &&
    (target.includes('sales_orders_tenantId_orderNo_key') ||
      target.includes('tenantId_orderNo'))
  );
}

/**
 * Serializable transactions abort on write conflicts rather than blocking, so a
 * concurrent attempt has to be retried rather than failed. A generated SO-number
 * unique collision is also retried, but no other P2002 is: the whole transaction
 * re-runs the idempotency and source-duplicate checks before any second insert.
 * Bounded at three: persistent contention is surfaced rather than hidden.
 */
export async function retryDirectOrderTransaction<T>(
  operation: () => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (
        (!isSerializationFailure(error) &&
          !isSalesOrderNumberCollision(error)) ||
        attempt === maxAttempts
      ) {
        throw error;
      }
    }
  }
  throw new Error('Unreachable transaction retry state');
}

export type DirectOrderAttempt =
  /** Same key, same request: return what the first attempt created. */
  | { kind: 'replay'; salesOrderId: string }
  /** Same key, different request: the caller reused a key by mistake. */
  | { kind: 'key_conflict' }
  /** A legacy order exists, but it has no saved request fingerprint to compare. */
  | { kind: 'duplicate'; salesOrderId: string; orderNo: string }
  /** The source already exists, with a known but different saved payload. */
  | { kind: 'source_conflict'; salesOrderId: string; orderNo: string }
  | { kind: 'create' };

export interface DirectOrderAttemptInput {
  requestHash: string;
  legacyRequestHash?: string;
  approvalReason?: string | null;
  existingOperation: {
    requestHash: string;
    salesOrderId: string | null;
    savedApprovalReason?: string | null;
  } | null;
  existingOrder: {
    id: string;
    orderNo: string;
    requestHash?: string | null;
    savedApprovalReason?: string | null;
  } | null;
}

/**
 * The whole decision in one place, so the database-backed path and the
 * in-memory path cannot answer differently.
 *
 * Order matters. The operation row is checked first: a retry of an attempt that
 * already succeeded must replay, even though the order it created will also
 * match the duplicate lookup. Checking duplicates first would turn every
 * successful retry into a refusal.
 */
export function classifyDirectOrderAttempt(
  input: DirectOrderAttemptInput,
): DirectOrderAttempt {
  const {
    existingOperation,
    existingOrder,
    requestHash,
    legacyRequestHash,
    approvalReason,
  } = input;

  if (existingOperation) {
    if (
      existingOperation.requestHash !== requestHash &&
      !matchesLegacyRequest(
        existingOperation.requestHash,
        legacyRequestHash,
        existingOperation.savedApprovalReason,
        approvalReason,
      )
    ) {
      return { kind: 'key_conflict' };
    }
    if (existingOperation.salesOrderId) {
      return { kind: 'replay', salesOrderId: existingOperation.salesOrderId };
    }
    // A recorded operation with no order behind it means the first attempt died
    // between writing the row and writing the order. Nothing was created, so
    // the retry may proceed rather than replaying a result that does not exist.
    return { kind: 'create' };
  }

  if (existingOrder) {
    if (existingOrder.requestHash === requestHash) {
      return { kind: 'replay', salesOrderId: existingOrder.id };
    }
    if (existingOrder.requestHash) {
      if (
        matchesLegacyRequest(
          existingOrder.requestHash,
          legacyRequestHash,
          existingOrder.savedApprovalReason,
          approvalReason,
        )
      ) {
        return { kind: 'replay', salesOrderId: existingOrder.id };
      }
      return {
        kind: 'source_conflict',
        salesOrderId: existingOrder.id,
        orderNo: existingOrder.orderNo,
      };
    }
    return {
      kind: 'duplicate',
      salesOrderId: existingOrder.id,
      orderNo: existingOrder.orderNo,
    };
  }

  return { kind: 'create' };
}
