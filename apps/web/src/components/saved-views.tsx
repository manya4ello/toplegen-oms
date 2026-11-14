'use client';

import Link from 'next/link';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { savedViewsStrip } from './saved-views-strip';

/**
 * SavedViews — design brief §3.1 LIST_VIEW.
 * Tab strip above DataTable that lets users save the current
 * filter+sort combo as a named view, switch between saved views,
 * rename / change scope / delete.
 *
 * Backend: GET/POST/PATCH/DELETE /saved-views (FEAT-082).
 *
 * Active tab matching: compares URL query params (minus `page`) +
 * `sort` against the view's stored filters + sort.
 */

export type SavedViewScope = 'private' | 'team' | 'everyone';

export interface SavedView {
  id: string;
  entityType: string;
  name: string;
  scope: SavedViewScope;
  filters: Record<string, string>;
  sort: string | null;
  position: number;
  isDefault: boolean;
  isMine: boolean;
  createdAt: string;
  updatedAt: string;
}

interface SavedViewsProps {
  /** Page entity type, e.g. "rfqs". Must match backend whitelist. */
  entityType: string;
  /** Base path for tab links, e.g. "/app/rfqs". */
  basePath: string;
  /** Optional: keys to ignore when comparing current URL → view (e.g. "page" — already excluded). */
  ignoreKeys?: string[];
}

const FETCH_INTERVAL = 0; // no auto-refresh; views are mutated through this UI only

/**
 * The default tab is named for what it is — the list with nothing applied —
 * and deliberately not "All": the filter row underneath already owns that word,
 * and two chips reading the same thing is what made this control unreadable.
 */
const COPY = {
  ru: { unfiltered: 'Без фильтров', saveView: 'Сохранить вид' },
  en: { unfiltered: 'Unfiltered', saveView: 'Save view' },
  he: { unfiltered: 'ללא סינון', saveView: 'שמירת תצוגה' },
} as const;

