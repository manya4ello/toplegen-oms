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
import { nativeDecimal } from '../procurement/external-purchase-order.types';

export interface ExternalInboundLine {
  lineId: string;
  purchaseOrderId: string;
  /** Native normalized line ID for active; immutable PO source lineId for history. */
  sourceLineId: string;
  productId: string | null;
  requestedText: string;
  quantity: string | number | null;
  uom: string | null;
  unitPrice?: string | number | null;
}
export interface ExternalInboundInput {
  supplierCompanyId: string;
  sourceReference: string;
  executionAssessment: 'active' | 'historical' | 'unknown';
  sourceIssuedAt?: string | null;
  etaDate?: string | null;
  currencyCode?: string | null;
  declaredTotal?: string | number | null;
  paymentTerms?: string | null;
  incoterm?: string | null;
  trackingRef?: string | null;
  containerNo?: string | null;
  billOfLadingNo?: string | null;
  documentNumbers?: string[];
  assertions?: IntakeJsonObject;
  lines: ExternalInboundLine[];
  files: IntakeSourceDescriptor[];
}
export interface NormalizedExternalInbound extends ExternalInboundInput {
  normalizedReference: string;
}

export function normalizeExternalInbound(
  raw: ExternalInboundInput,
): NormalizedExternalInbound {
  const value = jsonObject(raw, 'external inbound');
  const keys = [
    'supplierCompanyId',
    'sourceReference',
    'executionAssessment',
    'sourceIssuedAt',
    'etaDate',
    'currencyCode',
    'declaredTotal',
    'paymentTerms',
    'incoterm',
    'trackingRef',
    'containerNo',
    'billOfLadingNo',
    'documentNumbers',
    'assertions',
    'lines',
    'files',
  ];
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new BadRequestException('Unsupported inbound fact');
  assertIntakeUuid(raw.supplierCompanyId, 'supplierCompanyId');
  if (
    typeof raw.sourceReference !== 'string' ||
    !raw.sourceReference.trim() ||
    raw.sourceReference.length > 200 ||
    !parseSourceReference(raw.sourceReference).ok
  )
    throw new BadRequestException(
      'Literal external shipment reference required',
    );
  if (!['active', 'historical', 'unknown'].includes(raw.executionAssessment))
    throw new BadRequestException(
      'Explicit inbound execution assessment required',
    );
  for (const key of ['sourceIssuedAt', 'etaDate'] as const) {
    const date = raw[key];
    if (
      date != null &&
      (typeof date !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date)
    )
      throw new BadRequestException(`${key} must be a literal date`);
  }
  for (const key of [
    'currencyCode',
    'paymentTerms',
    'incoterm',
    'trackingRef',
    'containerNo',
    'billOfLadingNo',
  ] as const)
    if (raw[key] != null && (typeof raw[key] !== 'string' || !raw[key]!.trim()))
      throw new BadRequestException(`${key} must be literal text or absent`);
  if (raw.currencyCode != null && !/^[A-Z]{3}$/.test(raw.currencyCode))
    throw new ConflictException('Explicit ISO currency required');
  if (raw.declaredTotal != null)
    nativeDecimal(raw.declaredTotal, 'declaredTotal');
  if (raw.assertions !== undefined) jsonObject(raw.assertions, 'assertions');
  if (
    raw.documentNumbers !== undefined &&
    (!Array.isArray(raw.documentNumbers) ||
      raw.documentNumbers.some(
        (number) => typeof number !== 'string' || !number.trim(),
      ))
  )
    throw new BadRequestException('Literal document numbers required');
  if (!Array.isArray(raw.lines) || !raw.lines.length || raw.lines.length > 1000)
    throw new BadRequestException('Select 1–1000 actual source lines');
  const local = new Set<string>();
  const native = new Set<string>();
  for (const line of raw.lines) {
    const object = jsonObject(line, 'line');
    if (
      Object.keys(object).some(
        (key) =>
          ![
            'lineId',
            'purchaseOrderId',
            'sourceLineId',
            'productId',
            'requestedText',
            'quantity',
            'uom',
            'unitPrice',
          ].includes(key),
      )
    )
      throw new BadRequestException('Unsupported inbound line fact');
    assertIntakeIdentifier(line.lineId, 'lineId');
    assertIntakeUuid(line.purchaseOrderId, 'purchaseOrderId');
    assertIntakeIdentifier(line.sourceLineId, 'sourceLineId');
    if (raw.executionAssessment === 'active')
      assertIntakeUuid(line.sourceLineId, 'sourceLineId');
    const identity = `${line.purchaseOrderId}:${line.sourceLineId}`;
    if (local.has(line.lineId) || native.has(identity))
      throw new BadRequestException('Duplicate source selection');
    local.add(line.lineId);
    native.add(identity);
    if (line.productId !== null) assertIntakeUuid(line.productId, 'productId');
    if (typeof line.requestedText !== 'string' || !line.requestedText.trim())
      throw new BadRequestException(
        'Every line requires its source description',
      );
    if (line.uom !== null && (typeof line.uom !== 'string' || !line.uom.trim()))
      throw new BadRequestException('Explicit UOM or null required');
    if (line.quantity !== null || raw.executionAssessment === 'active') {
      const quantity = nativeDecimal(line.quantity, 'quantity', true);
      if (
        raw.executionAssessment === 'active' &&
        !new Prisma.Decimal(quantity.toNumber()).equals(quantity)
      )
        throw new ConflictException(
          'Quantity cannot roundtrip through native movement',
        );
    }
    if (line.unitPrice != null) nativeDecimal(line.unitPrice, 'unitPrice');
  }
  const files = normalizeSourceDescriptors(raw.files);
  if (
    new Set(files.map(({ fileId: _id, ...file }) => intakeHash(file))).size !==
    files.length
  )
    throw new BadRequestException('Duplicate original descriptor');
  return {
    ...JSON.parse(JSON.stringify(raw)),
    files,
    normalizedReference: normalizeSourceReference(raw.sourceReference),
  };
}

/** Local IDs and ordering are presentation, while every business fact is binding. */
export function inboundSourceHash(
  input: NormalizedExternalInbound,
  files: unknown[],
): string {
  const { files: _files, lines, ...facts } = input;
  return intakeHash({
    ...facts,
    documentNumbers: facts.documentNumbers?.slice().sort() ?? null,
    lines: lines
      .map(({ lineId: _id, ...line }) => line)
      .sort((a, b) => intakeHash(a).localeCompare(intakeHash(b))),
    files: files
      .map((value) => {
        const {
          fileId: _id,
          storageIdentity: _key,
          ...file
        } = value as Record<string, unknown>;
        return file;
      })
      .sort((a, b) => intakeHash(a).localeCompare(intakeHash(b))),
  });
}
