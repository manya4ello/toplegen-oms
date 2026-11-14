'use client';

import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '@/lib/api';
import { tsvToRows } from './tsv';
import type {
  PastePreviewColumn,
  PastePreviewLabels,
  PastePreviewValidation,
} from './types';

/**
 * Paste-from-Excel preview modal (FEAT-080 / Brief §3.3).
 *
 * Workflow:
 *   1. Caller invokes <PastePreview tsv={...} onApply={...} onCancel={...} />
 *   2. Component parses TSV, sends each row's first non-empty cell to
 *      /products/match-bulk for fuzzy matching
 *   3. User sees a banner like "Pasting 20 lines. 18 matched, 2 unresolved."
 *      and a per-row table with the matched product, score, and runner-ups
 *   4. User can override any row's match (pick a runner-up or unset)
 *      before clicking Apply
 *
 * The component is pure presentation + an apiFetch — it doesn't itself
 * mutate the editor's row state. The host wires the result into its
 * own commitRows() so paste lands as a single undo entry.
 */

interface MatchHit {
  id: string;
  internalCode: string;
  defaultName: string;
  score: number;
}

export interface PastePreviewMatchRow {
  query: string;
  best: MatchHit | null;
  runnersUp: MatchHit[];
}

export async function matchPasteQueries(
  queries: string[],
  fetchBatch: (batch: string[]) => Promise<{ items: PastePreviewMatchRow[] }>,
  batchSize = 500,
): Promise<PastePreviewMatchRow[]> {
  const collected: PastePreviewMatchRow[] = [];
  for (let offset = 0; offset < queries.length; offset += batchSize) {
    const batch = queries.slice(offset, offset + batchSize);
    const response = await fetchBatch(batch);
    if (!Array.isArray(response.items) || response.items.length !== batch.length) {
      throw new Error('Product matching returned an incomplete result');
    }
    collected.push(...response.items);
  }
  return collected;
}

export function resolvePasteMatch(
  matches: PastePreviewMatchRow[] | null,
  overrides: Record<number, MatchHit | null>,
  rowIndex: number,
): MatchHit | null {
  if (rowIndex in overrides) return overrides[rowIndex] ?? null;
  return matches?.[rowIndex]?.best ?? null;
}

export function countPasteMatches(
  matches: PastePreviewMatchRow[] | null,
  overrides: Record<number, MatchHit | null>,
): number {
  if (!matches) return 0;
  return matches.reduce(
    (count, _match, index) => count + (resolvePasteMatch(matches, overrides, index) ? 1 : 0),
    0,
  );
}

export interface PastePreviewResult {
  /** One entry per input row (preserves order). */
  rows: Array<{
    /** Raw cells from the TSV row in case the host wants other columns. */
    cells: string[];
    /** The product the user accepted (best match by default), or null. */
    chosen: MatchHit | null;
  }>;
}

interface Props {
  /** Raw TSV pasted by the user. */
  tsv: string;
  onApply: (result: PastePreviewResult) => void;
  onCancel: () => void;
  labels?: PastePreviewLabels;
  columns?: PastePreviewColumn[];
  validation?: PastePreviewValidation;
}

const DEFAULT_LABELS: PastePreviewLabels = {
  heading: 'Paste from Excel',
  matching: 'Matching {count} row(s)…',
  summary: 'Pasting {total} line(s). {matched} matched, {unresolved} unresolved.',
  validationSummary: '{valid} valid, {invalid} invalid, {warnings} warning(s).',
  query: 'Query',
  match: 'Match',
  score: 'Score',
  noMatch: 'No match',
  unmatched: 'Unmatched',
  matchFailed: 'Match failed',
  cancel: 'Cancel',
  apply: 'Apply paste',
};