export function SavedViews({ entityType, basePath, ignoreKeys = [] }: SavedViewsProps) {
  const { locale } = useLocale();
  const c = COPY[locale];
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [views, setViews] = useState<SavedView[]>([]);
  const [loading, setLoading] = useState(true);
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchViews = useCallback(async () => {
    try {
      const res = await fetch(`/api/proxy/saved-views?entityType=${encodeURIComponent(entityType)}`, {
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as SavedView[];
      setViews(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load saved views');
    } finally {
      setLoading(false);
    }
  }, [entityType]);

  useEffect(() => {
    void fetchViews();
    if (FETCH_INTERVAL > 0) {
      const id = setInterval(fetchViews, FETCH_INTERVAL);
      return () => clearInterval(id);
    }
    return undefined;
  }, [fetchViews]);

  const currentFilters = filtersFromSearchParams(searchParams, ignoreKeys);
  const currentSort = searchParams.get('sort');
  const activeViewId = views.find((v) => sameFilters(v.filters, currentFilters) && (v.sort ?? null) === currentSort)?.id ?? null;
  const hasUnsavedFilters =
    activeViewId === null && (Object.keys(currentFilters).length > 0 || currentSort !== null);

  const allHref = pathname; // empty filters → just the path
  const isDefaultActive = Object.keys(currentFilters).length === 0 && !currentSort;

  const strip = savedViewsStrip({
    loading,
    viewCount: views.length,
    hasUnsavedFilters,
  });
  if (!strip.render) return null;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {strip.showDefaultTab && (
        <Link
          href={allHref}
          scroll={false}
          aria-current={isDefaultActive ? 'page' : undefined}
          className="inline-flex h-7 items-center rounded-md px-2.5 text-[12px] font-medium"
          style={{
            background: isDefaultActive ? 'var(--bg-active)' : 'var(--bg-surface-2)',
            color: isDefaultActive ? 'var(--text-1)' : 'var(--text-3)',
            border: '1px solid var(--border-1)',
          }}
        >
          {c.unfiltered}
        </Link>
      )}

      {!loading && views.map((v) => (
        <SavedViewTab
          key={v.id}
          view={v}
          basePath={basePath}
          isActive={activeViewId === v.id}
          onDelete={async () => {
            const ok = window.confirm(`Delete saved view "${v.name}"?`);
            if (!ok) return;
            const res = await fetch(`/api/proxy/saved-views/${v.id}`, {
              method: 'DELETE',
              credentials: 'include',
            });
            if (res.ok) {
              setViews((prev) => prev.filter((x) => x.id !== v.id));
              if (activeViewId === v.id) router.push(pathname);
            } else {
              setError('Failed to delete view');
            }
          }}
          onRename={async (newName) => {
            const res = await fetch(`/api/proxy/saved-views/${v.id}`, {
              method: 'PATCH',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name: newName }),
            });
            if (res.ok) {
              const updated = (await res.json()) as SavedView;
              setViews((prev) => prev.map((x) => (x.id === v.id ? updated : x)));
            } else {
              setError('Failed to rename view');
            }
          }}
        />
      ))}

      {strip.showSaveButton && (
        <button
          type="button"
          onClick={() => setShowSaveDialog(true)}
          className="inline-flex h-7 items-center gap-1 rounded-md border-dashed px-2.5 text-[12px] font-medium hover:opacity-80"
          style={{ background: 'transparent', border: '1px dashed var(--accent-border)', color: 'var(--accent)' }}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M12 5v14M5 12h14" />
          </svg>
          {c.saveView}
        </button>
      )}

      {error && (
        <span className="text-[11px]" style={{ color: 'var(--tone-critical-fg)' }}>{error}</span>
      )}

      {showSaveDialog && (
        <SaveViewDialog
          entityType={entityType}
          filters={currentFilters}
          sort={currentSort}
          onClose={() => setShowSaveDialog(false)}
          onCreated={(view) => {
            setViews((prev) => [...prev, view]);
            setShowSaveDialog(false);
          }}
        />
      )}
    </div>
  );
}

