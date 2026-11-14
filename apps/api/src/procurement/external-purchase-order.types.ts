import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  IntakeJsonObject,
  IntakeSourceDescriptor,
} from '../external-intake/external-intake.types';
import {
  assertIntakeIdentifier,
  assertIntakeUuid,
  intakeHash,
  jsonObject,
  normalizeSourceDescriptors,
} from '../external-intake/external-intake.validation';
import {
  normalizeSourceReference,
  parseSourceReference,
} from '../sales-orders/sales-order-source-reference';

export interface ExternalPurchaseOrderLine {
  lineId: string;
  productId: string | null;
  requestedText: string;
  quantity: string | number | null;
  uom: string | null;
  unitPrice: string | number | null;
  promisedDate?: string | null;
}
export interface ExternalPurchaseOrderInput {
  supplierCompanyId: string;
  sourceReference: string;
  sourceIssuedAt?: string | null;
  executionAssessment: 'issued' | 'historical' | 'unknown';
  currencyCode?: string | null;
  paymentTerms?: string | null;
  incoterm?: string | null;
  promisedDate?: string | null;
  declaredTotal?: string | number | null;
  assertions?: IntakeJsonObject;
  lines: ExternalPurchaseOrderLine[];
  files: IntakeSourceDescriptor[];
}
export interface NormalizedExternalPurchaseOrder extends ExternalPurchaseOrderInput {
  normalizedReference: string;
}

function date(value: unknown, name: string): void {
  if (value === undefined || value === null) return;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException(
      `${name} must be a literal calendar date or absent`,
    );
}
export function nativeDecimal(
  value: unknown,
  name: string,
  positive = false,
): Prisma.Decimal {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^-?\d+(\.\d+)?$/.test(String(value))
  )
    throw new ConflictException(`${name} requires an explicit decimal`);
  const number = new Prisma.Decimal(value);
  if (
    !number.isFinite() ||
    number.isNegative() ||
    (positive && number.isZero()) ||
    number.decimalPlaces() > 6 ||
    number.gte('1000000000000')
  )
    throw new ConflictException(
      `${name} is not representable as native Decimal(18,6)`,
    );
  return number;
}

