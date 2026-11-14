/**
 * What an RFQ line means when the sender left something out (FEAT-139).
 *
 * The owner's rule: no quantity means one. That is how a person reads a request
 * that says "send me a price for this" without a number next to it.
 *
 * Absence and a wrong value are treated differently on purpose. An omitted
 * quantity gets the default, because omission has an obvious reading. A
 * quantity that is present but is not a positive number — `0`, `-5`, `"many"` —
 * is a statement we cannot act on, and turning it into 1 would be inventing
 * demand nobody asked for. That is refused, and the sender is told why.
 *
 * The unit is the same shape of problem with a worse history: `'pcs'` was
 * hard-coded independently in eight places across the API, the MCP package and
 * two web forms, with no single source of truth and no reference table behind
 * it. This is that source of truth now.
 */

/** Used when a request names no unit. */
export const DEFAULT_UOM_CODE = 'pcs';

/** Used when a request names no quantity. */
export const DEFAULT_LINE_QUANTITY = 1;

/** How long a free-text request line may be before it is refused. */
export const MAX_REQUESTED_TEXT_LENGTH = 2000;

export type RfqLineFieldResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

export function normalizeRfqLineQuantity(
  raw: unknown,
): RfqLineFieldResult<number> {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: DEFAULT_LINE_QUANTITY };
  }

  if (typeof raw !== 'number' && typeof raw !== 'string') {
    return { ok: false, reason: 'Quantity must be a number' };
  }
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(value)) {
    return { ok: false, reason: 'Quantity must be a number' };
  }
  if (value <= 0) {
    // Someone typed a number and meant something by it; we do not get to
    // decide it was one.
    return { ok: false, reason: 'Quantity must be greater than zero' };
  }
  // Match the append route and Decimal(18,4) storage: never let PostgreSQL
  // round accepted demand to zero or reject an overflow after validation.
  if (value > 1_000_000_000) {
    return { ok: false, reason: 'Quantity must not exceed 1000000000' };
  }
  if (value !== Math.round(value * 10_000) / 10_000) {
    return { ok: false, reason: 'Quantity must have at most 4 decimal places' };
  }
  return { ok: true, value };
}

export function normalizeRfqLineUom(raw: unknown): RfqLineFieldResult<string> {
  if (raw === undefined || raw === null) {
    return { ok: true, value: DEFAULT_UOM_CODE };
  }
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Unit of measure must be text' };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: DEFAULT_UOM_CODE };
  if (trimmed.length > 32) {
    return { ok: false, reason: 'Unit of measure is too long' };
  }
  return { ok: true, value: trimmed };
}

export function normalizeRfqLineText(raw: unknown): RfqLineFieldResult<string> {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'Requested text is required' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    // Nothing to price and nothing to ask a supplier: there is no default that
    // could stand in for what the customer wanted.
    return { ok: false, reason: 'Requested text is required' };
  }
  if (trimmed.length > MAX_REQUESTED_TEXT_LENGTH) {
    return { ok: false, reason: 'Requested text is too long' };
  }
  return { ok: true, value: trimmed };
}

export interface NormalizedRfqLine {
  requestedText: string;
  quantity: number;
  uomCode: string;
}

/**
 * Normalizes a whole submission, reporting the first thing wrong with it and
 * where. Callers turn the reason into their own error shape.
 */
export function normalizeRfqLines(
  raw: unknown,
  maxLines = 200,
): RfqLineFieldResult<NormalizedRfqLine[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, reason: 'At least one line is required' };
  }
  if (raw.length > maxLines) {
    return { ok: false, reason: `At most ${maxLines} lines are allowed` };
  }

  const lines: NormalizedRfqLine[] = [];
  for (const [index, entry] of raw.entries()) {
    const source = (entry ?? {}) as Record<string, unknown>;
    const text = normalizeRfqLineText(source.requestedText);
    if (!text.ok) return { ok: false, reason: `lines[${index}]: ${text.reason}` };

    const quantity = normalizeRfqLineQuantity(source.quantity);
    if (!quantity.ok) {
      return { ok: false, reason: `lines[${index}]: ${quantity.reason}` };
    }

    const uom = normalizeRfqLineUom(source.uomCode ?? source.uom);
    if (!uom.ok) return { ok: false, reason: `lines[${index}]: ${uom.reason}` };

    lines.push({
      requestedText: text.value,
      quantity: quantity.value,
      uomCode: uom.value,
    });
  }
  return { ok: true, value: lines };
}
