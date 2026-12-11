'use client';

import { DirectoryField } from '@/components/directory-field';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PriceTierReadout } from '../../upload/price-tier-mapping';
import { useLocale } from '@/components/providers';
import type { Dict } from '@/lib/i18n';
import type { PaginatedUnmatchedItems, UnmatchedItem } from '@/lib/domain';

const PAGE_LIMIT = 50;

type UnmatchedCopy = Dict['pages']['priceLists']['unmatched'];

function formatCopy(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replace(`{${key}}`, String(value)),
    template,
  );
}
function getCreateValidationError(
  copy: UnmatchedCopy,
  productName: string,
  sku: string,
  supplierCompanyId: string,
): string | null {
  if (!productName) return copy.nameRequired;
  if (!sku) return copy.skuRequired;
  if (!supplierCompanyId) return copy.supplierMissing;
  return null;
}

export default function UnmatchedItemsPage({
  params,
}: {
  params: Promise<{ importId: string }>;
}) {
  const { t } = useLocale();
  const copy = t.pages.priceLists.unmatched;
  const [importId, setImportId] = useState<string | null>(null);
  const [items, setItems] = useState<UnmatchedItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [supplierCompanyId, setSupplierCompanyId] = useState('');
  const [loading, setLoading] = useState(true);
  const [matchingId, setMatchingId] = useState<string | null>(null);
  const [headerError, setHeaderError] = useState<string | null>(null);
  const [productIdInputs, setProductIdInputs] = useState<Record<string, string>>({});
  const [matchErrors, setMatchErrors] = useState<Record<string, string>>({});
  const [itemMode, setItemMode] = useState<Record<string, 'existing' | 'create'>>({});
  const [newProductName, setNewProductName] = useState<Record<string, string>>({});
  const [newProductSku, setNewProductSku] = useState<Record<string, string>>({});
  const loadRequest = useRef<{ id: number; controller: AbortController } | null>(null);

  useEffect(() => {
    void params.then((value) => setImportId(value.importId));
  }, [params]);

  const loadPage = useCallback(async (targetOffset: number) => {
    if (!importId) return;
    loadRequest.current?.controller.abort();
    const request = {
      id: (loadRequest.current?.id ?? 0) + 1,
      controller: new AbortController(),
    };
    loadRequest.current = request;
    setLoading(true);
    setHeaderError(null);
    try {
      const query = new URLSearchParams({
        limit: String(PAGE_LIMIT),
        offset: String(targetOffset),
      });
      if (appliedQuery) query.set('q', appliedQuery);
      const response = await fetch(
        `/api/proxy/price-lists/unmatched/${importId}?${query.toString()}`,
        { signal: request.controller.signal },
      );
      if (!response.ok) throw new Error('Failed to load');
      const page = (await response.json()) as PaginatedUnmatchedItems;
      if (loadRequest.current?.id !== request.id) return;
      setItems(page.items);
      setTotal(page.total);
      setOffset(page.offset);
      setSupplierCompanyId(page.supplierCompanyId);
    } catch {
      if (
        request.controller.signal.aborted ||
        loadRequest.current?.id !== request.id
      ) return;
      setHeaderError(copy.loadError);
    } finally {
      if (loadRequest.current?.id === request.id) setLoading(false);
    }
  }, [appliedQuery, copy.loadError, importId]);

  useEffect(() => {
    void loadPage(0);
    return () => loadRequest.current?.controller.abort();
  }, [loadPage]);

  const refreshAfterMatch = async () => {
    const targetOffset = items.length === 1 && offset > 0
      ? Math.max(0, offset - PAGE_LIMIT)
      : offset;
    await loadPage(targetOffset);
  };

  const handleMatch = async (item: UnmatchedItem) => {
    const productId = productIdInputs[item.id]?.trim();
    if (!productId) {
      setMatchErrors((previous) => ({ ...previous, [item.id]: copy.productIdRequired }));
      return;
    }
    if (!supplierCompanyId) {
      setMatchErrors((previous) => ({ ...previous, [item.id]: copy.supplierMissing }));
      return;
    }

    setMatchingId(item.id);
    setMatchErrors((previous) => ({ ...previous, [item.id]: '' }));
    try {
      const response = await fetch('/api/proxy/price-lists/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          importId,
          unmatchedItemId: item.id,
          supplierCode: item.supplierCode,
          productId,
          supplierCompanyId,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? 'Match failed');
      }
      await refreshAfterMatch();
    } catch (error) {
      setMatchErrors((previous) => ({
        ...previous,
        [item.id]: error instanceof Error ? error.message : 'Unknown error',
      }));
    } finally {
      setMatchingId(null);
    }
  };

  const handleCreateAndMatch = async (item: UnmatchedItem) => {
    const productName = (newProductName[item.id] ?? item.productName).trim();
    const sku = (newProductSku[item.id] ?? item.supplierCode).trim();
    const validationError = getCreateValidationError(
      copy,
      productName,
      sku,
      supplierCompanyId,
    );
    if (validationError) {
      setMatchErrors((previous) => ({ ...previous, [item.id]: validationError }));
      return;
    }

    setMatchingId(item.id);
    setMatchErrors((previous) => ({ ...previous, [item.id]: '' }));
    try {
      const response = await fetch('/api/proxy/price-lists/create-and-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          importId,
          unmatchedItemId: item.id,
          supplierCode: item.supplierCode,
          supplierCompanyId,
          productName,
          sku,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? 'Create and match failed');
      }
      await refreshAfterMatch();
    } catch (error) {
      setMatchErrors((previous) => ({
        ...previous,
        [item.id]: error instanceof Error ? error.message : 'Unknown error',
      }));
    } finally {
      setMatchingId(null);
    }
  };

  const pageCount = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const currentPage = Math.floor(offset / PAGE_LIMIT) + 1;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + items.length, total);
  const mutationInProgress = matchingId !== null;

  return (
    <main className="min-h-screen px-4 py-6 sm:px-6" style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}>
      <section className="mx-auto max-w-5xl">
        <header className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-medium" style={{ color: 'var(--text-3)' }}>{copy.eyebrow}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-[-0.02em]">{copy.title}</h1>
            <p className="mt-1 max-w-[70ch] text-sm" style={{ color: 'var(--text-2)' }}>{copy.description}</p>
          </div>
          <Link
            href="/app/price-lists"
            className="inline-flex h-8 items-center justify-center rounded-md border px-3 text-[12.5px] font-medium focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}
          >
            {copy.back}
          </Link>
        </header>

        <section className="overflow-hidden rounded-lg border" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}>
          <div className="flex items-center justify-between border-b px-4 py-3" style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)' }}>
            <h2 className="text-sm font-semibold">{copy.itemsToLink}</h2>
            {!loading && <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--text-3)' }}>{formatCopy(copy.range, { from, to, total })}</span>}
          </div>

          <form
            className="flex flex-col gap-2 border-b px-4 py-3 sm:flex-row"
            style={{ borderColor: 'var(--border-1)' }}
            onSubmit={(event) => {
              event.preventDefault();
              setAppliedQuery(query.trim());
            }}
          >
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={copy.searchPlaceholder}
              className="h-8 min-w-0 flex-1 rounded-md border bg-[var(--bg-surface)] px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
              style={{ borderColor: 'var(--border-2)' }}
            />
            <div className="flex gap-2">
              <button type="submit" className="h-8 rounded-md bg-[var(--accent)] px-3 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)]">
                {copy.search}
              </button>
              {appliedQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setAppliedQuery('');
                  }}
                  className="h-8 rounded-md border px-3 text-[12.5px] font-medium focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}
                >
                  {copy.clearSearch}
                </button>
              )}
            </div>
          </form>

          {headerError ? (
            <div className="m-4 rounded-md border px-3 py-2 text-sm" style={{ background: 'var(--tone-critical-bg)', borderColor: 'var(--tone-critical-bd)', color: 'var(--tone-critical-fg)' }} role="alert">
              {headerError}
            </div>
          ) : loading ? (
            <div className="space-y-2 p-4" aria-label={copy.loading}>
              {[0, 1, 2].map((item) => <div key={item} className="h-20 animate-pulse rounded-md" style={{ background: 'var(--bg-active)' }} />)}
            </div>
          ) : items.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm" style={{ color: 'var(--text-2)' }}>{appliedQuery ? copy.noMatches : copy.allMatched}</p>
          ) : (
            <div>
              {items.map((item) => {
                const mode = itemMode[item.id] ?? 'existing';
                const isLinking = matchingId === item.id;
                return (
                  <article key={item.id} className="border-b px-4 py-4 last:border-b-0" style={{ borderColor: 'var(--border-1)' }}>
                    <div className="grid gap-3 sm:grid-cols-[minmax(120px,0.8fr)_minmax(220px,2fr)_minmax(110px,0.7fr)]">
                      <div><p className="text-[11px] font-semibold uppercase tracking-[0.025em]" style={{ color: 'var(--text-3)' }}>{copy.supplierCode}</p><p className="mt-1 font-mono text-sm" dir="ltr">{item.supplierCode}</p></div>
                      <div><p className="text-[11px] font-semibold uppercase tracking-[0.025em]" style={{ color: 'var(--text-3)' }}>{copy.productName}</p><p className="mt-1 truncate text-sm" title={item.productName}>{item.productName}</p></div>
                      <div><p className="text-[11px] font-semibold uppercase tracking-[0.025em]" style={{ color: 'var(--text-3)' }}>{copy.price}</p><p className="mt-1 font-mono text-sm tabular-nums" dir="ltr">{item.unitPrice.toFixed(2)} {item.currencyCode}</p></div>
                    </div>

                    {item.priceSchedule && <PriceTierReadout schedule={item.priceSchedule} currency={item.currencyCode} />}

                    <div className="mt-3 flex flex-wrap gap-1 rounded-md p-1" style={{ background: 'var(--bg-surface-2)' }}>
                      {(['existing', 'create'] as const).map((candidate) => (
                        <button
                          key={candidate}
                          type="button"
                          onClick={() => setItemMode((previous) => ({ ...previous, [item.id]: candidate }))}
                          className="h-7 rounded px-2.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
                          style={mode === candidate ? { background: 'var(--bg-surface)', color: 'var(--text-1)', boxShadow: 'var(--shadow-1)' } : { color: 'var(--text-2)' }}
                        >
                          {candidate === 'existing' ? copy.matchExisting : copy.createProduct}
                        </button>
                      ))}
                    </div>

                    {mode === 'existing' ? (
                      <div className="mt-3">
                        <label className="text-xs font-medium" htmlFor={`product-${item.id}`}>{copy.productId}</label>
                        <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                          <DirectoryField kind="product" value={productIdInputs[item.id] ?? ''} onChange={next => setProductIdInputs((previous) => ({ ...previous, [item.id]: next }))} inputId={`product-${item.id}`} />
                          <button type="button" onClick={() => void handleMatch(item)} disabled={isLinking} className="h-8 rounded-md bg-[var(--accent)] px-3 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-50">{isLinking ? copy.linking : copy.link}</button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 grid gap-3 sm:grid-cols-2">
                        <label className="text-xs font-medium">{copy.productName}<input value={newProductName[item.id] ?? item.productName} onChange={(event) => setNewProductName((previous) => ({ ...previous, [item.id]: event.target.value }))} className="mt-1 block h-8 w-full rounded-md border bg-[var(--bg-surface)] px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--accent-border)]" style={{ borderColor: 'var(--border-2)' }} /></label>
                        <label className="text-xs font-medium">{copy.sku}<input dir="ltr" value={newProductSku[item.id] ?? item.supplierCode} onChange={(event) => setNewProductSku((previous) => ({ ...previous, [item.id]: event.target.value }))} className="mt-1 block h-8 w-full rounded-md border bg-[var(--bg-surface)] px-3 text-sm outline-none focus:ring-2 focus:ring-[var(--accent-border)]" style={{ borderColor: 'var(--border-2)' }} /></label>
                        <button type="button" onClick={() => void handleCreateAndMatch(item)} disabled={isLinking} className="h-8 justify-self-start rounded-md bg-[var(--accent)] px-3 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-50 sm:col-span-2">{isLinking ? copy.creating : copy.createAndMatch}</button>
                      </div>
                    )}

                    {matchErrors[item.id] && <p className="mt-2 text-xs" style={{ color: 'var(--tone-critical-fg)' }} role="alert">{matchErrors[item.id]}</p>}
                  </article>
                );
              })}
            </div>
          )}

          {total > PAGE_LIMIT && (
            <nav className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3" style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)' }} aria-label="Pagination">
              <span className="text-xs tabular-nums" style={{ color: 'var(--text-3)' }}>{formatCopy(copy.page, { current: currentPage, total: pageCount })}</span>
              <div className="flex gap-2">
                <button type="button" disabled={loading || mutationInProgress || offset === 0} onClick={() => void loadPage(Math.max(0, offset - PAGE_LIMIT))} className="h-8 rounded-md border px-3 text-[12.5px] font-medium focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-40" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}>{copy.previous}</button>
                <button type="button" disabled={loading || mutationInProgress || offset + PAGE_LIMIT >= total} onClick={() => void loadPage(offset + PAGE_LIMIT)} className="h-8 rounded-md border px-3 text-[12.5px] font-medium focus:outline-none focus:ring-2 focus:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-40" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}>{copy.next}</button>
              </div>
            </nav>
          )}
        </section>
      </section>
    </main>
  );
}
