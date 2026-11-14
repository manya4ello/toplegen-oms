import type { QuotationRevision } from '../quotations/quotations.types';

export interface PortalQuotationSource {
  requesterCompanyId: string | null;
  currentRevisionNo: number;
  revisionsJson: unknown;
  status: string;
}
const releasedStates = new Set(['sent', 'accepted', 'rejected', 'expired']);
export function portalQuotationRevision(source: PortalQuotationSource, companyId: string | null, revisionNo?: number): QuotationRevision | null {
  if (!companyId || !Array.isArray(source.revisionsJson)) return null;
  const revisions = source.revisionsJson as QuotationRevision[];
  const roleAware = revisions.some(revision => Boolean(revision.participants));
  const visible = revisions.filter(revision => {
    if (revisionNo !== undefined && revision.revisionNo !== revisionNo) return false;
    const released = Boolean(revision.sentAt) || releasedStates.has(revision.status);
    if (roleAware) return released && revision.participants?.quoteRecipient.companyId === companyId;
    return source.requesterCompanyId === companyId && releasedStates.has(source.status) && revision.revisionNo === source.currentRevisionNo;
  });
  return visible.sort((a, b) => b.revisionNo - a.revisionNo)[0] ?? null;
}
export function portalQuotationCanAct(source: PortalQuotationSource, companyId: string | null): boolean {
  return source.status === 'sent' && Boolean(portalQuotationRevision(source, companyId, source.currentRevisionNo));
}

export interface PortalRevisionRef { revisionId: string; revisionNo: number; revisionSnapshotHash: string }
