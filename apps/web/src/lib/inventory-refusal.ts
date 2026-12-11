import type { Locale } from './i18n';

/**
 * BUG-228 contract item 6: the API throws `{ code, message, ...fields }` the
 * same way `DIRECT_TRADE_INVOICE_DUPLICATE` is thrown, and the web reads it
 * the same way `parseSalesOrderSourceDuplicate`
 * (apps/web/src/app/app/sales-orders/create-sales-order-model.ts) reads
 * `code` — never assumed, always checked field by field.
 */
export type InventoryRefusalCode =
  | 'DIRECT_TRADE_NOT_CURRENT'
  | 'INVENTORY_IDENTITY_REQUIRED'
  | 'INVENTORY_SERIAL_SINGLE_UNIT'
  | 'INVENTORY_SERIAL_ALREADY_HELD'
  | 'INVENTORY_IDENTITY_NOT_ON_LINE'
  | 'INVENTORY_IDENTITY_INSUFFICIENT'
  | 'PRODUCT_TRACKING_LOCKED_BY_STOCK';

const KNOWN_CODES: ReadonlySet<string> = new Set<InventoryRefusalCode>([
  'DIRECT_TRADE_NOT_CURRENT',
  'INVENTORY_IDENTITY_REQUIRED',
  'INVENTORY_SERIAL_SINGLE_UNIT',
  'INVENTORY_SERIAL_ALREADY_HELD',
  'INVENTORY_IDENTITY_NOT_ON_LINE',
  'INVENTORY_IDENTITY_INSUFFICIENT',
  'PRODUCT_TRACKING_LOCKED_BY_STOCK',
]);

export interface InventoryRefusalBody {
  code?: string;
  message?: string;
  missing?: Array<'serialNumber' | 'batchNumber'>;
  serialNumber?: string;
  available?: number;
}

function isKnownCode(code: string | undefined): code is InventoryRefusalCode {
  return typeof code === 'string' && KNOWN_CODES.has(code);
}

/**
 * A response body is never trusted to be the shape the contract promises —
 * only what survives these checks is used. Anything a future code adds is
 * simply not read; `describeInventoryRefusal` falls back to `message` for it.
 */
export function parseInventoryRefusalBody(body: unknown): InventoryRefusalBody | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const parsed: InventoryRefusalBody = {};
  if (typeof record.code === 'string') parsed.code = record.code;
  if (typeof record.message === 'string') parsed.message = record.message;
  if (Array.isArray(record.missing)) {
    const missing = record.missing.filter(
      (item): item is 'serialNumber' | 'batchNumber' => item === 'serialNumber' || item === 'batchNumber',
    );
    if (missing.length > 0) parsed.missing = missing;
  }
  if (typeof record.serialNumber === 'string') parsed.serialNumber = record.serialNumber;
  if (typeof record.available === 'number') parsed.available = record.available;
  return parsed;
}

/** «серийный номер» / «партию» / «серийный номер и партию» — in the order the contract lists `missing`. */
function missingTextRu(missing: InventoryRefusalBody['missing']): string {
  const serial = missing?.includes('serialNumber') ?? false;
  const batch = missing?.includes('batchNumber') ?? false;
  if (serial && batch) return 'серийный номер и партию';
  if (batch) return 'партию';
  return 'серийный номер';
}

function missingTextHe(missing: InventoryRefusalBody['missing']): string {
  const serial = missing?.includes('serialNumber') ?? false;
  const batch = missing?.includes('batchNumber') ?? false;
  if (serial && batch) return 'מספר סידורי ואצווה';
  if (batch) return 'אצווה';
  return 'מספר סידורי';
}

const RU_TEMPLATES: { [K in InventoryRefusalCode]: (body: InventoryRefusalBody) => string } = {
  DIRECT_TRADE_NOT_CURRENT: () => 'Складское движение можно записать только по текущей сделке.',
  INVENTORY_IDENTITY_REQUIRED: (body) =>
    `Товар учитывается поштучно или по партиям — укажите ${missingTextRu(body.missing)}.`,
  INVENTORY_SERIAL_SINGLE_UNIT: () =>
    'Серийный номер обозначает одну единицу — количество должно быть 1.',
  INVENTORY_SERIAL_ALREADY_HELD: (body) =>
    `Серийный номер ${body.serialNumber ?? ''} уже числится на складе — одна единица не может прийти дважды.`,
  INVENTORY_IDENTITY_NOT_ON_LINE: (body) =>
    `По этой строке годных единиц с таким номером: ${body.available ?? 0}.`,
  INVENTORY_IDENTITY_INSUFFICIENT: (body) =>
    `На складе с таким номером только ${body.available ?? 0}.`,
  PRODUCT_TRACKING_LOCKED_BY_STOCK: () =>
    'Учёт по партиям и серийным номерам можно менять, только пока у товара нет остатка.',
};

const HE_TEMPLATES: { [K in InventoryRefusalCode]: (body: InventoryRefusalBody) => string } = {
  DIRECT_TRADE_NOT_CURRENT: () => 'ניתן לרשום תנועת מלאי רק לעסקה נוכחית.',
  INVENTORY_IDENTITY_REQUIRED: (body) =>
    `המוצר מנוהל לפי יחידות או לפי אצוות — יש לציין ${missingTextHe(body.missing)}.`,
  INVENTORY_SERIAL_SINGLE_UNIT: () =>
    'מספר סידורי מזהה יחידה אחת — הכמות חייבת להיות 1.',
  INVENTORY_SERIAL_ALREADY_HELD: (body) =>
    `המספר הסידורי ${body.serialNumber ?? ''} כבר נמצא במלאי — יחידה אחת לא יכולה להתקבל פעמיים.`,
  INVENTORY_IDENTITY_NOT_ON_LINE: (body) =>
    `בשורה זו הכמות התקינה במספר הזה: ${body.available ?? 0}.`,
  INVENTORY_IDENTITY_INSUFFICIENT: (body) =>
    `במלאי יש עם המספר הזה רק ${body.available ?? 0}.`,
  PRODUCT_TRACKING_LOCKED_BY_STOCK: () =>
    'ניתן לשנות מעקב לפי אצווה או מספר סידורי רק כאשר למוצר אין מלאי.',
};

/**
 * Body -> localized text (D5, D6, contract item 6).
 *
 * English keeps the server's own `message` verbatim: D5 says English refusal
 * text stays exactly as it is today, and existing API tests already match on
 * it — writing a second English copy here would only invite the two to drift.
 * ru/he build their own text, because the server never sends ru/he strings.
 *
 * A code this build does not recognise — older web against a newer API, or
 * simply a typo upstream — is not guessed at in any locale: it falls back to
 * `message`. No body at all (network failure, non-JSON response) falls back
 * to `fallbackMessage`, which callers source from their own page's dictionary
 * so this module stays free of component-specific copy.
 */
export function describeInventoryRefusal(
  body: unknown,
  locale: Locale,
  fallbackMessage: string,
): string {
  const parsed = parseInventoryRefusalBody(body);
  if (!parsed) return fallbackMessage;
  if (locale !== 'en' && isKnownCode(parsed.code)) {
    const templates = locale === 'ru' ? RU_TEMPLATES : HE_TEMPLATES;
    return templates[parsed.code](parsed);
  }
  return parsed.message ?? fallbackMessage;
}