function SavedViewTab({
  view,
  basePath,
  isActive,
  onDelete,
  onRename,
}: {
  view: SavedView;
  basePath: string;
  isActive: boolean;
  onDelete: () => void;
  onRename: (newName: string) => void;
}) {
  const href = buildViewHref(basePath, view);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(view.name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  function commit() {
    const next = draft.trim();
    if (next && next !== view.name) onRename(next);
    setEditing(false);
  }

  if (editing) {
    return (
      <input
        ref={inputRef}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          if (e.key === 'Escape') { e.preventDefault(); setDraft(view.name); setEditing(false); }
        }}
        className="h-7 w-32 rounded-md border px-2 text-[12px]"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--accent)', color: 'var(--text-1)' }}
        maxLength={60}
      />
    );
  }

  return (
    <span
      className="inline-flex h-7 items-center gap-1 rounded-md text-[12px] font-medium"
      style={{
        background: isActive ? 'var(--accent-tint)' : 'var(--bg-surface-2)',
        border: `1px solid ${isActive ? 'var(--accent-border)' : 'var(--border-1)'}`,
        color: isActive ? 'var(--accent)' : 'var(--text-2)',
      }}
    >
      <Link
        href={href}
        scroll={false}
        aria-current={isActive ? 'page' : undefined}
        className="ps-2.5 pe-1"
        onDoubleClick={(e) => {
          if (!view.isMine) return;
          e.preventDefault();
          setEditing(true);
        }}
        title={view.isMine ? 'Double-click to rename' : `${scopeLabel(view.scope)} view`}
      >
        {view.name}
        {view.scope !== 'private' && (
          <span className="ms-1 text-[9.5px] uppercase tracking-wide" style={{ opacity: 0.7 }}>
            · {scopeLabel(view.scope)}
          </span>
        )}
      </Link>
      {view.isMine && (
        <button
          type="button"
          onClick={onDelete}
          aria-label={`Delete view ${view.name}`}
          className="me-1 rounded p-0.5 hover:opacity-80"
          style={{ color: 'var(--text-3)' }}
        >
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </span>
  );
}

function SaveViewDialog({
  entityType,
  filters,
  sort,
  onClose,
  onCreated,
}: {
  entityType: string;
  filters: Record<string, string>;
  sort: string | null;
  onClose: () => void;
  onCreated: (view: SavedView) => void;
}) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<SavedViewScope>('private');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch('/api/proxy/saved-views', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entityType, name: name.trim(), scope, filters, sort }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      const view = (await res.json()) as SavedView;
      onCreated(view);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to save view');
    } finally {
      setSubmitting(false);
    }
  }

  // Esc closes
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="absolute inset-0 bg-[rgba(10,14,24,0.45)]" />
      <form
        onSubmit={submit}
        className="relative w-[400px] rounded-lg p-5 shadow-2xl"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        <h2 className="mb-3 text-[14px] font-semibold" style={{ color: 'var(--text-1)' }}>Save current view</h2>

        <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-3)' }}>
          Name
        </label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          maxLength={60}
          placeholder="e.g. My open · Overdue · Q1 won"
          className="mb-3 h-9 w-full rounded-md border px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-[var(--accent-border)]"
          style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)', color: 'var(--text-1)' }}
        />

        <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide" style={{ color: 'var(--text-3)' }}>
          Scope
        </label>
        <div className="mb-3 flex gap-1">
          {(['private', 'team'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setScope(s)}
              className="h-7 rounded-md border px-2.5 text-[12px] font-medium"
              style={{
                background: scope === s ? 'var(--accent-tint)' : 'var(--bg-surface-2)',
                borderColor: scope === s ? 'var(--accent-border)' : 'var(--border-1)',
                color: scope === s ? 'var(--accent)' : 'var(--text-2)',
              }}
            >
              {scopeLabel(s)}
            </button>
          ))}
        </div>

        <div className="mb-3 rounded-md p-2 text-[11.5px]" style={{ background: 'var(--bg-surface-2)', color: 'var(--text-3)' }}>
          {Object.keys(filters).length === 0 && !sort ? (
            <em>No filters or sort applied — saving an empty view.</em>
          ) : (
            <>
              {Object.entries(filters).map(([k, v]) => (
                <div key={k} className="mono"><strong>{k}</strong>={v}</div>
              ))}
              {sort && <div className="mono"><strong>sort</strong>={sort}</div>}
            </>
          )}
        </div>

        {err && <p className="mb-2 text-[12px]" style={{ color: 'var(--tone-critical-fg)' }}>{err}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 rounded-md border px-3 text-[12.5px]"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)', color: 'var(--text-2)' }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !name.trim()}
            className="h-8 rounded-md px-3 text-[12.5px] font-semibold text-white disabled:opacity-50"
            style={{ background: 'var(--accent)' }}
          >
            {submitting ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                              Helpers
// ─────────────────────────────────────────────────────────────────────────────

const ALWAYS_IGNORE = new Set(['page']);

function filtersFromSearchParams(sp: URLSearchParams, ignoreKeys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of sp.entries()) {
    if (ALWAYS_IGNORE.has(k)) continue;
    if (ignoreKeys.includes(k)) continue;
    if (k === 'sort') continue; // handled separately
    if (v) out[k] = v;
  }
  return out;
}

function sameFilters(a: Record<string, string>, b: Record<string, string>): boolean {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

function buildViewHref(basePath: string, v: SavedView): string {
  const params = new URLSearchParams();
  for (const [k, val] of Object.entries(v.filters)) params.set(k, val);
  if (v.sort) params.set('sort', v.sort);
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function scopeLabel(s: SavedViewScope): string {
  if (s === 'team') return 'Team';
  if (s === 'everyone') return 'Everyone';
  return 'Private';
}
