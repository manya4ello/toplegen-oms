'use client';

// FEAT-095 — ⌘K palette for the internal portal.
// Fetches /admin/search across 4 entity groups (Tenants / Applications /
// Tickets / Staff). Recents persisted in localStorage under a portal-scoped
// key, max 5. Highlight uses <mark> styled per UX rule 7.6.
//
// Hot-key wiring lives in `internal-app-bar.tsx`; this component is
// self-contained otherwise (open/close state owned by parent).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

const RECENTS_KEY = 'internal-cmdk-recents';
const RECENTS_MAX = 5;
const DEBOUNCE_MS = 200;
const MIN_QUERY = 2;

interface TenantHit {
  id: string;
  name: string;
  slug: string;
  status: string;
  plan: string;
}
interface ApplicationHit {
  id: string;
  companyName: string;
  email: string;
  status: string;
}
interface TicketHit {
  id: string;
  ticketNo: string;
  subject: string;
  priority: string;
  status: string;
}
interface StaffHit {
  id: string;
  login: string;
  displayName: string;
  role: string;
  isActive: boolean;
}
interface SearchResponse {
  tenants: TenantHit[];
  applications: ApplicationHit[];
  tickets: TicketHit[];
  staff: StaffHit[];
}

type Group = 'tenants' | 'applications' | 'tickets' | 'staff';

interface RecentEntry {
  group: Group;
  id: string;
  label: string;
  href: string;
  meta: string;
}

