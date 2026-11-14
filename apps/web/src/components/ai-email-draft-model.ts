export type DraftSource = { entityType: 'rfq' | 'quotation' | 'sales_order' | 'supplier_inquiry' | 'claim'; entityId: string; revisionId?: string; revisionNo?: number; revisionSnapshotHash?: string };
export type DraftResult = { subject: string; body: string; threadId: string; contextTruncated: boolean; estimatedCostUsd: number | null; source: DraftSource & { fingerprint: string } };
export function parseDraftResult(value: unknown, source: DraftSource): DraftResult | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const s = v.source as Record<string, unknown> | undefined;
  if (!s || s.entityType !== source.entityType || s.entityId !== source.entityId || typeof s.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(s.fingerprint)) return null;
  if (source.entityType === 'quotation' && (s.revisionId !== source.revisionId || s.revisionNo !== source.revisionNo || s.revisionSnapshotHash !== source.revisionSnapshotHash)) return null;
  if (typeof v.subject !== 'string' || !v.subject.trim() || v.subject.length > 300 || /[\r\n\x00-\x1f]/.test(v.subject) || typeof v.body !== 'string' || !v.body.trim() || v.body.length > 12000 || typeof v.threadId !== 'string' || !/^[a-f0-9-]{36}$/i.test(v.threadId) || typeof v.contextTruncated !== 'boolean') return null;
  if (v.estimatedCostUsd !== null && (typeof v.estimatedCostUsd !== 'number' || !Number.isFinite(v.estimatedCostUsd) || v.estimatedCostUsd < 0)) return null;
  return v as DraftResult;
}
