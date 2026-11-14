import * as XLSX from 'xlsx';

export const MAX_QUOTATION_IMPORT_BYTES = 5 * 1024 * 1024;
export const MAX_QUOTATION_IMPORT_ROWS = 1000;
export const MAX_QUOTATION_IMPORT_COLUMNS = 50;
export const MAX_QUOTATION_IMPORT_CELL_CHARS = 2000;

type ImportField = 'requestedText' | 'productName' | 'quantity' | 'uom';

export interface QuotationImportIssue {
  field: ImportField;
  tier: 'error' | 'warning';
  message: string;
}

export interface QuotationImportRow {
  sourceRow: number;
  requestedText: string;
  productName: string | null;
  quantity: number;
  uom: string;
  valid: boolean;
  issues: QuotationImportIssue[];
}

export interface QuotationImportResult {
  headerRow: number | null;
  rows: QuotationImportRow[];
  summary: { valid: number; invalid: number; warnings: number };
}

export interface QuotationImportFile {
  name: string;
  size: number;
  arrayBuffer: () => Promise<ArrayBuffer>;
}

const ALIASES: Record<ImportField, Set<string>> = {
  requestedText: new Set([
    'item', 'requested item', 'description', 'position',
    'позиция', 'наименование', 'описание', 'запрос',
    'פריט', 'תיאור',
  ]),
  productName: new Set([
    'product', 'product name', 'matched product',
    'товар', 'продукт', 'наименование товара',
    'מוצר', 'שם מוצר',
  ]),
  quantity: new Set([
    'qty', 'quantity', 'amount',
    'количество', 'кол во', 'колво',
    'כמות',
  ]),
  uom: new Set([
    'uom', 'unit', 'unit of measure',
    'ед изм', 'единица', 'единица измерения',
    'יחידת מידה', 'יחידה',
  ]),
};

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase()
    .replace(/[._/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function headerMapping(row: string[]): Partial<Record<ImportField, number>> {
  const mapping: Partial<Record<ImportField, number>> = {};
  row.forEach((cell, index) => {
    const normalized = normalizeHeader(cell);
    for (const field of Object.keys(ALIASES) as ImportField[]) {
      if (mapping[field] === undefined && ALIASES[field].has(normalized)) {
        mapping[field] = index;
      }
    }
  });
  return mapping;
}

function isHeader(mapping: Partial<Record<ImportField, number>>): boolean {
  const matches = Object.keys(mapping).length;
  return mapping.requestedText !== undefined && matches >= 2;
}

function assertMatrixLimits(matrix: string[][]): void {
  if (matrix.length > MAX_QUOTATION_IMPORT_ROWS + 10) {
    throw new Error(`Import row limit is ${MAX_QUOTATION_IMPORT_ROWS}`);
  }
  for (const row of matrix) {
    if (row.length > MAX_QUOTATION_IMPORT_COLUMNS) {
      throw new Error(`Import column limit is ${MAX_QUOTATION_IMPORT_COLUMNS}`);
    }
    if (row.some((cell) => cell.length > MAX_QUOTATION_IMPORT_CELL_CHARS)) {
      throw new Error(`Import cell limit is ${MAX_QUOTATION_IMPORT_CELL_CHARS} characters`);
    }
  }
}

function parseQuantityValue(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  // Text quantities use one unambiguous interchange format. Thousands
  // separators and locale commas are rejected instead of guessed.
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseQuotationImportMatrix(
  input: unknown[][],
  rawInput: unknown[][] = input,
): QuotationImportResult {
  const matrix = input.map((row) => row.map((cell) => String(cell ?? '').trim()));
  assertMatrixLimits(matrix);

  let headerIndex: number | null = null;
  let mapping: Partial<Record<ImportField, number>> = {};
  const headerSearchEnd = Math.min(matrix.length, 10);
  for (let index = 0; index < headerSearchEnd; index += 1) {
    const candidate = headerMapping(matrix[index] ?? []);
    if (isHeader(candidate)) {
      headerIndex = index;
      mapping = candidate;
      break;
    }
  }

  if (headerIndex === null) {
    mapping = { requestedText: 0, productName: 1, quantity: 2, uom: 3 };
  }

  const firstDataRow = headerIndex === null ? 0 : headerIndex + 1;
  const rows: QuotationImportRow[] = [];
  for (let index = firstDataRow; index < matrix.length; index += 1) {
    const source = matrix[index] ?? [];
    const rawSource = rawInput[index] ?? [];
    if (source.every((cell) => cell.length === 0)) continue;
    if (rows.length >= MAX_QUOTATION_IMPORT_ROWS) {
      throw new Error(`Import row limit is ${MAX_QUOTATION_IMPORT_ROWS}`);
    }

    const value = (field: ImportField) => {
      const column = mapping[field];
      return column === undefined ? '' : source[column] ?? '';
    };
    const requestedText = value('requestedText');
    const productName = value('productName') || null;
    const quantityColumn = mapping.quantity;
    const rawQuantity = quantityColumn === undefined ? undefined : rawSource[quantityColumn];
    const parsedQuantity = parseQuantityValue(rawQuantity);
    const rawUom = value('uom');
    const issues: QuotationImportIssue[] = [];
    if (!requestedText) {
      issues.push({ field: 'requestedText', tier: 'error', message: 'Item is required' });
    }
    if (parsedQuantity === null || parsedQuantity <= 0) {
      issues.push({ field: 'quantity', tier: 'error', message: 'Quantity must be a positive number' });
    }
    if (!rawUom) {
      issues.push({ field: 'uom', tier: 'warning', message: 'Unit is blank; pcs will be used' });
    }
    rows.push({
      sourceRow: index + 1,
      requestedText,
      productName,
      quantity: parsedQuantity ?? 0,
      uom: rawUom || 'pcs',
      valid: !issues.some((issue) => issue.tier === 'error'),
      issues,
    });
  }

  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.valid) continue;
    const duplicateKey = [
      normalizeHeader(row.requestedText),
      normalizeHeader(row.productName ?? ''),
      String(row.quantity),
      normalizeHeader(row.uom),
    ].join('\u0000');
    if (seen.has(duplicateKey)) {
      row.issues.push({
        field: 'requestedText',
        tier: 'warning',
        message: 'Possible duplicate import row',
      });
    } else {
      seen.add(duplicateKey);
    }
  }

  if (rows.length === 0 || !rows.some((row) => row.valid)) {
    throw new Error('Import contains no valid quotation rows');
  }

  return {
    headerRow: headerIndex === null ? null : headerIndex + 1,
    rows,
    summary: {
      valid: rows.filter((row) => row.valid).length,
      invalid: rows.filter((row) => !row.valid).length,
      warnings: rows.reduce(
        (count, row) => count + row.issues.filter((issue) => issue.tier === 'warning').length,
        0,
      ),
    },
  };
}

export async function parseQuotationWorkbook(
  file: QuotationImportFile,
): Promise<QuotationImportResult> {
  if (!/\.xlsx?$/i.test(file.name)) {
    throw new Error('Only XLSX or XLS files are supported');
  }
  if (!Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_QUOTATION_IMPORT_BYTES) {
    throw new Error(`File size must be between 1 byte and ${MAX_QUOTATION_IMPORT_BYTES} bytes`);
  }

  const buffer = await file.arrayBuffer();
  if (buffer.byteLength > MAX_QUOTATION_IMPORT_BYTES) {
    throw new Error(`File size exceeds ${MAX_QUOTATION_IMPORT_BYTES} bytes`);
  }
  const workbook = XLSX.read(buffer, {
    type: 'array',
    cellDates: false,
    sheetRows: MAX_QUOTATION_IMPORT_ROWS + 11,
  });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) throw new Error('Workbook has no worksheets');
  const worksheet = workbook.Sheets[firstSheetName];
  if (!worksheet) throw new Error('The first worksheet is unavailable');

  for (const [address, cell] of Object.entries(worksheet)) {
    if (address.startsWith('!')) continue;
    if (cell && typeof cell === 'object' && 'f' in cell && typeof cell.f === 'string') {
      throw new Error(`Formula cells are not allowed (${address})`);
    }
  }

  const ref = (worksheet as XLSX.WorkSheet & { '!fullref'?: string })['!fullref']
    ?? worksheet['!ref'];
  if (ref) {
    const range = XLSX.utils.decode_range(ref);
    if (range.e.r - range.s.r + 1 > MAX_QUOTATION_IMPORT_ROWS + 10) {
      throw new Error(`Import row limit is ${MAX_QUOTATION_IMPORT_ROWS}`);
    }
    if (range.e.c - range.s.c + 1 > MAX_QUOTATION_IMPORT_COLUMNS) {
      throw new Error(`Import column limit is ${MAX_QUOTATION_IMPORT_COLUMNS}`);
    }
  }

  const displayMatrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    raw: false,
    defval: '',
    blankrows: false,
  });
  const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
    header: 1,
    raw: true,
    defval: '',
    blankrows: false,
  });
  return parseQuotationImportMatrix(displayMatrix, rawMatrix);
}
