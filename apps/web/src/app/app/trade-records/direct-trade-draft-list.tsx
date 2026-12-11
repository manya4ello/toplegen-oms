"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale } from "@/components/providers";
import { draftCopy, type DirectTradeDraft } from "./direct-trade-draft";

type DraftPage = { items: DirectTradeDraft[]; total: number; nextOffset: number | null };

export function DirectTradeDraftList({ query }: { query: string }) {
  const { locale } = useLocale();
  const copy = draftCopy[locale];
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<DraftPage | null>(null);
  const [failed, setFailed] = useState(false);
  const limit = 25;
  useEffect(() => {
    const abort = new AbortController();
    setPage(null);
    setFailed(false);
    const params = new URLSearchParams({ q: query, offset: String(offset), limit: String(limit) });
    fetch(`/api/proxy/direct-trade-drafts?${params}`, { signal: abort.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error("drafts_unavailable");
        const data: DraftPage = await response.json();
        if (!abort.signal.aborted) setPage(data);
      })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [query, offset]);

  if (failed) return <p role="status" className="border-b border-border-1 p-3 text-sm">{copy.listFailed}</p>;
  if (!page?.total) return null;
  return (
    <section aria-label={copy.title} className="border-b border-border-1 px-3 py-2">
      <h2 className="text-sm font-semibold">{copy.title} ({page.total})</h2>
      <ul className="divide-y divide-border-1">
        {page.items.map(draft => (
          <li key={draft.id} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
            <Link href={`/app/trade-records/drafts/${draft.id}`} className="font-medium text-accent underline">{draft.recordNo}</Link>
            <span>{[draft.purchaseReference, draft.saleReference, draft.customerCompanyName, draft.supplierCompanyName].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
      {(offset > 0 || page.nextOffset != null) && (
        <div className="flex items-center gap-3 text-sm">
          <button type="button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>{copy.prev}</button>
          <span>{offset + 1}–{offset + page.items.length} {copy.range} {page.total}</span>
          <button type="button" disabled={page.nextOffset == null} onClick={() => setOffset(page.nextOffset ?? offset)}>{copy.next}</button>
        </div>
      )}
    </section>
  );
}
