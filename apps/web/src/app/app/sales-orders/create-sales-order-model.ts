export const DIRECT_SALES_ORDER_SOURCE_TYPES = [
  'contract',
  'repeat_order',
  'manual_commitment',
  'import',
] as const;

export type DirectSalesOrderSourceType =
  | 'contract'
  | 'repeat_order'
  | 'manual_commitment'
  | 'import';

export const DEFAULT_DIRECT_SALES_ORDER_SOURCE_TYPE: DirectSalesOrderSourceType =
  'manual_commitment';

export type ApprovalDecision = 'approved' | 'not_required';

export interface DirectSalesOrderFormState {
  companyId: string;
  companyName: string;
  responsibleUser: string;
  responsibleUserId: string;
  currencyCode: string;
  paymentTerms: string;
  incoterm: string;
  promisedDate: string;
  sourceType: DirectSalesOrderSourceType;
  sourceReference: string;
  approvalDecision: ApprovalDecision;
  approvalReason: string;
  notes: string;
}
export interface DirectSalesOrderLineState {
  productId?: string;
  productName?: string;
  requestedText: string;
  quantity: number;
  uom: string;
  unitPrice: string;
}

export type DirectSalesOrderValidationIssue =
  | 'company'
  | 'owner'
  | 'sourceReference'
  | 'approvalReason'
  | 'lines';

export interface DirectSalesOrderRequest {
  customerCompanyName: string;
  customerCompanyId: string;
  responsibleUser: string;
  responsibleUserId: string;
  currencyCode: string;
  paymentTerms: string;
  incoterm: string;
  promisedDate?: string;
  sourceType: DirectSalesOrderSourceType;
  sourceReference: string;
  approvalContext: {
    decision: ApprovalDecision;
    reason: string;
  };
  notes?: string;
  lines: Array<{
    productId?: string;
    productName?: string;
    requestedText: string;
    quantity: number;
    uom: string;
    unitPrice: number;
  }>;
}

export type BuildDirectSalesOrderRequestResult =
  | { ok: true; value: DirectSalesOrderRequest }
  | { ok: false; issue: DirectSalesOrderValidationIssue };

function parseUnitPrice(value: string): number {
  const parsed = Number.parseFloat(value.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function buildDirectSalesOrderRequest(
  form: DirectSalesOrderFormState,
  lines: DirectSalesOrderLineState[],
): BuildDirectSalesOrderRequestResult {
  if (!form.companyId || !form.companyName.trim()) {
    return { ok: false, issue: 'company' };
  }
  if (!form.responsibleUserId || !form.responsibleUser.trim()) {
    return { ok: false, issue: 'owner' };
  }
  if (!form.sourceReference.trim()) {
    return { ok: false, issue: 'sourceReference' };
  }
  if (!form.approvalReason.trim()) {
    return { ok: false, issue: 'approvalReason' };
  }

  const nonEmptyLines = lines.filter((line) => line.requestedText.trim());
  const invalidLine = nonEmptyLines.some((line) => {
    const price = parseUnitPrice(line.unitPrice);
    return (
      !Number.isFinite(line.quantity) ||
      line.quantity <= 0 ||
      !Number.isFinite(price) ||
      price <= 0
    );
  });
  if (nonEmptyLines.length === 0 || invalidLine) {
    return { ok: false, issue: 'lines' };
  }

  return {
    ok: true,
    value: {
      customerCompanyName: form.companyName.trim(),
      customerCompanyId: form.companyId,
      responsibleUser: form.responsibleUser.trim(),
      responsibleUserId: form.responsibleUserId,
      currencyCode: form.currencyCode.trim().toUpperCase(),
      paymentTerms: form.paymentTerms.trim(),
      incoterm: form.incoterm.trim(),
      ...(form.promisedDate ? { promisedDate: form.promisedDate } : {}),
      sourceType: form.sourceType,
      sourceReference: form.sourceReference.trim(),
      approvalContext: {
        decision: form.approvalDecision,
        reason: form.approvalReason.trim(),
      },
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
      lines: nonEmptyLines.map((line) => ({
        ...(line.productId ? { productId: line.productId } : {}),
        ...(line.productName ? { productName: line.productName } : {}),
        requestedText: line.requestedText.trim(),
        quantity: line.quantity,
        uom: line.uom.trim() || 'pcs',
        unitPrice: parseUnitPrice(line.unitPrice),
      })),
    },
  };
}

export interface DirectSalesOrderSubmission {
  key: string;
  requestSignature: string;
}

/**
 * One Idempotency-Key per submission attempt, reused across retries of the
 * same request and regenerated the moment the content actually changes
 * (BUG-205, plan U6). Mirrors `keepRetryOperationKey` in
 * supplier-sourcing-panel.tsx: keep the current key unless this is a new
 * attempt. "New" is decided by comparing the built request rather than an
 * imperative dirty flag set from every field's onChange — the request is
 * already the canonical shape of "what this attempt asks for", and comparing
 * it directly cannot miss an edit the way manually wiring a reset into each
 * of this form's ~20 fields could.
 */
export function resolveDirectSalesOrderIdempotencyKey(
  request: DirectSalesOrderRequest,
  previous: DirectSalesOrderSubmission | null,
  createKey: () => string,
): DirectSalesOrderSubmission {
  const requestSignature = JSON.stringify(request);
  if (previous && previous.requestSignature === requestSignature) {
    return previous;
  }
  return { key: createKey(), requestSignature };
}

export interface SalesOrderSourceDuplicate {
  salesOrderId: string;
  orderNo: string;
}

/** Extracts the canonical order from a successful idempotent replay. */
export function parseDirectSalesOrderReplay(
  body: unknown,
): SalesOrderSourceDuplicate | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (record.replayed !== true || !record.order || typeof record.order !== 'object') {
    return null;
  }
  const order = record.order as Record<string, unknown>;
  if (typeof order.id !== 'string' || !order.id) return null;
  if (typeof order.orderNo !== 'string' || !order.orderNo) return null;
  return { salesOrderId: order.id, orderNo: order.orderNo };
}

/** Replays resolve to the existing order; do not upload its source evidence again. */
export function shouldUploadDirectSalesOrderSourceDocument(
  replayed: boolean,
): boolean {
  return !replayed;
}

/**
 * The server refuses a second direct order for the same customer document
 * with 409 `{ code: 'SALES_ORDER_SOURCE_DUPLICATE' | 'SALES_ORDER_SOURCE_CONFLICT', salesOrderId, orderNo }`
 * (BUG-205). Anything else — a different status, a different code, or a body
 * missing either field — is a generic failure, not a duplicate: refuse rather
 * than offer to proceed, and never silently treat an unrecognized conflict as
 * a named existing order.
 */
export function parseSalesOrderSourceDuplicate(
  status: number,
  body: unknown,
): SalesOrderSourceDuplicate | null {
  if (status !== 409) return null;
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (
    record.code !== 'SALES_ORDER_SOURCE_DUPLICATE' &&
    record.code !== 'SALES_ORDER_SOURCE_CONFLICT'
  ) {
    return null;
  }
  if (typeof record.salesOrderId !== 'string' || !record.salesOrderId) {
    return null;
  }
  if (typeof record.orderNo !== 'string' || !record.orderNo) {
    return null;
  }
  return { salesOrderId: record.salesOrderId, orderNo: record.orderNo };
}
