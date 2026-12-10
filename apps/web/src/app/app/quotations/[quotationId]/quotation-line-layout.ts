import type { LineItemRow, LineItemRowType } from '@/components/line-item-editor';
import type { QuotationLayoutRow, QuotationLine } from '@/lib/domain';

export interface QuotationEditorRow extends LineItemRow {
  data: {
    lineId?: string;
    productId?: string;
    structuralId?: string;
    requestedText: string;
    productName: string | null;
    quantity: number | null;
    uom: string;
    unitPrice: string;
    lineTotal: string;
    requiresExplicitPrice?: boolean;
    marginBand: QuotationLine['marginBand'];
    marginPct: number | null;
  };
}

export type QuotationLineUpdateRow =
  | {
      type: 'product';
      lineId?: string;
      productId?: string;
      requestedText: string;
      quantity: number | null;
      uom: string;
      priceOverride?: { unitPrice: number; reason: string };
    }
  | { type: 'section' | 'note'; id?: string; text: string };

function productRow(line: QuotationLine, editable: boolean): QuotationEditorRow {
  return {
    id: line.id,
    type: 'product',
    readOnly: !editable,
    data: {
      lineId: line.id,
      ...(line.productId ? { productId: line.productId } : {}),
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: line.quantity,
      uom: line.uom,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      ...(line.requiresExplicitPrice && { requiresExplicitPrice: true }),
      marginBand: line.marginBand,
      marginPct: line.marginPct ?? null,
    },
  };
}

function structuralRow(
  row: Extract<QuotationLayoutRow, { type: 'section' | 'note' }>,
  editable: boolean,
): QuotationEditorRow {
  return {
    id: row.id,
    type: row.type,
    readOnly: !editable,
    data: {
      structuralId: row.id,
      requestedText: row.text,
      productName: null,
      quantity: 0,
      uom: '',
      unitPrice: '',
      lineTotal: '',
      marginBand: null,
      marginPct: null,
    },
  };
}

export function buildQuotationEditorRows(
  lines: QuotationLine[],
  layoutRows: QuotationLayoutRow[] | null | undefined,
  editable: boolean,
): QuotationEditorRow[] {
  const byId = new Map(lines.map((line) => [line.id, line]));
  if (layoutRows === null || layoutRows === undefined) {
    return lines.map((line) => productRow(line, editable));
  }

  return layoutRows.map((layout): QuotationEditorRow => {
    if (layout.type !== 'product') return structuralRow(layout, editable);
    const line = byId.get(layout.lineId);
    if (line) return productRow(line, editable);
    return {
      id: `missing:${layout.lineId}`,
      type: 'product',
      readOnly: true,
      validation: {
        tier: 'error',
        message: 'Referenced quotation line is unavailable',
      },
      data: {
        lineId: layout.lineId,
        requestedText: layout.lineId,
        productName: null,
        quantity: 0,
        uom: '',
        unitPrice: '',
        lineTotal: '',
        marginBand: null,
        marginPct: null,
      },
    };
  });
}

export function hasQuotationLayoutInvariantFailure(
  lines: QuotationLine[],
  layoutRows: QuotationLayoutRow[] | null | undefined,
): boolean {
  if (layoutRows === null || layoutRows === undefined) return false;
  const authoritativeIds = lines.map((line) => line.id);
  if (new Set(authoritativeIds).size !== authoritativeIds.length) return true;

  const productIds = layoutRows
    .filter((row): row is Extract<QuotationLayoutRow, { type: 'product' }> => row.type === 'product')
    .map((row) => row.lineId);
  if (productIds.length !== authoritativeIds.length) return true;
  if (new Set(productIds).size !== productIds.length) return true;
  if (productIds.some((lineId, index) => lineId !== authoritativeIds[index])) return true;

  const structuralIds = layoutRows
    .filter(
      (row): row is Extract<QuotationLayoutRow, { type: 'section' | 'note' }> =>
        row.type === 'section' || row.type === 'note',
    )
    .map((row) => row.id);
  return new Set(structuralIds).size !== structuralIds.length;
}

function clientId(): string {
  const suffix =
    typeof globalThis.crypto !== 'undefined' && 'randomUUID' in globalThis.crypto
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `client:${suffix}`;
}

export function createBlankQuotationRow(type: LineItemRowType): QuotationEditorRow {
  return {
    id: clientId(),
    type,
    data: {
      requestedText: '',
      productName: null,
      quantity: type === 'product' ? 1 : 0,
      uom: type === 'product' ? 'pcs' : '',
      unitPrice: '',
      lineTotal: '',
      marginBand: null,
      marginPct: null,
    },
  };
}

function persistedId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('client:')
    ? value
    : undefined;
}

export function serializeQuotationRows(
  rows: QuotationEditorRow[],
): QuotationLineUpdateRow[] {
  return rows.map((row): QuotationLineUpdateRow => {
    if (row.type === 'section' || row.type === 'note') {
      const id = persistedId(row.data.structuralId);
      return {
        type: row.type,
        ...(id ? { id } : {}),
        text: String(row.data.requestedText ?? '').trim(),
      };
    }

    const lineId = persistedId(row.data.lineId);
    const productId = persistedId(row.data.productId);
    return {
      type: 'product',
      ...(lineId ? { lineId } : {}),
      ...(productId ? { productId } : {}),
      requestedText: String(row.data.requestedText ?? '').trim(),
      quantity: row.data.quantity,
      uom: String(row.data.uom ?? '').trim(),
    };
  });
}

function parseMoney(input: unknown): { currency: string; amount: number } {
  if (typeof input !== 'string') return { currency: '', amount: 0 };
  const match = /^([A-Z]{3})\s+([0-9.,-]+)$/.exec(input.trim());
  if (!match) return { currency: '', amount: 0 };
  const amount = Number.parseFloat(match[2]!.replace(/,/g, ''));
  return {
    currency: match[1]!,
    amount: Number.isFinite(amount) ? amount : 0,
  };
}

export function summarizeQuotationProductRows(rows: QuotationEditorRow[]): {
  currency: string;
  amount: number;
  count: number;
} {
  let currency = '';
  let amount = 0;
  let count = 0;
  for (const row of rows) {
    if (row.type !== 'product') continue;
    const parsed = parseMoney(row.data.lineTotal);
    if (!currency && parsed.currency) currency = parsed.currency;
    amount += parsed.amount;
    count += 1;
  }
  return { currency, amount, count };
}

export type QuotationRowValidationCode =
  | 'product_required'
  | 'item_required'
  | 'quantity_invalid'
  | 'uom_required'
  | 'missing_reference';

export function validateQuotationEditorRows(
  rows: QuotationEditorRow[],
): QuotationRowValidationCode | null {
  if (!rows.some((row) => row.type === 'product')) return 'product_required';
  for (const row of rows) {
    if (row.validation?.tier === 'error' || row.id.startsWith('missing:')) {
      return 'missing_reference';
    }
    if (!String(row.data.requestedText ?? '').trim()) return 'item_required';
    if (row.type !== 'product') continue;
    if (row.data.quantity !== null && (
      typeof row.data.quantity !== 'number' ||
      !Number.isFinite(row.data.quantity) ||
      row.data.quantity <= 0
    )) {
      return 'quantity_invalid';
    }
    if (!String(row.data.uom ?? '').trim()) return 'uom_required';
  }
  return null;
}
