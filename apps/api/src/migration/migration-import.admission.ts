import { BadRequestException } from '@nestjs/common';
import { admitBoundedXlsx } from '../common/bounded-xlsx-admission';
import { assertFileTypeAllowed, type FileTypePolicy } from '../common/upload-safety';

export type MigrationImportEntity = 'companies' | 'products' | 'balances';
type ColumnMap = Record<string, string | null>;

export const MIGRATION_IMPORT_LIMITS = {
  uploadBytes: 10 * 1024 * 1024,
  rows: 100_000,
  columns: 16_384,
  cells: 200_000,
  zipEntries: 2_000,
  expandedBytes: 100 * 1024 * 1024,
  expansionRatio: 100,
} as const;

const XLSX_POLICY: FileTypePolicy = {
  extensions: ['.xlsx'],
  mimeTypes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  description: '.xlsx',
};

const MAPPING_FIELDS: Record<MigrationImportEntity, { keys: readonly string[]; required: readonly string[] }> = {
  companies: {
    keys: ['legalName', 'displayName', 'role', 'taxId', 'countryCode', 'city', 'managerName', 'notes'],
    required: ['legalName', 'role'],
  },
  products: {
    keys: ['internalCode', 'defaultName', 'brandName', 'manufacturerName', 'categoryName', 'baseUomCode', 'description'],
    required: ['defaultName', 'baseUomCode'],
  },
  balances: {
    keys: ['companyName', 'kind', 'referenceNo', 'currencyCode', 'amount', 'dueDate', 'notes'],
    // Missing reference/currency mappings retain the existing empty-reference
    // idempotency and ILS fallback. Admission does not change row semantics.
    required: ['companyName', 'kind', 'amount', 'dueDate'],
  },
};

function refusal(message: string): BadRequestException {
  return new BadRequestException({ code: 'INVALID_MIGRATION_IMPORT', message });
}

function invalid(message: string): never {
  throw refusal(message);
}

export function admitMigrationMapping(entity: MigrationImportEntity, value: unknown): ColumnMap {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    invalid('Migration mapping must be an object');
  const mapping = value as Record<string, unknown>;
  const fields = MAPPING_FIELDS[entity];
  if (Object.keys(mapping).some((key) => !fields.keys.includes(key)))
    invalid('Unknown migration mapping field');
  for (const key of fields.keys) {
    const column = mapping[key];
    const required = fields.required.includes(key);
    if (column === undefined || column === null) {
      if (required) invalid(`${key} requires a column mapping`);
      continue;
    }
    if (typeof column !== 'string') invalid(`${key} must be a column string or null`);
    const normalized = column.trim().toUpperCase();
    // Optional blank selectors have always meant an unmapped column.
    if (!normalized && !required) continue;
    let index = 0;
    if (/^\d+$/.test(normalized)) index = Number(normalized);
    else if (/^[A-Z]{1,3}$/.test(normalized)) {
      for (const letter of normalized) index = index * 26 + letter.charCodeAt(0) - 64;
    }
    if (!Number.isSafeInteger(index) || index < 1 || index > MIGRATION_IMPORT_LIMITS.columns)
      invalid(`${key} must be a column between A and XFD (1 and 16384)`);
  }
  return value as ColumnMap;
}

export function parseMigrationMappingJson(entity: MigrationImportEntity, value: unknown): ColumnMap {
  if (typeof value !== 'string' || value.length > 8_192) invalid('Invalid migration mapping JSON');
  let mapping: unknown;
  try { mapping = JSON.parse(value); } catch { invalid('Invalid migration mapping JSON'); }
  return admitMigrationMapping(entity, mapping);
}

export function admitMigrationMetadata(file: Express.Multer.File | undefined): void {
  if (!file || typeof file.originalname !== 'string' ||
    (file.mimetype !== undefined && typeof file.mimetype !== 'string'))
    invalid('An XLSX file is required');
  assertFileTypeAllowed(file, XLSX_POLICY);
}

export async function admitMigrationFile(buffer: Buffer): Promise<void> {
  await admitBoundedXlsx(buffer, MIGRATION_IMPORT_LIMITS, refusal);
}
