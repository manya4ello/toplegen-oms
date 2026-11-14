import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { stableStringify } from '../common/idempotency.service';
import type {
  IntakeCanonicalEntity,
  IntakeJsonObject,
  IntakeMultipartSource,
  IntakeReconciliation,
  IntakeSourceDescriptor,
  ReviewedIntakeSource,
} from './external-intake.types';

export const INTAKE_PREVIEW_TTL_MS = 15 * 60_000;
export const INTAKE_LEASE_MS = 60_000;
export const INTAKE_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const INTAKE_HASH = /^[0-9a-f]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DESCRIPTOR_KEYS = new Set([
  'fileId',
  'fileName',
  'mimeType',
  'fileSize',
  'contentHash',
  'upstreamAttachmentId',
]);

export function intakeHash(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}
export function assertIntakeUuid(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== 'string' || !INTAKE_UUID.test(value))
    throw new BadRequestException(`${field} must be a UUID`);
}
export function assertIntakeIdentifier(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== 'string' || !IDENTIFIER.test(value))
    throw new BadRequestException(`${field} is not a valid bounded identifier`);
}
export function identifierList(
  input: unknown,
  field: string,
  limit = 2_000,
): string[] {
  if (!Array.isArray(input) || input.length > limit)
    throw new BadRequestException(`${field} exceeds its supported count`);
  for (const id of input) assertIntakeIdentifier(id, field);
  if (new Set(input).size !== input.length)
    throw new BadRequestException(`${field} contains duplicate identifiers`);
  return [...input] as string[];
}
export function jsonObject(input: unknown, field: string): IntakeJsonObject {
  // Reject lossy JSON (undefined/NaN/classes/cycles), rather than silently
  // changing the facts that were reviewed. Business parsing stays in adapters.
  const ancestors = new Set<object>();
  let values = 0;
  function check(value: unknown, depth: number): void {
    if (++values > 20_000 || depth > 24)
      throw new BadRequestException(`${field} is too large or deeply nested`);
    if (
      value === null ||
      typeof value === 'boolean' ||
      typeof value === 'string'
    )
      return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (
      typeof value !== 'object' ||
      !value ||
      ancestors.has(value) ||
      (!Array.isArray(value) &&
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null)
    )
      throw new BadRequestException(
        `${field} must contain lossless JSON values`,
      );
    ancestors.add(value);
    for (const child of Object.values(value)) check(child, depth + 1);
    ancestors.delete(value);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new BadRequestException(`${field} must be a JSON object`);
  check(input, 0);
  const encoded = JSON.stringify(input);
  if (Buffer.byteLength(encoded, 'utf8') > 2 * 1024 * 1024)
    throw new BadRequestException(`${field} exceeds 2 MiB`);
  return JSON.parse(encoded) as IntakeJsonObject;
}
export function normalizeReconciliation(
  input: IntakeReconciliation,
): IntakeReconciliation {
  if (!input || typeof input !== 'object')
    throw new BadRequestException('Reconciliation is required');
  const unmatchedLineIds = identifierList(
    input.unmatchedLineIds,
    'unmatchedLineIds',
  );
  if (
    !Array.isArray(input.blockingReasons) ||
    input.blockingReasons.length > 2_000 ||
    input.blockingReasons.some(
      (reason) =>
        typeof reason !== 'string' || !reason || reason.length > 1_000,
    )
  )
    throw new BadRequestException('Invalid reconciliation reasons');
  return {
    unmatchedLineIds,
    blockingReasons: [...input.blockingReasons],
    details: jsonObject(input.details, 'reconciliation.details'),
  };
}
export function normalizeSourceDescriptors(
  input: unknown,
): IntakeSourceDescriptor[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 10)
    throw new BadRequestException('Intake requires 1–10 original files');
  let total = 0;
  const result = input.map((source: unknown) => {
    if (
      !source ||
      typeof source !== 'object' ||
      Array.isArray(source) ||
      Object.keys(source).some((key) => !DESCRIPTOR_KEYS.has(key))
    )
      throw new BadRequestException('Invalid source descriptor fields');
    const file = source as IntakeSourceDescriptor;
    assertIntakeIdentifier(file.fileId, 'fileId');
    if (
      typeof file.fileName !== 'string' ||
      !file.fileName ||
      file.fileName.length > 255 ||
      /[\x00-\x1f/\\]/.test(file.fileName) ||
      file.fileName === '.' ||
      file.fileName === '..'
    )
      throw new BadRequestException('Invalid original filename');
    if (
      typeof file.mimeType !== 'string' ||
      file.mimeType.length > 200 ||
      /[\x00-\x1f\x7f]/.test(file.mimeType) ||
      (file.mimeType.trim() !== '' &&
        !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/.test(
          file.mimeType.trim(),
        ))
    )
      throw new BadRequestException('Invalid source MIME type');
    if (
      !Number.isSafeInteger(file.fileSize) ||
      file.fileSize < 1 ||
      file.fileSize > 25 * 1024 * 1024
    )
      throw new BadRequestException(
        'An original file must contain 1 byte–25 MiB',
      );
    if (
      typeof file.contentHash !== 'string' ||
      !INTAKE_HASH.test(file.contentHash)
    )
      throw new BadRequestException(
        'Source contentHash must be lowercase SHA-256',
      );
    if (file.upstreamAttachmentId !== undefined)
      assertIntakeUuid(file.upstreamAttachmentId, 'upstreamAttachmentId');
    total += file.fileSize;
    return {
      fileId: file.fileId,
      fileName: file.fileName,
      // Admission compares trimmed/case-normalized MIME; the reviewed original
      // retains its exact declaration, including the allowed empty fallback.
      mimeType: file.mimeType,
      fileSize: file.fileSize,
      contentHash: file.contentHash,
      ...(file.upstreamAttachmentId === undefined
        ? {}
        : { upstreamAttachmentId: file.upstreamAttachmentId }),
    };
  });
  if (total > 50 * 1024 * 1024)
    throw new BadRequestException('Original files exceed 50 MiB per intake');
  if (new Set(result.map((file) => file.fileId)).size !== result.length)
    throw new BadRequestException('Duplicate source fileId');
  const upstream = result.flatMap((file) =>
    file.upstreamAttachmentId ? [file.upstreamAttachmentId] : [],
  );
  if (new Set(upstream).size !== upstream.length)
    throw new BadRequestException('Duplicate upstream attachment');
  return result;
}
export function verifyMultipartSources(
  reviewed: ReviewedIntakeSource[],
  uploads: IntakeMultipartSource[],
): IntakeMultipartSource[] {
  const conflict = () =>
    new ConflictException({
      code: 'INTAKE_SOURCE_BYTES_CHANGED',
      message:
        'Reselect every original file with the exact reviewed bytes, filename, size and MIME type',
    });
  if (
    !Array.isArray(uploads) ||
    uploads.length !== reviewed.length ||
    new Set(uploads.map((source) => source?.fileId)).size !== uploads.length
  )
    throw conflict();
  return reviewed.map((descriptor) => {
    const source = uploads.find(
      (upload) => upload?.fileId === descriptor.fileId,
    );
    const file = source?.file;
    if (
      !file ||
      !Buffer.isBuffer(file.buffer) ||
      file.buffer.length !== descriptor.fileSize ||
      file.size !== file.buffer.length ||
      file.originalname !== descriptor.fileName ||
      file.mimetype !== descriptor.mimeType ||
      createHash('sha256').update(file.buffer).digest('hex') !==
        descriptor.contentHash
    )
      throw conflict();
    return source!;
  });
}
export function canonicalEntities(
  input: IntakeCanonicalEntity[],
): IntakeCanonicalEntity[] {
  if (!Array.isArray(input) || input.length > 100)
    throw new BadRequestException('Invalid canonical entity count');
  const result = input.map((entity) => {
    if (
      !entity ||
      typeof entity !== 'object' ||
      !['sales_order', 'purchase_order', 'shipment'].includes(entity.entityType)
    )
      throw new BadRequestException('Invalid canonical entity');
    assertIntakeIdentifier(entity.slot, 'canonical.slot');
    assertIntakeUuid(entity.entityId, 'canonical.entityId');
    if (entity.parentPurchaseOrderId !== undefined)
      assertIntakeUuid(
        entity.parentPurchaseOrderId,
        'canonical.parentPurchaseOrderId',
      );
    if (
      entity.externalReference !== undefined &&
      (typeof entity.externalReference !== 'string' ||
        !entity.externalReference ||
        entity.externalReference.length > 255)
    )
      throw new BadRequestException('Invalid canonical external reference');
    return {
      slot: entity.slot,
      entityType: entity.entityType,
      entityId: entity.entityId,
      ...(entity.externalReference === undefined
        ? {}
        : { externalReference: entity.externalReference }),
      ...(entity.parentPurchaseOrderId === undefined
        ? {}
        : { parentPurchaseOrderId: entity.parentPurchaseOrderId }),
    };
  });
  if (
    new Set(result.map((entity) => entity.slot)).size !== result.length ||
    new Set(result.map((entity) => `${entity.entityType}:${entity.entityId}`))
      .size !== result.length
  )
    throw new BadRequestException(
      'Duplicate canonical entity slot or identity',
    );
  return result;
}
