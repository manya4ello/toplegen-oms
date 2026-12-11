import { BadRequestException } from '@nestjs/common';
import { parseString } from '@fast-csv/parse';
import { admitBoundedXlsx } from '../common/bounded-xlsx-admission';
import type { ColumnMapping } from './price-lists.types';

export const PRICE_LIST_IMPORT_LIMITS = {
  uploadBytes: 10 * 1024 * 1024,
  rows: 100_000,
  columns: 16_384,
  cells: 1_000_000,
  zipEntries: 2_000,
  expandedBytes: 100 * 1024 * 1024,
  expansionRatio: 100,
} as const;

/** Deterministic input refusal: persisted jobs must not retry these errors. */
export class PriceListImportAdmissionError extends BadRequestException {
  constructor(message: string) {
    super({ code: 'INVALID_PRICE_LIST_IMPORT', message });
  }
}

function invalid(message: string): never {
  throw new PriceListImportAdmissionError(message);
}

function columnNumber(value: string): number {
  const column = value.trim().toUpperCase();
  let number = 0;
  if (/^\d{1,5}$/.test(column)) number = Number(column);
  else if (/^[A-Z]{1,3}$/.test(column)) {
    for (const letter of column)
      number = number * 26 + letter.charCodeAt(0) - 64;
  }
  if (number < 1 || number > PRICE_LIST_IMPORT_LIMITS.columns) {
    invalid('Price-list column must be between A and XFD (1 and 16384)');
  }
  return number;
}

export function admitPriceListMapping(value: unknown): ColumnMapping {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalid('Price-list mapping must be an object');
  }
  const mapping = value as Record<string, unknown>;
  const columnKeys = [
    'supplierCode',
    'productName',
    'unitPrice',
    'moq',
    'leadTimeDays',
    'effectiveFromCol',
    'effectiveUntilCol',
  ];
  const keys = new Set([
    ...columnKeys,
    'currencyCode',
    'priceTiers',
    'headerRow',
    'dataStartRow',
  ]);
  if (Object.keys(mapping).some((key) => !keys.has(key)))
    invalid('Unknown price-list mapping field');
  for (const key of ['headerRow', 'dataStartRow']) {
    const row = mapping[key];
    if (
      typeof row !== 'number' ||
      !Number.isSafeInteger(row) ||
      row < 1 ||
      row > PRICE_LIST_IMPORT_LIMITS.rows
    ) {
      invalid(`${key} must be a positive safe integer no greater than 100000`);
    }
  }
  for (const key of columnKeys) {
    const column = mapping[key];
    if (column === null || column === undefined) continue;
    if (typeof column !== 'string')
      invalid(`${key} must be a column string or null`);
    columnNumber(column);
  }
  if (mapping.priceTiers !== undefined) {
    const spec = mapping.priceTiers as NonNullable<ColumnMapping['priceTiers']>;
    if (!spec || !['columns', 'rows'].includes(spec.layout) || !['all_units', 'graduated'].includes(spec.mode)) {
      invalid('Choose the supplier tier layout and pricing method');
    }
    if (!Array.isArray(spec.columns) || !spec.columns.length || spec.columns.length > 100 ||
        (spec.layout === 'rows' && spec.columns.length !== 1)) invalid('Invalid quantity and price column pairs');
    const used = new Set<number>();
    for (const pair of spec.columns) {
      if (!pair || typeof pair.quantity !== 'string' || typeof pair.price !== 'string') invalid('Map each quantity and price column');
      for (const col of [pair.quantity, pair.price]) {
        const index = columnNumber(col);
        if (used.has(index)) invalid('Each tier column must be distinct');
        used.add(index);
      }
    }
  }
  const currency = mapping.currencyCode;
  if (currency !== null && currency !== undefined) {
    if (typeof currency !== 'string' || !/^[A-Z]{1,3}$/i.test(currency)) {
      invalid(
        'currencyCode must be a one/two-letter column, a three-letter currency, or null',
      );
    }
    // Preserve the parser's special currency interpretation; USD is not a
    // column address. Do not normalize the saved mapping or original bytes.
    if (currency.length <= 2) columnNumber(currency);
  }
  return value as ColumnMapping;
}

export function parsePriceListMappingJson(value: unknown): ColumnMapping {
  if (typeof value !== 'string' || value.length > 8_192)
    invalid('Invalid mapping JSON');
  let mapping: unknown;
  try {
    mapping = JSON.parse(value);
  } catch {
    invalid('Invalid mapping JSON');
  }
  return admitPriceListMapping(mapping);
}

export function admitPriceListMetadata(
  file: Pick<Express.Multer.File, 'originalname' | 'mimetype'>,
): void {
  const name = file.originalname;
  const extension =
    typeof name === 'string'
      ? name.slice(name.lastIndexOf('.')).toLowerCase()
      : '';
  const mime =
    typeof file.mimetype === 'string' ? file.mimetype.trim().toLowerCase() : '';
  const allowed: Record<string, readonly string[]> = {
    '.xlsx': [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/zip',
      'application/x-zip-compressed',
    ],
    '.xls': ['application/vnd.ms-excel'],
    '.csv': [
      'text/csv',
      'application/csv',
      'text/plain',
      'application/vnd.ms-excel',
    ],
  };
  if (
    !allowed[extension] ||
    (mime !== '' &&
      mime !== 'application/octet-stream' &&
      !allowed[extension].includes(mime))
  ) {
    invalid(
      'File type must match extension and MIME. Accepted: .xlsx, .xls, .csv',
    );
  }
}

