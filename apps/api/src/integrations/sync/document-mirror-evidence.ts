import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { icountFinancialState, providerBoolean } from '../icount/icount-document';

export const mirrorSelect = {
  id: true, externalId: true, docType: true, docNo: true, companyId: true, companyName: true,
  entityId: true, entityType: true, issuedAt: true, status: true, currencyCode: true, totalAmount: true, rawJson: true,
} as const;
export type MirrorDocument = Prisma.FiscalDocumentGetPayload<{ select: typeof mirrorSelect }>;

export function configurationRevision(id: string, encrypted: string) {
  return createHash('sha256').update(id).update('\0').update(encrypted).digest('hex');
}

export function reversalDocument(raw: Prisma.JsonValue): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const source = raw.sourceData ?? raw;
  return !!source && typeof source === 'object' && !Array.isArray(source) &&
    (providerBoolean(source.is_cancellation) === true || icountFinancialState(raw).cancelledDocument !== null);
}

// A date index lets reports validate just their selected window, including deletions,
// late documents and changed parties. Provider payloads stay in the fiscal mirror.
export function mirrorDays(rows: MirrorDocument[]): Record<string, string> {
  const days = new Map<string, string[]>();
  for (const row of rows) {
    const day = row.issuedAt.toISOString().slice(0, 10);
    const values = days.get(day) ?? [];
    values.push(JSON.stringify([row.id, row.externalId, row.docType, row.docNo, row.companyId, row.companyName,
      row.entityId, row.entityType, row.status, row.currencyCode, row.totalAmount.toFixed(), icountFinancialState(row.rawJson),
      reversalDocument(row.rawJson)]));
    days.set(day, values);
  }
  return Object.fromEntries([...days].map(([day, values]) =>
    [day, createHash('sha256').update(JSON.stringify(values.sort())).digest('hex')]));
}
