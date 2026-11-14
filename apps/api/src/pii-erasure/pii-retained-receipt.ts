import { ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { stableStringify } from '../common/idempotency.service';

export const MINIMIZED_RECEIPT = 'retention-minimized/v1';
/** U6 acknowledges this exact snapshot only after durable external export. */
export function residualReplayDigest(row: { id: string; tenantId: string; jobId: string; policyVersion: string; selectionJson: unknown; sourcesJson: unknown; resultJson: unknown }): string {
  return createHash('sha256').update(stableStringify({ version: 'pii-replay-export/v1', id: row.id, tenantId: row.tenantId, jobId: row.jobId,
    policyVersion: row.policyVersion, selectionJson: row.selectionJson, sourcesJson: row.sourcesJson, resultJson: row.resultJson })).digest('hex');
}
export function isMinimized(value: unknown): boolean {
  return !!value && typeof value === 'object' && (value as { retention?: unknown }).retention === MINIMIZED_RECEIPT;
}
/** Only database-owned terminal receipts may bypass the input-selection parser. */
export function retainedSelection<T>(value: unknown, parse: (input: unknown) => T): T {
  return isMinimized(value) ? value as T : parse(value);
}
export function assertRetainedConfirmation(row: { previewDigest: string; state: string }, digest: unknown): void {
  if (row.previewDigest !== digest) throw new ConflictException('Preview does not match');
  if (row.state !== 'completed_with_exceptions') throw new ConflictException('Preview expired; prepare a new selection with a new key');
}