function detectCsvDelimiter(input: string): ',' | ';' | '\t' {
  const candidates = [',', ';', '\t'] as const;
  const counts = new Map<string, number>(
    candidates.map((candidate) => [candidate, 0]),
  );
  let quoted = false;
  let fieldStart = true;
  for (let index = 0; index < input.length; index += 1) {
    const character = input.charAt(index);
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') index += 1;
        else quoted = false;
      }
    } else if (character === '\n' || character === '\r') break;
    else if (counts.has(character)) {
      counts.set(character, (counts.get(character) ?? 0) + 1);
      fieldStart = true;
    } else if (fieldStart && character === '"') {
      quoted = true;
      fieldStart = false;
    } else if (!/\s/.test(character)) fieldStart = false;
  }
  return candidates.reduce((best, candidate) =>
    (counts.get(candidate) ?? 0) > (counts.get(best) ?? 0) ? candidate : best,
  );
}

function admitCsv(buffer: Buffer): Promise<string[][]> {
  const input = buffer.toString('utf8').replace(/^\uFEFF/, '');
  if (
    /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(input) ||
    /^(?:PK\x03\x04|%PDF-|\x89PNG|GIF8)/.test(input)
  ) {
    invalid('CSV must contain text, not a binary document');
  }
  const delimiter = detectCsvDelimiter(input);
  // fast-csv emits a record only after collecting all its fields. Count the
  // same separators first so one huge record never allocates an unbounded
  // native field array. Quoted separators/newlines and escaped quotes remain
  // data; malformed quoting is still handled by the existing CSV parser.
  let quoted = false;
  let fieldStart = true;
  let columns = 1;
  let rows = 0;
  let fields = 0;
  let recordStart = 0;
  const finishRecord = () => {
    rows += 1;
    fields += columns;
    if (
      rows > PRICE_LIST_IMPORT_LIMITS.rows ||
      columns > PRICE_LIST_IMPORT_LIMITS.columns ||
      fields > PRICE_LIST_IMPORT_LIMITS.cells
    )
      invalid('CSV exceeds row, column, or field limits');
    columns = 1;
  };
  for (let index = 0; index < input.length; index += 1) {
    const character = input.charAt(index);
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') index += 1;
        else quoted = false;
      }
    } else if (character === delimiter) {
      if (++columns > PRICE_LIST_IMPORT_LIMITS.columns)
        invalid('CSV column count exceeds limits');
      fieldStart = true;
    } else if (character === '\n' || character === '\r') {
      finishRecord();
      if (character === '\r' && input[index + 1] === '\n') index += 1;
      recordStart = index + 1;
      fieldStart = true;
    } else if (fieldStart && character === '"') {
      // fast-csv opens a quoted field only at its first non-space token.
      // An unquoted field such as x" keeps all following separators active.
      quoted = true;
      fieldStart = false;
    } else if (!/\s/.test(character)) fieldStart = false;
  }
  if (recordStart < input.length) finishRecord();
  return new Promise((resolve, reject) => {
    const records: string[][] = [];
    let fields = 0;
    const parser = parseString(input, {
      delimiter,
      headers: false,
      ignoreEmpty: false,
      trim: false,
    });
    parser.on('error', () =>
      reject(new PriceListImportAdmissionError('CSV cannot be parsed safely')),
    );
    parser.on('data', (record: string[]) => {
      fields += record.length;
      if (
        records.length >= PRICE_LIST_IMPORT_LIMITS.rows ||
        record.length > PRICE_LIST_IMPORT_LIMITS.columns ||
        fields > PRICE_LIST_IMPORT_LIMITS.cells
      ) {
        reject(
          new PriceListImportAdmissionError(
            'CSV exceeds row, column, or field limits',
          ),
        );
        parser.destroy();
        return;
      }
      records.push(record);
    });
    parser.on('end', () => resolve(records));
  });
}

/** Preflight never creates an ExcelJS graph. CSV returns its bounded records. */
export async function admitPriceListFile(
  buffer: Buffer,
  fileName: string,
): Promise<string[][] | null> {
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length === 0 ||
    buffer.length > PRICE_LIST_IMPORT_LIMITS.uploadBytes
  )
    invalid('Price-list upload must be present and no larger than 10 MiB');
  if (typeof fileName !== 'string') invalid('Price-list filename is required');
  if (/\.csv$/i.test(fileName)) return admitCsv(buffer);
  if (!/\.xlsx?$/i.test(fileName))
    invalid('Price-list file must be .xlsx, .xls, or .csv');
  // Historical .xls names containing XLSX bytes remain supported. Genuine
  // legacy CFB is not supported by the existing ExcelJS xlsx loader.
  await admitBoundedXlsx(buffer, PRICE_LIST_IMPORT_LIMITS, (message) =>
    new PriceListImportAdmissionError(message),
  );
  return null;
}