export function InternalCommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Reset on open / load recents.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setResults(null);
    setError(null);
    setActiveIndex(0);
    try {
      const raw = localStorage.getItem(RECENTS_KEY);
      if (raw) setRecents(JSON.parse(raw) as RecentEntry[]);
      else setRecents([]);
    } catch {
      setRecents([]);
    }
    // Focus the input on the next frame.
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  // Esc to close.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Debounced fetch.
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (trimmed.length < MIN_QUERY) {
      setResults(null);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/internal-proxy/admin/search?q=${encodeURIComponent(trimmed)}`,
          { cache: 'no-store' },
        );
        if (!res.ok) {
          setError('Search failed');
          setResults(null);
          return;
        }
        const data = (await res.json()) as SearchResponse;
        setResults(data);
        setError(null);
        setActiveIndex(0);
      } catch {
        setError('Network error');
      } finally {
        setLoading(false);
      }
    }, DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, open]);

  // Flatten results into one navigable list.
  const flat = useMemo(() => {
    if (!results) return [] as RecentEntry[];
    const out: RecentEntry[] = [];
    for (const t of results.tenants) {
      out.push({
        group: 'tenants',
        id: t.id,
        label: t.name,
        meta: `${t.slug} · ${t.status} · ${t.plan}`,
        href: `/internal/tenants/${t.id}`,
      });
    }
    for (const a of results.applications) {
      out.push({
        group: 'applications',
        id: a.id,
        label: a.companyName,
        meta: `${a.email} · ${a.status}`,
        href: `/internal/applications?tab=${a.status === 'pending' ? 'pending' : a.status}`,
      });
    }
    for (const t of results.tickets) {
      out.push({
        group: 'tickets',
        id: t.id,
        label: `${t.ticketNo} · ${t.subject}`,
        meta: `${t.priority} · ${t.status}`,
        href: `/internal/tickets?selected=${encodeURIComponent(t.id)}`,
      });
    }
    for (const s of results.staff) {
      out.push({
        group: 'staff',
        id: s.id,
        label: s.displayName,
        meta: `${s.login} · ${s.role}${s.isActive ? '' : ' · suspended'}`,
        href: '/internal/staff',
      });
    }
    return out;
  }, [results]);

  const showRecents = query.trim().length < MIN_QUERY;
  const navList = showRecents ? recents : flat;

  const commit = useCallback(
    (entry: RecentEntry) => {
      // Persist to recents (dedupe by id, prepend, cap at 5).
      try {
        const next = [entry, ...recents.filter((r) => r.id !== entry.id)].slice(0, RECENTS_MAX);
        localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
      } catch { /* ignore quota */ }
      onClose();
      router.push(entry.href);
    },
    [recents, onClose, router],
  );

  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, navList.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = navList[activeIndex];
      if (entry) commit(entry);
    }
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center px-4 pt-24"
      style={{ background: 'rgba(15,23,42,0.55)' }}
      onClick={onClose}
    >
      <div
        className="w-full overflow-hidden rounded-lg"
        style={{
          maxWidth: 640,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-1)',
          boxShadow: 'var(--shadow-pop)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search input */}
        <div
          className="flex items-center gap-2.5 px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          <svg width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" style={{ color: 'var(--text-3)' }} aria-hidden>
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5l3 3" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKey}
            placeholder="Search tenants, tickets, applications, staff…"
            className="flex-1 bg-transparent text-[14px] outline-none"
            style={{ color: 'var(--text-1)' }}
          />
          <Kbd>Esc</Kbd>
        </div>

        {/* Results */}
        <div className="max-h-[480px] overflow-y-auto">
          {showRecents ? (
            recents.length === 0 ? (
              <div className="px-4 py-8 text-center">
                <p className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
                  Start typing to search across the platform.
                </p>
                <p className="mt-1 text-[11.5px]" style={{ color: 'var(--text-4)' }}>
                  Try a tenant slug, ticket number, email, or staff name.
                </p>
              </div>
            ) : (
              <Section label="Recent">
                {recents.map((r, i) => (
                  <ResultRow
                    key={`${r.group}-${r.id}`}
                    entry={r}
                    active={i === activeIndex}
                    query={query}
                    onActivate={() => setActiveIndex(i)}
                    onSelect={() => commit(r)}
                  />
                ))}
              </Section>
            )
          ) : loading ? (
            <SkeletonResults />
          ) : error ? (
            <div className="px-4 py-6 text-center text-[12.5px]" style={{ color: 'var(--tone-critical-fg)' }}>
              {error}
            </div>
          ) : flat.length === 0 ? (
            <NoResults query={query} />
          ) : (
            <GroupedResults
              results={results!}
              activeIndex={activeIndex}
              query={query}
              onActivate={setActiveIndex}
              onSelect={commit}
            />
          )}
        </div>

        {/* Footer hints */}
        <div
          className="flex items-center gap-3 px-4 py-2 text-[10.5px]"
          style={{
            borderTop: '1px solid var(--border-1)',
            background: 'var(--bg-surface-2)',
            color: 'var(--text-3)',
          }}
        >
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
          <span><Kbd>↵</Kbd> open</span>
          <span><Kbd>Esc</Kbd> close</span>
        </div>
      </div>
    </div>
  );
}

function GroupedResults({
  results,
  activeIndex,
  query,
  onActivate,
  onSelect,
}: {
  results: SearchResponse;
  activeIndex: number;
  query: string;
  onActivate: (i: number) => void;
  onSelect: (entry: RecentEntry) => void;
}) {
  const groups: Array<{ group: Group; label: string; tone: string; items: RecentEntry[] }> = [
    {
      group: 'tenants', label: 'Tenants', tone: 'var(--accent)',
      items: results.tenants.map((t) => ({
        group: 'tenants', id: t.id, label: t.name,
        meta: `${t.slug} · ${t.status} · ${t.plan}`, href: `/internal/tenants/${t.id}`,
      })),
    },
    {
      group: 'applications', label: 'Applications', tone: 'var(--tone-info-fg)',
      items: results.applications.map((a) => ({
        group: 'applications', id: a.id, label: a.companyName,
        meta: `${a.email} · ${a.status}`,
        href: `/internal/applications?tab=${a.status === 'pending' ? 'pending' : a.status}`,
      })),
    },
    {
      group: 'tickets', label: 'Tickets', tone: 'var(--tone-attention-fg)',
      items: results.tickets.map((t) => ({
        group: 'tickets', id: t.id, label: `${t.ticketNo} · ${t.subject}`,
        meta: `${t.priority} · ${t.status}`,
        href: `/internal/tickets?selected=${encodeURIComponent(t.id)}`,
      })),
    },
    {
      group: 'staff', label: 'Staff', tone: 'var(--tone-purple-fg)',
      items: results.staff.map((s) => ({
        group: 'staff', id: s.id, label: s.displayName,
        meta: `${s.login} · ${s.role}${s.isActive ? '' : ' · suspended'}`, href: '/internal/staff',
      })),
    },
  ];

  let idx = 0;
  return (
    <>
      {groups.map((g) => {
        if (g.items.length === 0) return null;
        const groupStart = idx;
        idx += g.items.length;
        return (
          <Section key={g.group} label={g.label} tone={g.tone}>
            {g.items.map((entry, i) => (
              <ResultRow
                key={`${entry.group}-${entry.id}`}
                entry={entry}
                active={groupStart + i === activeIndex}
                query={query}
                onActivate={() => onActivate(groupStart + i)}
                onSelect={() => onSelect(entry)}
              />
            ))}
          </Section>
        );
      })}
    </>
  );
}

function Section({
  label,
  tone,
  children,
}: {
  label: string;
  tone?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div
        className="flex items-center gap-1.5 px-3 pt-3 pb-1 text-[10px] font-semibold uppercase"
        style={{ color: tone ?? 'var(--text-3)', letterSpacing: '0.07em' }}
      >
        {label}
      </div>
      <div>{children}</div>
    </div>
  );
}

function ResultRow({
  entry,
  active,
  query,
  onActivate,
  onSelect,
}: {
  entry: RecentEntry;
  active: boolean;
  query: string;
  onActivate: () => void;
  onSelect: () => void;
}) {
  return (
    <Link
      href={entry.href}
      scroll={false}
      onClick={(e) => {
        e.preventDefault();
        onSelect();
      }}
      onMouseEnter={onActivate}
      className="flex items-center gap-2.5 px-3 py-2 transition"
      style={{
        background: active ? 'var(--accent-tint)' : 'transparent',
      }}
    >
      <GroupChip group={entry.group} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px]" style={{ color: 'var(--text-1)' }}>
          {highlight(entry.label, query)}
        </div>
        <div className="truncate font-mono text-[11px]" style={{ color: 'var(--text-3)' }}>
          {highlight(entry.meta, query)}
        </div>
      </div>
      {active && <Kbd>↵</Kbd>}
    </Link>
  );
}

function GroupChip({ group }: { group: Group }) {
  const cfg: Record<Group, { letter: string; bg: string; fg: string }> = {
    tenants:      { letter: 'T', bg: 'var(--accent-tint)',         fg: 'var(--accent)' },
    applications: { letter: 'A', bg: 'var(--tone-info-bg)',         fg: 'var(--tone-info-fg)' },
    tickets:      { letter: 'I', bg: 'var(--tone-attention-bg)',    fg: 'var(--tone-attention-fg)' },
    staff:        { letter: 'S', bg: 'var(--tone-purple-bg)',       fg: 'var(--tone-purple-fg)' },
  };
  const c = cfg[group];
  return (
    <span
      aria-hidden
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10.5px] font-bold"
      style={{ background: c.bg, color: c.fg }}
    >
      {c.letter}
    </span>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded px-1 font-mono text-[10px] font-semibold"
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        color: 'var(--text-3)',
      }}
    >
      {children}
    </kbd>
  );
}

function SkeletonResults() {
  return (
    <div className="px-3 py-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="mb-2 flex items-center gap-2">
          <div
            className="h-5 w-5 rounded"
            style={{ background: 'var(--bg-surface-2)' }}
          />
          <div className="flex-1 space-y-1">
            <div className="h-3 w-2/3 rounded" style={{ background: 'var(--bg-surface-2)' }} />
            <div className="h-2 w-1/2 rounded" style={{ background: 'var(--bg-surface-2)' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function NoResults({ query }: { query: string }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>
        Nothing matches <strong>&ldquo;{query}&rdquo;</strong>.
      </p>
      <p className="mt-1 text-[11.5px]" style={{ color: 'var(--text-4)' }}>
        Try a tenant slug, ticket number, email, or staff name.
      </p>
    </div>
  );
}

/** Wrap matched substrings in <mark> per UX rule 7.6. Case-insensitive. */
function highlight(text: string, query: string): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const lc = text.toLowerCase();
  const q = trimmed.toLowerCase();
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < text.length) {
    const idx = lc.indexOf(q, i);
    if (idx === -1) {
      out.push(text.slice(i));
      break;
    }
    if (idx > i) out.push(text.slice(i, idx));
    out.push(
      <mark
        key={idx}
        style={{
          background: 'var(--accent-tint)',
          color: 'var(--accent)',
          fontWeight: 600,
          padding: 0,
          borderRadius: 2,
        }}
      >
        {text.slice(idx, idx + q.length)}
      </mark>,
    );
    i = idx + q.length;
  }
  return out;
}
