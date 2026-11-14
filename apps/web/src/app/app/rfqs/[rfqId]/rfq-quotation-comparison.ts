type RfqLineRef = { id: string };
type QuotationLineRef = { id: string; rfqLineId?: string | null };

export interface RfqQuotationLineComparison {
  rfqLineId: string;
  quotationLineIds: string[];
  coverage: 'quoted_in_revision' | 'not_in_revision' | 'unknown';
}

/**
 * Compare only durable line lineage. Old revisions have no `rfqLineId`; their
 * text or product may resemble the request, but neither is proof of identity.
 */
export function compareRfqQuotationLines(
  rfqLines: readonly RfqLineRef[],
  quotationLines: readonly QuotationLineRef[],
): RfqQuotationLineComparison[] {
  const rfqIds = new Set(rfqLines.map((line) => line.id));
  const lineageComplete = quotationLines.length > 0 && quotationLines.every(
    (line) => typeof line.rfqLineId === 'string' && rfqIds.has(line.rfqLineId),
  );
  const quotationLineIdsByRfq = new Map<string, string[]>();
  for (const line of quotationLines) {
    if (!line.rfqLineId || !rfqIds.has(line.rfqLineId)) continue;
    const ids = quotationLineIdsByRfq.get(line.rfqLineId) ?? [];
    ids.push(line.id);
    quotationLineIdsByRfq.set(line.rfqLineId, ids);
  }

  return rfqLines.map((line) => {
    const quotationLineIds = quotationLineIdsByRfq.get(line.id) ?? [];
    return {
      rfqLineId: line.id,
      quotationLineIds,
      coverage: quotationLineIds.length > 0
        ? 'quoted_in_revision'
        : lineageComplete
          ? 'not_in_revision'
          : 'unknown',
    };
  });
}