// Two Decimal(18,6) operands need at most 36 significant digits; summing
// at most 1000 products needs at most 39. Never change Prisma's global context.
const ExactExternalDecimal = Prisma.Decimal.clone({ precision: 48 });
export function externalLineAmount(
  quantity: Prisma.Decimal.Value,
  unitPrice: Prisma.Decimal.Value,
): Prisma.Decimal {
  const exact = new ExactExternalDecimal(quantity.toString()).mul(
    unitPrice.toString(),
  );
  return nativeDecimal(exact.toFixed(), 'lineTotal');
}
export function externalOrderAmount(
  lines: ReadonlyArray<{
    quantity: Prisma.Decimal.Value;
    unitPrice: Prisma.Decimal.Value;
  }>,
): Prisma.Decimal {
  if (lines.length > 1000)
    throw new ConflictException(
      'External PO supports at most 1000 source lines',
    );
  const exact = lines.reduce(
    (sum, line) =>
      sum.add(externalLineAmount(line.quantity, line.unitPrice).toString()),
    new ExactExternalDecimal(0),
  );
  return nativeDecimal(exact.toFixed(), 'totalAmount');
}
export function normalizeExternalPurchaseOrder(
  raw: ExternalPurchaseOrderInput,
): NormalizedExternalPurchaseOrder {
  const source = jsonObject(raw, 'external purchase order');
  const allowed = [
    'supplierCompanyId',
    'sourceReference',
    'sourceIssuedAt',
    'executionAssessment',
    'currencyCode',
    'paymentTerms',
    'incoterm',
    'promisedDate',
    'declaredTotal',
    'assertions',
    'lines',
    'files',
  ];
  if (Object.keys(source).some((key) => !allowed.includes(key)))
    throw new BadRequestException('Unsupported source fact');
  assertIntakeUuid(raw.supplierCompanyId, 'supplierCompanyId');
  if (
    typeof raw.sourceReference !== 'string' ||
    !raw.sourceReference.trim() ||
    raw.sourceReference.length > 200
  )
    throw new BadRequestException('A literal sourceReference is required');
  if (!parseSourceReference(raw.sourceReference).ok)
    throw new BadRequestException('Invalid sourceReference');
  if (!['issued', 'historical', 'unknown'].includes(raw.executionAssessment))
    throw new BadRequestException(
      'executionAssessment must be issued, historical or unknown',
    );
  for (const field of ['sourceIssuedAt', 'promisedDate'] as const)
    date(raw[field], field);
  for (const field of ['currencyCode', 'paymentTerms', 'incoterm'] as const)
    if (
      raw[field] != null &&
      (typeof raw[field] !== 'string' || !raw[field]!.trim())
    )
      throw new BadRequestException(`${field} must be explicit text or absent`);
  if (raw.currencyCode != null && !/^[A-Z]{3}$/.test(raw.currencyCode))
    throw new ConflictException(
      'Currency must be an explicit native ISO code; it is not inferred',
    );
  if (raw.assertions !== undefined) jsonObject(raw.assertions, 'assertions');
  if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 1000)
    throw new BadRequestException('Source requires 1–1000 lines');
  const lineIds = new Set<string>();
  for (const line of raw.lines) {
    const obj = jsonObject(line, 'line');
    if (
      Object.keys(obj).some(
        (key) =>
          ![
            'lineId',
            'productId',
            'requestedText',
            'quantity',
            'uom',
            'unitPrice',
            'promisedDate',
          ].includes(key),
      )
    )
      throw new BadRequestException('Unsupported source line fact');
    assertIntakeIdentifier(line.lineId, 'lineId');
    if (lineIds.has(line.lineId))
      throw new BadRequestException('Duplicate lineId');
    lineIds.add(line.lineId);
    if (line.productId != null) assertIntakeUuid(line.productId, 'productId');
    if (typeof line.requestedText !== 'string' || !line.requestedText.trim())
      throw new BadRequestException(
        'Every source line requires its literal description',
      );
    date(line.promisedDate, 'line.promisedDate');
    if (line.uom != null && (typeof line.uom !== 'string' || !line.uom.trim()))
      throw new BadRequestException('uom must be explicit text or absent');
    if (line.quantity != null) nativeDecimal(line.quantity, 'quantity', true);
    if (line.unitPrice != null) nativeDecimal(line.unitPrice, 'unitPrice');
    if (raw.executionAssessment === 'issued') {
      if (!raw.currencyCode || !raw.sourceIssuedAt || !line.uom)
        throw new ConflictException(
          'Issued PO requires source date, currency and explicit line UOM',
        );
      const quantity = nativeDecimal(line.quantity, 'quantity', true);
      // Native workspace/confirmation quantities are numbers. Refuse a value
      // that those existing consumers would change on their decimal roundtrip.
      if (!new Prisma.Decimal(quantity.toNumber()).equals(quantity))
        throw new ConflictException(
          'Quantity is not exactly representable by native confirmation consumers',
        );
      externalLineAmount(quantity, nativeDecimal(line.unitPrice, 'unitPrice'));
    }
  }
  const files = normalizeSourceDescriptors(raw.files);
  const operativeTotal =
    raw.executionAssessment === 'issued'
      ? externalOrderAmount(
          raw.lines.map((line) => ({
            quantity: line.quantity!,
            unitPrice: line.unitPrice!,
          })),
        )
      : null;
  // Duplicate indistinguishable originals cannot be separate authoritative slots.
  const identities = files.map(({ fileId: _local, ...file }) =>
    intakeHash(file),
  );
  if (new Set(identities).size !== files.length)
    throw new BadRequestException('Duplicate original descriptor');
  if (raw.declaredTotal != null) {
    const declared = nativeDecimal(raw.declaredTotal, 'declaredTotal');
    if (raw.executionAssessment === 'issued') {
      if (!declared.equals(operativeTotal!))
        throw new ConflictException(
          'Declared operative total conflicts with native line amounts',
        );
    }
  }
  return {
    ...JSON.parse(JSON.stringify(raw)),
    files,
    normalizedReference: normalizeSourceReference(raw.sourceReference),
  };
}

/** Only preview-local IDs/order are excluded; all literal business facts survive. */
export function supplierSourceHash(
  input: NormalizedExternalPurchaseOrder,
  files: unknown[],
): string {
  const { files: _files, lines, ...facts } = input;
  return intakeHash({
    ...facts,
    lines: lines
      .map(({ lineId: _id, ...line }) => line)
      .sort((a, b) => intakeHash(a).localeCompare(intakeHash(b))),
    files: files
      .map((file) => {
        const {
          fileId: _id,
          storageIdentity: _key,
          ...descriptor
        } = file as Record<string, unknown>;
        return descriptor;
      })
      .sort((a, b) => intakeHash(a).localeCompare(intakeHash(b))),
  });
}
