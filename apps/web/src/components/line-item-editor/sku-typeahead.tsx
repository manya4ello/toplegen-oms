'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import type { ProductListItem } from '@/lib/domain';

/**
 * SKU typeahead picker for the LineItemEditor (FEAT-080).
 *
 * Brief §3.3 expects: debounce 150ms, 8-10 results, "Create new" footer.
 * Backed by `GET /products?q=...` (already in production).
 *
 * Component is unstyled-ish — it inherits from the cell editor input it
 * replaces. The wrapper positions a popover under the input. ↑/↓ navigates
 * the result list, Enter picks, Esc dismisses without picking.
 *
 * Selection bubbles up via `onPick(product)`; the host decides what to
 * write back into the row (typically `productId` + `productName` and a
 * pre-fill of unitCost / msrp).
 */

const DEBOUNCE_MS = 150;
const MAX_RESULTS = 10;

interface Props {
  /** The current input text — controlled by the parent. */
  value: string;
  onChange: (next: string) => void;
  /** Called when the user picks a result. */
  onPick: (product: ProductListItem) => void;
  /** Called when the user presses "Create new product …". */
  onCreateNew?: (query: string) => void;
  /** Called when the user dismisses (Esc / blur). */
  onDismiss?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
}

export function SkuTypeahead({
  value, onChange, onPick, onCreateNew, onDismiss, placeholder, autoFocus,
}: Props) {
  const trimmedQuery = value.trim();

  // Per-query result cache — keyed on the trimmed query so an empty input
  // automatically yields no popover without any reset effect. The most
  // recent fetch wins via a sequence number, so stale responses can't
  // poison newer queries.
  const [resultsByQuery, setResultsByQuery] = useState<Record<string, ProductListItem[]>>({});
  const [loadingForQuery, setLoadingForQuery] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  // One-way "don't show until next keystroke" flag — flipped by Esc, pick,
  // and click-outside. Resets whenever `value` changes via the effect below.
  const [dismissed, setDismissed] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const requestSeqRef = useRef(0);
  const lastValueRef = useRef(value);

  // Auto-undismiss on any new keystroke. Guarded so we only setState on
  // the transition.
  if (lastValueRef.current !== value) {
    lastValueRef.current = value;
    if (dismissed) setDismissed(false);
  }

  const results = resultsByQuery[trimmedQuery] ?? [];
  const loading = loadingForQuery === trimmedQuery;
  const open =
    !dismissed && trimmedQuery.length > 0 && (results.length > 0 || loading);

  /* ── debounced search ───────────────────────────────────────────────── */
  useEffect(() => {
    if (trimmedQuery.length < 1) return;
    if (resultsByQuery[trimmedQuery] !== undefined) return; // cached
    const seq = ++requestSeqRef.current;
    setLoadingForQuery(trimmedQuery);
    const handle = setTimeout(() => {
      const params = new URLSearchParams({ q: trimmedQuery, limit: String(MAX_RESULTS) });
      apiFetch<{ items: ProductListItem[] }>(`/products?${params.toString()}`)
        .then((res) => {
          if (seq !== requestSeqRef.current) return;
          setResultsByQuery((prev) => ({
            ...prev,
            [trimmedQuery]: res.items.slice(0, MAX_RESULTS),
          }));
          setHighlight(0);
        })
        .catch(() => {
          if (seq !== requestSeqRef.current) return;
          setResultsByQuery((prev) => ({ ...prev, [trimmedQuery]: [] }));
        })
        .finally(() => {
          if (seq === requestSeqRef.current) {
            setLoadingForQuery((current) => (current === trimmedQuery ? null : current));
          }
        });
    }, DEBOUNCE_MS);
    return () => clearTimeout(handle);
    // resultsByQuery dep is intentionally omitted — checking the cache here
    // would create a re-fetch loop on every cache write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trimmedQuery]);

  /* ── outside-click dismiss ──────────────────────────────────────────── */
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDismissed(true);
        onDismiss?.();
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, onDismiss]);

  const optionCount = useMemo(
    () => results.length + (onCreateNew && value.trim() ? 1 : 0),
    [results.length, onCreateNew, value],
  );

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => Math.min(optionCount - 1, h + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => Math.max(0, h - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlight < results.length) {
        const picked = results[highlight];
        if (picked) onPick(picked);
      } else if (onCreateNew && value.trim()) {
        onCreateNew(value.trim());
      }
      setDismissed(true);
    } else if (e.key === 'Escape') {
      setDismissed(true);
      onDismiss?.();
    }
  }

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%' }}>
      <input
        ref={inputRef}
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => { if (results.length > 0) setDismissed(false); }}
        placeholder={placeholder ?? 'Search SKU, code, brand…'}
        style={{
          width: '100%',
          height: '100%',
          border: 'none',
          outline: 'none',
          background: 'transparent',
          fontSize: 13,
          padding: 0,
          color: 'inherit',
          fontFamily: 'inherit',
        }}
      />
      {open && (results.length > 0 || (onCreateNew && value.trim())) && (
        <div
          role="listbox"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            insetInlineStart: 0,
            zIndex: 20,
            minWidth: 280,
            maxWidth: 480,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            borderRadius: 8,
            boxShadow: 'var(--shadow-1)',
            maxHeight: 320,
            overflowY: 'auto',
          }}
        >
          {loading && results.length === 0 && (
            <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text-3)' }}>
              Searching…
            </div>
          )}
          {results.map((p, idx) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={idx === highlight}
              onMouseEnter={() => setHighlight(idx)}
              onMouseDown={(e) => {
                // mousedown (not click) so the input doesn't lose focus + dismiss before we fire.
                e.preventDefault();
                onPick(p);
                setDismissed(true);
              }}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'start',
                padding: '8px 12px',
                border: 'none',
                background: idx === highlight ? 'var(--bg-active)' : 'transparent',
                cursor: 'pointer',
                fontSize: 12.5,
              }}
            >
              <div
                style={{
                  fontFamily: 'var(--font-plex-mono)',
                  fontSize: 11,
                  color: 'var(--text-3)',
                  display: 'flex',
                  gap: 6,
                }}
              >
                <span>{p.internalCode}</span>
                {p.manufacturerPartNumber && (
                  <span style={{ color: 'var(--text-4)' }}>· {p.manufacturerPartNumber}</span>
                )}
                {p.lifecycleStatus !== 'active' && (
                  <span
                    style={{
                      marginInlineStart: 'auto',
                      padding: '0 6px',
                      borderRadius: 99,
                      background: 'var(--bg-surface-2)',
                      color: 'var(--text-4)',
                      fontSize: 9.5,
                      textTransform: 'uppercase',
                      letterSpacing: 0.4,
                    }}
                  >
                    {p.lifecycleStatus}
                  </span>
                )}
              </div>
              <div style={{ color: 'var(--text-1)', marginTop: 2 }}>{p.defaultName}</div>
              {p.brand && (
                <div style={{ color: 'var(--text-3)', fontSize: 11, marginTop: 2 }}>{p.brand}</div>
              )}
            </button>
          ))}
          {onCreateNew && value.trim() && (
            <button
              type="button"
              role="option"
              aria-selected={highlight === results.length}
              onMouseEnter={() => setHighlight(results.length)}
              onMouseDown={(e) => {
                e.preventDefault();
                onCreateNew(value.trim());
                setDismissed(true);
              }}
              style={{
                display: 'block',
                width: '100%',
                textAlign: 'start',
                padding: '8px 12px',
                border: 'none',
                borderTop: '1px solid var(--border-1)',
                background: highlight === results.length ? 'var(--bg-active)' : 'transparent',
                cursor: 'pointer',
                fontSize: 12.5,
                color: 'var(--accent)',
              }}
            >
              + Create new product &ldquo;{value.trim()}&rdquo;
            </button>
          )}
        </div>
      )}
    </div>
  );
}