function formatLabel(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

export function PastePreview({
  tsv,
  onApply,
  onCancel,
  labels = DEFAULT_LABELS,
  columns,
  validation,
}: Props) {
  const matrix = tsvToRows(tsv);
  const queries = matrix.map((row) => (row[0] ?? '').trim());
  const [matches, setMatches] = useState<PastePreviewMatchRow[] | null>(null);
  const [overrides, setOverrides] = useState<Record<number, MatchHit | null>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    dialogRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onCancel();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus();
    };
  }, [onCancel]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    matchPasteQueries(queries, (batch) =>
      apiFetch<{ items: PastePreviewMatchRow[] }>(`/products/match-bulk`, {
        method: 'POST',
        body: JSON.stringify({ queries: batch }),
        signal: controller.signal,
      }),
    )
      .then((items) => {
        if (cancelled) return;
        setMatches(items);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        void err;
        setError(labels.matchFailed);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
    // queries is derived from tsv; matrix is recomputed on every render but
    // queries.toString() captures the relevant identity for the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tsv, labels.matchFailed]);

  const matchedCount = countPasteMatches(matches, overrides);

  function chosen(rowIdx: number): MatchHit | null {
    return resolvePasteMatch(matches, overrides, rowIdx);
  }

  function handleApply() {
    if (!matches) return;
    onApply({
      rows: matrix.map((cells, idx) => ({ cells, chosen: chosen(idx) })),
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="paste-preview-title"
      className="bg-slate-950/40 backdrop-blur-sm"
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 100,
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-1)',
          borderRadius: 12,
          width: 'min(960px, 90vw)',
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <header style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-1)' }}>
          <h2 id="paste-preview-title" style={{ fontSize: 14, fontWeight: 600, margin: 0 }}>
            {labels.heading}
          </h2>
          {loading && (
            <p style={{ fontSize: 12, color: 'var(--text-3)', margin: '4px 0 0' }}>
              {formatLabel(labels.matching, { count: queries.length })}
            </p>
          )}
          {!loading && matches && (
            <p style={{ fontSize: 12, color: 'var(--text-3)', margin: '4px 0 0' }}>
              {formatLabel(labels.summary, {
                total: matrix.length,
                matched: matchedCount,
                unresolved: matrix.length - matchedCount,
              })}
            </p>
          )}
          {validation && (
            <p
              role={validation.invalid > 0 ? 'alert' : undefined}
              style={{
                fontSize: 12,
                color: validation.invalid > 0 ? 'var(--tone-critical-fg)' : 'var(--text-3)',
                margin: '4px 0 0',
              }}
            >
              {formatLabel(labels.validationSummary, {
                valid: validation.valid,
                invalid: validation.invalid,
                warnings: validation.warnings,
              })}
            </p>
          )}
          {validation?.messages?.map((message) => (
            <p key={message} style={{ fontSize: 11, color: 'var(--text-3)', margin: '2px 0 0' }}>
              {message}
            </p>
          ))}
          {error && (
            <p style={{ fontSize: 12, color: 'var(--tone-critical-fg)', margin: '4px 0 0' }}>
              {error}
            </p>
          )}
        </header>

        <div style={{ overflowY: 'auto', flex: 1 }}>
          <table style={{ width: '100%', fontSize: 12, borderCollapse: 'collapse' }}>
            <thead>
              <tr
                style={{
                  position: 'sticky',
                  top: 0,
                  background: 'var(--bg-surface-2)',
                  borderBottom: '1px solid var(--border-1)',
                  fontSize: 11,
                  textTransform: 'uppercase',
                  letterSpacing: 0.5,
                  color: 'var(--text-3)',
                }}
              >
                <th style={{ padding: '6px 10px', textAlign: 'start' }}>#</th>
                {(columns?.length ? columns : [{ index: 0, label: labels.query }]).map((column) => (
                  <th
                    key={`${column.index}:${column.label}`}
                    style={{ padding: '6px 10px', textAlign: column.align ?? 'start' }}
                  >
                    {column.label}
                  </th>
                ))}
                <th style={{ padding: '6px 10px', textAlign: 'start' }}>{labels.match}</th>
                <th style={{ padding: '6px 10px', textAlign: 'end' }}>{labels.score}</th>
                <th style={{ padding: '6px 10px' }} />
              </tr>
            </thead>
            <tbody>
              {matrix.map((cells, idx) => {
                const m = matches?.[idx];
                const pick = chosen(idx);
                const tone =
                  !pick ? 'critical' :
                  pick.score >= 70 ? 'success' :
                  'warning';
                return (
                  <tr key={idx} style={{ borderBottom: '1px solid var(--border-1)' }}>
                    <td style={{ padding: '6px 10px', fontVariantNumeric: 'tabular-nums', color: 'var(--text-3)' }}>
                      {idx + 1}
                    </td>
                    {(columns?.length ? columns : [{ index: 0, label: labels.query }]).map((column) => (
                      <td
                        key={`${column.index}:${column.label}`}
                        style={{ padding: '6px 10px', textAlign: column.align ?? 'start' }}
                      >
                        <span style={{ fontFamily: 'var(--font-plex-mono)', fontSize: 11 }}>
                          {cells[column.index] ?? ''}
                        </span>
                      </td>
                    ))}
                    <td style={{ padding: '6px 10px' }}>
                      {pick ? (
                        <div>
                          <div style={{ fontFamily: 'var(--font-plex-mono)', fontSize: 11, color: 'var(--text-3)' }}>
                            {pick.internalCode}
                          </div>
                          <div>{pick.defaultName}</div>
                        </div>
                      ) : (
                        <span style={{ color: 'var(--tone-critical-fg)' }}>{labels.noMatch}</span>
                      )}
                    </td>
                    <td
                      style={{
                        padding: '6px 10px',
                        textAlign: 'end',
                        color:
                          tone === 'success' ? 'var(--tone-success-fg)' :
                          tone === 'warning' ? 'var(--tone-warning-fg)' :
                          'var(--tone-critical-fg)',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {pick ? pick.score : '—'}
                    </td>
                    <td style={{ padding: '6px 10px' }}>
                      {m && (m.runnersUp.length > 0 || m.best) && (
                        <select
                          value={pick?.id ?? ''}
                          onChange={(e) => {
                            const id = e.target.value;
                            if (!id) {
                              setOverrides((prev) => ({ ...prev, [idx]: null }));
                              return;
                            }
                            const found =
                              [m.best, ...m.runnersUp].find((r) => r?.id === id) ?? null;
                            setOverrides((prev) => ({ ...prev, [idx]: found }));
                          }}
                          style={{
                            fontSize: 11,
                            padding: '2px 6px',
                            border: '1px solid var(--border-1)',
                            borderRadius: 4,
                            background: 'var(--bg-surface)',
                            color: 'var(--text-1)',
                          }}
                        >
                          <option value="">— {labels.unmatched} —</option>
                          {[m.best, ...m.runnersUp]
                            .filter((r): r is MatchHit => r !== null)
                            .map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.internalCode} · {r.defaultName} ({r.score})
                              </option>
                            ))}
                        </select>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <footer
          style={{
            padding: '10px 16px',
            borderTop: '1px solid var(--border-1)',
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 8,
          }}
        >
          <button
            type="button"
            onClick={onCancel}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              border: '1px solid var(--border-1)',
              borderRadius: 6,
              background: 'transparent',
              color: 'var(--text-2)',
              cursor: 'pointer',
            }}
          >
            {labels.cancel}
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={loading || !matches || (validation?.invalid ?? 0) > 0}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              border: '1px solid var(--accent)',
              borderRadius: 6,
              background: 'var(--accent)',
              color: 'var(--bg-canvas)',
              cursor: loading || (validation?.invalid ?? 0) > 0 ? 'not-allowed' : 'pointer',
              opacity: loading || (validation?.invalid ?? 0) > 0 ? 0.5 : 1,
            }}
          >
            {labels.apply}
          </button>
        </footer>
      </div>
    </div>
  );
}
