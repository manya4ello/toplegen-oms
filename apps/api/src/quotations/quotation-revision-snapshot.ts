import { createHash } from 'node:crypto';
import { stableStringify } from '../common/idempotency.service';
import type {
  QuotationLayoutRow,
  QuotationRevision,
} from './quotations.types';

export function quotationRevisionSnapshotHash(
  revision: QuotationRevision,
): string {
  const customerVisibleSnapshot = Object.fromEntries(
    Object.entries(revision).filter(
      ([key]) => key !== 'status' && key !== 'sentAt',
    ),
  );
  return createHash('sha256')
    .update(stableStringify(customerVisibleSnapshot), 'utf8')
    .digest('hex');
}

export function normalizedQuotationLayoutRows(
  revision: QuotationRevision,
): QuotationLayoutRow[] {
  const rows =
    revision.layoutRows === undefined
      ? revision.lines.map((line) => ({
          type: 'product' as const,
          lineId: line.id,
        }))
      : revision.layoutRows;
  return rows.map((row) => ({ ...row }));
}

export function quotationRevisionWorkspaceView(
  revision: QuotationRevision,
): QuotationRevision {
  return {
    ...revision,
    ...(revision.participants ? { participants: structuredClone(revision.participants) } : {}),
    lines: revision.lines.map((line) => ({ ...line })),
    ...(revision.notOfferedLines
      ? { notOfferedLines: revision.notOfferedLines.map((line) => ({ ...line })) }
      : {}),
    layoutRows: normalizedQuotationLayoutRows(revision),
  };
}
