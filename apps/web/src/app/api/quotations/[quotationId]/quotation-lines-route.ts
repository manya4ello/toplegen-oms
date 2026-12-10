import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ApiError, apiFetch } from '@/lib/api';
import { SESSION_COOKIE_NAME } from '@/lib/session';

type RouteContext = { params: Promise<{ quotationId: string }> };

type ProductRow = {
  type: 'product';
  lineId?: string;
  productId?: string;
  requestedText: string;
  quantity: number | null;
  uom: string;
  priceOverride?: { unitPrice: number; reason: string };
};

type StructuralRow = {
  type: 'section' | 'note';
  id?: string;
  text: string;
};

type UpdateRow = ProductRow | StructuralRow;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_OPAQUE_ID = /^[a-zA-Z0-9._:-]{1,160}$/;
const MAX_ROWS = 1000;
const MAX_BODY_BYTES = 1024 * 1024;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HTML_ANGLE_BRACKETS = /[<>]/;

function safeOpaqueId(value: unknown): value is string {
  return typeof value === 'string' &&
    SAFE_OPAQUE_ID.test(value) &&
    !value.startsWith('client:') &&
    !value.startsWith('missing:');
}

function exactKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
}

function normalizedRow(value: unknown): UpdateRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.type === 'product') {
    if (!exactKeys(row, ['type', 'lineId', 'productId', 'requestedText', 'quantity', 'uom', 'priceOverride'])) {
      return null;
    }
    if (row.lineId !== undefined && !safeOpaqueId(row.lineId)) {
      return null;
    }
    if (row.productId !== undefined && (typeof row.productId !== 'string' || !UUID.test(row.productId))) {
      return null;
    }
    if (
      typeof row.requestedText !== 'string' ||
      row.requestedText.trim().length === 0 ||
      row.requestedText.trim().length > 2000 ||
      CONTROL_CHARS.test(row.requestedText) ||
      HTML_ANGLE_BRACKETS.test(row.requestedText) ||
      (row.quantity !== null && (
        typeof row.quantity !== 'number' ||
        !Number.isFinite(row.quantity) ||
        row.quantity <= 0 ||
        row.quantity > 1_000_000_000 ||
        Math.abs(row.quantity * 1_000_000 - Math.round(row.quantity * 1_000_000)) > 0.000001
      )) ||
      typeof row.uom !== 'string' ||
      row.uom.trim().length === 0 ||
      row.uom.trim().length > 32 ||
      CONTROL_CHARS.test(row.uom)
    ) {
      return null;
    }
    let priceOverride: ProductRow['priceOverride'];
    if (row.priceOverride !== undefined) {
      const override = row.priceOverride;
      if (!override || typeof override !== 'object' || Array.isArray(override)) return null;
      const input = override as Record<string, unknown>;
      if (!exactKeys(input, ['unitPrice', 'reason']) ||
        typeof input.unitPrice !== 'number' || !Number.isFinite(input.unitPrice) ||
        input.unitPrice <= 0 || input.unitPrice > 1_000_000_000 ||
        Number(input.unitPrice.toFixed(2)) !== input.unitPrice ||
        typeof input.reason !== 'string' || !input.reason.trim() ||
        input.reason.trim().length > 500 || CONTROL_CHARS.test(input.reason) ||
        HTML_ANGLE_BRACKETS.test(input.reason)) return null;
      priceOverride = { unitPrice: input.unitPrice, reason: input.reason.trim() };
    }
    return {
      type: 'product',
      ...(typeof row.lineId === 'string' ? { lineId: row.lineId } : {}),
      ...(typeof row.productId === 'string' ? { productId: row.productId } : {}),
      requestedText: row.requestedText.trim(),
      quantity: row.quantity,
      uom: row.uom.trim(),
      ...(priceOverride ? { priceOverride } : {}),
    };
  }

  if (row.type === 'section' || row.type === 'note') {
    if (!exactKeys(row, ['type', 'id', 'text'])) return null;
    if (row.id !== undefined && (typeof row.id !== 'string' || !UUID.test(row.id))) return null;
    if (
      typeof row.text !== 'string' ||
      row.text.trim().length === 0 ||
      row.text.trim().length > (row.type === 'section' ? 300 : 2000) ||
      CONTROL_CHARS.test(row.text) ||
      HTML_ANGLE_BRACKETS.test(row.text)
    ) {
      return null;
    }
    return {
      type: row.type,
      ...(typeof row.id === 'string' ? { id: row.id } : {}),
      text: row.text.trim(),
    };
  }
  return null;
}

export async function forwardQuotationLines(request: Request, context: RouteContext) {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });

  const { quotationId } = await context.params;
  if (!safeOpaqueId(quotationId)) {
    return NextResponse.json({ message: 'A valid quotation ID is required' }, { status: 400 });
  }

  const rawIdempotencyKey = request.headers.get('Idempotency-Key');
  const idempotencyKey = rawIdempotencyKey?.trim();
  if (
    !idempotencyKey ||
    idempotencyKey.length > 160 ||
    /[\r\n]/.test(rawIdempotencyKey ?? '')
  ) {
    return NextResponse.json(
      { message: 'A valid Idempotency-Key is required' },
      { status: 400 },
    );
  }

  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return NextResponse.json({ message: 'Quotation row payload is too large' }, { status: 413 });
  }
  const rawBody = await request.text().catch(() => '');
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return NextResponse.json({ message: 'Quotation row payload is too large' }, { status: 413 });
  }
  let body: unknown = null;
  try {
    body = JSON.parse(rawBody);
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ message: 'A valid row set is required' }, { status: 400 });
  }
  const record = body as Record<string, unknown>;
  if (
    !exactKeys(record, ['revisionId', 'revisionNo', 'baseSnapshotHash', 'rows']) ||
    typeof record.revisionId !== 'string' ||
    !safeOpaqueId(record.revisionId) ||
    !Number.isInteger(record.revisionNo) ||
    Number(record.revisionNo) < 1 ||
    typeof record.baseSnapshotHash !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(record.baseSnapshotHash) ||
    !Array.isArray(record.rows) ||
    record.rows.length > MAX_ROWS
  ) {
    return NextResponse.json({ message: 'A valid row set is required' }, { status: 400 });
  }
  const rows = record.rows.map(normalizedRow);
  if (rows.some((row) => row === null)) {
    return NextResponse.json({ message: 'One or more quotation rows are invalid' }, { status: 400 });
  }
  const normalizedRows = rows as UpdateRow[];
  if (!normalizedRows.some((row) => row.type === 'product')) {
    return NextResponse.json(
      { message: 'At least one product row is required' },
      { status: 400 },
    );
  }
  const lineIds = new Set<string>();
  const structuralIds = new Set<string>();
  for (const row of normalizedRows) {
    const id = row.type === 'product' ? row.lineId : row.id;
    if (!id) continue;
    const target = row.type === 'product' ? lineIds : structuralIds;
    if (target.has(id)) {
      return NextResponse.json(
        { message: 'Quotation row IDs must be unique' },
        { status: 400 },
      );
    }
    target.add(id);
  }

  try {
    const result = await apiFetch(`/quotations/${encodeURIComponent(quotationId)}/rows`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        revisionId: record.revisionId,
        revisionNo: record.revisionNo,
        baseSnapshotHash: record.baseSnapshotHash.toLowerCase(),
        rows: normalizedRows,
      }),
    });
    revalidatePath(`/app/quotations/${encodeURIComponent(quotationId)}`);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json(error.payload, { status: error.status });
    }
    return NextResponse.json(
      { message: 'Quotation line service is temporarily unavailable' },
      { status: 500 },
    );
  }
}
