import { BadRequestException } from '@nestjs/common';

export type ArtifactSourceKind = 'fiscal_document' | 'linked_document';
export interface ArtifactPrepareInput { attachmentId: string }
export interface ArtifactMutationInput {
  operationId: string;
  expectedRevision: number;
  sourceUpdatedAt: string;
  sourceFingerprint: string;
  confirmed: true;
}
export interface ArtifactPublishInput extends ArtifactMutationInput {
  attachmentId: string;
  attachmentHash: string;
  attachmentSize: number;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
function invalid(): never { throw new BadRequestException('Invalid document artifact request'); }
export function artifactId(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) invalid();
  return value.toLowerCase();
}
export function artifactKind(value: unknown): ArtifactSourceKind {
  if (value !== 'fiscal_document' && value !== 'linked_document') invalid();
  return value;
}
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !keys.includes(key)) || keys.some(key => !(key in record))) invalid();
  return record;
}
export function artifactPrepare(value: unknown): ArtifactPrepareInput {
  const data = object(value, ['attachmentId']);
  return { attachmentId: artifactId(data.attachmentId) };
}
export function artifactMutation(value: unknown, publish: true): ArtifactPublishInput;
export function artifactMutation(value: unknown, publish: false): ArtifactMutationInput;
export function artifactMutation(value: unknown, publish: boolean): ArtifactMutationInput | ArtifactPublishInput {
  const keys = ['operationId', 'expectedRevision', 'sourceUpdatedAt', 'sourceFingerprint', 'confirmed'];
  const data = object(value, publish ? [...keys, 'attachmentId', 'attachmentHash', 'attachmentSize'] : keys);
  if (data.confirmed !== true || !Number.isSafeInteger(data.expectedRevision) || (data.expectedRevision as number) < 0 ||
      typeof data.sourceUpdatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(data.sourceUpdatedAt) ||
      !Number.isFinite(Date.parse(data.sourceUpdatedAt)) || typeof data.sourceFingerprint !== 'string' || !HASH.test(data.sourceFingerprint)) invalid();
  const common: ArtifactMutationInput = { operationId: artifactId(data.operationId), expectedRevision: data.expectedRevision as number,
    sourceUpdatedAt: data.sourceUpdatedAt, sourceFingerprint: data.sourceFingerprint, confirmed: true };
  if (!publish) return common;
  if (typeof data.attachmentHash !== 'string' || !HASH.test(data.attachmentHash) || !Number.isSafeInteger(data.attachmentSize) || (data.attachmentSize as number) <= 0) invalid();
  return { ...common, attachmentId: artifactId(data.attachmentId), attachmentHash: data.attachmentHash, attachmentSize: data.attachmentSize as number };
}
