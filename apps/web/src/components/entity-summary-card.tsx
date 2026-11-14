'use client';

import { useEffect, useState } from 'react';

type EntityContextType =
  | 'salesOrder'
  | 'purchaseOrder'
  | 'rfq'
  | 'shipment'
  | 'company'
  | 'quotation'
  | 'claim';

interface Props {
  entityType: EntityContextType;
  entityId: string;
  lang?: string;
}

export function EntitySummaryCard({ entityType, entityId, lang = 'ru' }: Props) {
  const [summary, setSummary] = useState<string>('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!entityId) { setLoading(false); return; }

    let cancelled = false;

    fetch('/api/proxy/help/entity-summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ entityContext: { entityType, entityId }, lang }),
    })
      .then((r) => r.json() as Promise<{ summary: string }>)
      .then((data) => {
        if (!cancelled) setSummary(data.summary ?? '');
      })
      .catch(() => {
        // silently skip — summary is non-critical
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => { cancelled = true; };
  }, [entityType, entityId, lang]);

  if (!loading && !summary) return null;

  return (
    <div className="flex items-start gap-3 rounded-lg border border-amber-200/60 bg-amber-50/60 px-4 py-3 dark:border-amber-800/40 dark:bg-amber-900/10">
      <span className="mt-0.5 shrink-0 text-amber-500" aria-hidden>✦</span>
      {loading ? (
        <div className="flex-1 space-y-1.5 py-0.5">
          <div className="h-3 w-3/4 animate-pulse rounded bg-amber-200/80 dark:bg-amber-800/40" />
          <div className="h-3 w-1/2 animate-pulse rounded bg-amber-200/60 dark:bg-amber-800/30" />
        </div>
      ) : (
        <p className="flex-1 text-sm leading-6 text-amber-900 dark:text-amber-200">{summary}</p>
      )}
    </div>
  );
}
