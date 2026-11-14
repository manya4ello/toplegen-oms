'use client';

/**
 * GlobalSearch — design handoff Brief 4 (⌘K palette).
 *
 * Trigger button in the AppBar opens a centered modal palette (640px, top:96px,
 * blurred backdrop). ⌘K / Ctrl+K opens from anywhere; Esc closes; ↵ opens the
 * active result; ⌘+↵ opens in a new tab.
 *
 * Results are grouped by entity (Companies, RFQs, Quotations, Sales orders,
 * Products, Shipments) — server returns a flat list which we group on the
 * client. Search highlight: matched substring wrapped in <mark> per UX rule 7.6.
 *
 * Idle state shows recent items (client-side localStorage, last 5).
 *
 * The same component renders on all viewports — on narrow screens it expands to
 * full-screen.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createPortal } from 'react-dom';
import { Kbd } from './kbd';
import {
  searchCommands,
  type CommandAction,
} from './command-palette-actions';

/* ─────────────────────────────────────────────────────────────────────────
   Prefix syntax (FEAT-075 / Brief §2.4)
     >  commands only (skips API search)
     #  records by ID — exact match prefer
     ?  Ask AI — forwarded to AgentWidget (host listens via custom event)
   ───────────────────────────────────────────────────────────────────── */

type PrefixKind = 'command' | 'id-lookup' | 'ai' | 'normal';

function detectPrefix(query: string): { prefix: PrefixKind; rest: string } {
  if (query.startsWith('>')) return { prefix: 'command', rest: query.slice(1).trim() };
  if (query.startsWith('#')) return { prefix: 'id-lookup', rest: query.slice(1).trim() };
  if (query.startsWith('?')) return { prefix: 'ai', rest: query.slice(1).trim() };
  return { prefix: 'normal', rest: query };
}

/* ─────────────────────────────────────────────────────────────────────────
   Types — match the API at /api/search
   ───────────────────────────────────────────────────────────────────── */

type EntityKind =
  | 'company'
  | 'product'
  | 'rfq'
  | 'quotation'
  | 'order'
  | 'purchase_order'
  | 'shipment'
  | 'trade'
  | 'contract';

interface SearchResultItem {
  type: EntityKind;
  id: string;
  title: string;
  subtitle: string;
  href: string;
  /** A document that exists but no longer counts, so the row says so. */
  badge?: 'voided';
}

interface RecentItem extends SearchResultItem {
  visitedAt: number;
}

/**
 * Navigation item — tagged union so the keyboard handler can switch on the
 * kind to call the right runner. Commands run a function; records open a
 * route.
 */
type NavItem =
  | { kind: 'command'; cmd: CommandAction }
  | { kind: 'record'; item: SearchResultItem };

/* ─────────────────────────────────────────────────────────────────────────
   Static config: per-kind tone and group order
   ───────────────────────────────────────────────────────────────────── */

const KIND_TONE: Record<EntityKind, string> = {
  company:  '#6366f1',
  rfq:      '#0ea5e9',
  quotation:'#8b5cf6',
  order:    '#10b981',
  purchase_order: '#10b981',
  product:  '#ec4899',
  shipment: '#06b6d4',
  trade:    '#f59e0b',
  contract: '#3b82f6',
};

const GROUP_LABEL: Record<EntityKind, string> = {
  company:  'Companies',
  rfq:      'RFQs',
  quotation:'Quotations',
  order:    'Sales orders',
  purchase_order: 'Purchase orders',
  product:  'Products',
  shipment: 'Shipments',
  trade:    'Direct and historical trades',
  contract: 'Contracts',
};

const GROUP_ORDER: EntityKind[] = ['company', 'rfq', 'quotation', 'order', 'purchase_order', 'trade', 'contract', 'product', 'shipment'];

const RECENTS_KEY = 'toplegen.global-search.recents';
const MAX_RECENTS = 5;

/* ─────────────────────────────────────────────────────────────────────────
   Highlight — wrap matched substring per rule 7.6
   ───────────────────────────────────────────────────────────────────── */

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function Highlight({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${escapeRegex(query)})`, 'ig'));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <mark
            key={i}
            style={{
              background: 'var(--accent-tint)',
              color: 'var(--accent)',
              padding: 0,
              fontWeight: 600,
              borderRadius: 2,
            }}
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Entity icon — small colored square with neutral icon
   ───────────────────────────────────────────────────────────────────── */

function EntityIcon({ kind }: { kind: EntityKind }) {
  const tone = KIND_TONE[kind];
  return (
    <span
      style={{
        width: 26,
        height: 26,
        borderRadius: 6,
        flexShrink: 0,
        background: `${tone}1a`,
        color: tone,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      aria-hidden
    >
      <KindIcon kind={kind} />
    </span>
  );
}

function KindIcon({ kind }: { kind: EntityKind }) {
  const props = {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (kind) {
    case 'company':
      return (
        <svg {...props}>
          <rect x="4" y="4" width="16" height="16" rx="1" />
          <path d="M9 4v16M15 4v16M4 9h5M4 14h5M15 9h5M15 14h5" />
        </svg>
      );
    case 'rfq':
      return (
        <svg {...props}>
          <rect x="3" y="5" width="18" height="14" rx="1" />
          <path d="M3 6l9 7 9-7" />
        </svg>
      );
    case 'quotation':
      return (
        <svg {...props}>
          <path d="M7 3h8l4 4v14H7z" />
          <path d="M15 3v4h4" />
          <path d="M10 12h7M10 16h5" />
        </svg>
      );
    case 'purchase_order':
    case 'order':
      return (
        <svg {...props}>
          <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
          <path d="M9 8h6M9 12h6M9 16h4" />
        </svg>
      );
    case 'product':
      return (
        <svg {...props}>
          <rect x="5" y="4" width="14" height="16" rx="1" />
          <path d="M9 8h6M9 12h6M9 16h4" />
        </svg>
      );
    case 'shipment':
      return (
        <svg {...props}>
          <path d="M12 3l8 4v10l-8 4-8-4V7z" />
          <path d="M4 7l8 4 8-4M12 11v10" />
        </svg>
      );
    case 'trade':
      return (
        <svg {...props}>
          <path d="M4 8h13l-3-3" />
          <path d="M20 16H7l3 3" />
        </svg>
      );
    case 'contract':
      return (
        <svg {...props}>
          <path d="M7 3h8l4 4v14H7z" />
          <path d="M15 3v4h4" />
          <path d="M9.5 13l2 2 4-4" />
        </svg>
      );
  }
}

/* ─────────────────────────────────────────────────────────────────────────
   GlobalSearch — exported entry; renders trigger + modal
   ───────────────────────────────────────────────────────────────────── */

export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  // ⌘K / Ctrl+K opens from anywhere
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        setOpen(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <SearchTrigger onClick={() => setOpen(true)} />
      {mounted &&
        open &&
        createPortal(
          <SearchPalette onClose={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Trigger button — search-input look-alike with ⌘K hint
   ───────────────────────────────────────────────────────────────────── */

function SearchTrigger({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Open search"
      className="px-1.5 sm:px-2.5"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        height: 32,
        width: '100%',
        minWidth: 0,
        maxWidth: 320,
        borderRadius: 6,
        border: '1px solid var(--border-1)',
        background: 'var(--bg-surface-2)',
        color: 'var(--text-3)',
        fontSize: 13,
        cursor: 'pointer',
        transition: 'border-color 0.12s ease, background 0.12s ease',
      }}
    >
      <svg
        width={14}
        height={14}
        style={{ flexShrink: 0 }}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <circle cx="11" cy="11" r="6" />
        <path d="M20 20l-4-4" />
      </svg>
      <span className="hidden min-w-0 flex-1 truncate text-start sm:block">Search by code, name, MPN, document…</span>
      <span className="hidden shrink-0 sm:inline-flex"><Kbd>⌘K</Kbd></span>
    </button>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   SearchPalette — modal overlay + card
   ───────────────────────────────────────────────────────────────────── */

function SearchPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [recents, setRecents] = useState<RecentItem[]>(() => loadRecents());
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastQueryRef = useRef('');

  // Focus input on open
  useEffect(() => {
    inputRef.current?.focus();
    // Lock body scroll while palette is open
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = original;
    };
  }, []);

  // Detect prefix syntax (FEAT-075). Skips API search for `>` (commands)
  // and `?` (Ask AI). For `#` we still hit /api/search but treat the result
  // as a candidate set to filter by exact id match.
  const { prefix, rest } = useMemo(() => detectPrefix(query.trim()), [query]);

  // Debounced fetch — skip when the prefix is purely client-side.
  useEffect(() => {
    const q = rest.trim();
    lastQueryRef.current = q;
    if (debounceRef.current) clearTimeout(debounceRef.current);

    // Commands and Ask AI are 100% client-side — no fetch.
    if (prefix === 'command' || prefix === 'ai') {
      setResults([]);
      setLoading(false);
      return;
    }

    if (q.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
        if (!res.ok) {
          if (lastQueryRef.current === q) setResults([]);
          return;
        }
        const data = (await res.json()) as { results: SearchResultItem[] };
        if (lastQueryRef.current === q) {
          setResults(data.results ?? []);
          setActiveIndex(0);
        }
      } catch {
        if (lastQueryRef.current === q) setResults([]);
      } finally {
        if (lastQueryRef.current === q) setLoading(false);
      }
    }, 200);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [rest, prefix]);

  // Matched commands — populated whenever there's any query (commands always
  // surface as their own group). With the `>` prefix, commands are the
  // ONLY group shown.
  const matchedCommands = useMemo<CommandAction[]>(() => {
    if (prefix === 'command') return searchCommands(rest, 16);
    if (rest.length >= 2) return searchCommands(rest, 5);
    return [];
  }, [prefix, rest]);

  // The list of items currently shown (recents in idle, results otherwise)
  const flatItems: SearchResultItem[] = useMemo(() => {
    if (prefix === 'command' || prefix === 'ai') return [];
    if (query.trim().length < 2) return recents;
    if (prefix === 'id-lookup') {
      // Exact-id wins; otherwise fall back to substring on title.
      const needle = rest.toLowerCase();
      return results.filter(
        (r) => r.id.toLowerCase() === needle || r.title.toLowerCase().includes(needle),
      );
    }
    return results;
  }, [prefix, query, rest, results, recents]);

  // Group items by kind in canonical order
  const grouped = useMemo(() => {
    const map = new Map<EntityKind, SearchResultItem[]>();
    for (const item of flatItems) {
      const arr = map.get(item.type) ?? [];
      arr.push(item);
      map.set(item.type, arr);
    }
    return GROUP_ORDER.map((kind) => ({ kind, items: map.get(kind) ?? [] })).filter((g) => g.items.length > 0);
  }, [flatItems]);

  // Flat list for keyboard navigation: commands come first, then entity
  // results in canonical group order. Each item is wrapped to a tagged
  // union so the picker knows which path to run.
  const navItems = useMemo<NavItem[]>(() => {
    const commandNav: NavItem[] = matchedCommands.map((cmd) => ({ kind: 'command', cmd }));
    const recordNav: NavItem[] = grouped.flatMap((g) => g.items.map((it) => ({ kind: 'record', item: it })));
    return [...commandNav, ...recordNav];
  }, [matchedCommands, grouped]);

  function selectItem(item: SearchResultItem, openInNewTab = false) {
    persistRecent(item, recents, setRecents);
    if (openInNewTab) {
      window.open(item.href, '_blank', 'noopener,noreferrer');
    } else {
      router.push(item.href);
      onClose();
    }
  }

  function selectCommand(cmd: CommandAction) {
    onClose();
    void cmd.run({ router });
  }

  function selectNav(nav: NavItem, openInNewTab = false) {
    if (nav.kind === 'command') selectCommand(nav.cmd);
    else selectItem(nav.item, openInNewTab);
  }

  /**
   * Ask AI prefix — forwards the question to the AgentWidget via a custom
   * event. The AgentWidget host listens and opens itself with the question
   * pre-filled. Decoupled this way so the palette doesn't need to import
   * the agent module (and the agent can swap implementations).
   */
  function askAi(question: string) {
    if (typeof window === 'undefined') return;
    onClose();
    window.dispatchEvent(
      new CustomEvent('toplegen:ask-ai', { detail: { question } }),
    );
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, Math.max(0, navItems.length - 1)));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // ? prefix → forward to AgentWidget regardless of which item is active.
      if (prefix === 'ai') {
        if (rest.length > 0) askAi(rest);
        return;
      }
      const item = navItems[activeIndex];
      if (item) selectNav(item, e.metaKey || e.ctrlKey);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  // Idle = no query at all (commands group still empty so we show recents).
  // Ask-AI mode is its own state — render a focused prompt instead of results.
  const showIdle = query.trim().length === 0;
  const showAskAi = prefix === 'ai';
  const showLoading = !showIdle && !showAskAi && loading && navItems.length === 0;
  const showNoResults = !showIdle && !showAskAi && !loading && navItems.length === 0;
  // Active item in nav-item space — used for hover sync and active highlight.
  const activeNav: NavItem | undefined = navItems[activeIndex];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global search"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 60,
        background: 'rgba(15, 23, 42, 0.5)',
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
        display: 'flex',
        justifyContent: 'center',
        paddingTop: 'min(96px, 8vh)',
        paddingInline: 16,
      }}
    >
      <style>{`@keyframes gs-spin { to { transform: rotate(360deg); } }`}</style>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 640,
          maxWidth: '100%',
          background: 'var(--bg-surface)',
          borderRadius: 12,
          boxShadow: '0 24px 64px rgba(15, 23, 42, 0.22), 0 0 0 1px var(--border-1)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          maxHeight: 'min(540px, calc(100vh - 200px))',
        }}
      >
        {/* Search bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '14px 16px',
            borderBottom: '1px solid var(--border-1)',
          }}
        >
          <svg
            width={18}
            height={18}
            viewBox="0 0 24 24"
            fill="none"
            stroke={loading ? 'var(--accent)' : 'var(--text-3)'}
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <circle cx="11" cy="11" r="6" />
            <path d="M20 20l-4-4" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search by code, name, MPN, document…"
            aria-label="Search"
            style={{
              flex: 1,
              border: 'none',
              outline: 'none',
              background: 'transparent',
              fontSize: 15,
              color: 'var(--text-1)',
              fontFamily: 'inherit',
            }}
          />
          {loading && (
            <span
              aria-hidden
              style={{
                width: 14,
                height: 14,
                borderRadius: 99,
                border: '2px solid var(--bg-active)',
                borderTopColor: 'var(--accent)',
                animation: 'gs-spin 0.7s linear infinite',
              }}
            />
          )}
          {query && !loading && (
            <button
              type="button"
              onClick={() => setQuery('')}
              title="Clear"
              aria-label="Clear search"
              style={{
                width: 22,
                height: 22,
                borderRadius: 4,
                border: '1px solid var(--border-2)',
                background: 'var(--bg-surface-2)',
                color: 'var(--text-3)',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          )}
          <Kbd>esc</Kbd>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', minHeight: 280 }}>
          {showAskAi && (
            <AskAiPrompt
              question={rest}
              onSubmit={() => askAi(rest)}
            />
          )}
          {showIdle && recents.length > 0 && (
            <ResultGroupView
              label="Recent"
              items={recents}
              query=""
              activeItem={activeNav?.kind === 'record' ? activeNav.item : undefined}
              onPick={selectItem}
              onHoverIndex={(item) =>
                setActiveIndex(navItems.findIndex((n) => n.kind === 'record' && n.item === item))
              }
              showRecentTimestamp
            />
          )}
          {showIdle && recents.length === 0 && (
            <div style={{ padding: '40px 24px', textAlign: 'center', fontSize: 13, color: 'var(--text-3)' }}>
              Start typing to search across companies, RFQs, quotations, orders, products, and shipments.
              <div style={{ marginTop: 14, fontSize: 11.5, color: 'var(--text-4)', display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span><Kbd>&gt;</Kbd> commands</span>
                <span><Kbd>#</Kbd> by id</span>
                <span><Kbd>?</Kbd> ask AI</span>
              </div>
            </div>
          )}
          {!showIdle && !showAskAi && matchedCommands.length > 0 && (
            <CommandsGroupView
              commands={matchedCommands}
              query={rest}
              activeCommand={activeNav?.kind === 'command' ? activeNav.cmd : undefined}
              onPick={selectCommand}
              onHoverIndex={(cmd) =>
                setActiveIndex(navItems.findIndex((n) => n.kind === 'command' && n.cmd === cmd))
              }
            />
          )}
          {showLoading && (
            <>
              <SkeletonGroup label="Companies" count={2} />
              <SkeletonGroup label="RFQs" count={3} />
              <SkeletonGroup label="Sales orders" count={2} />
            </>
          )}
          {showNoResults && prefix !== 'command' && (
            <NoResults query={query.trim()} />
          )}
          {!showIdle && !showAskAi && !showLoading && !showNoResults && prefix !== 'command' &&
            grouped.map((g) => (
              <ResultGroupView
                key={g.kind}
                label={GROUP_LABEL[g.kind]}
                items={g.items}
                query={rest}
                activeItem={activeNav?.kind === 'record' ? activeNav.item : undefined}
                onPick={selectItem}
                onHoverIndex={(item) =>
                  setActiveIndex(navItems.findIndex((n) => n.kind === 'record' && n.item === item))
                }
              />
            ))}
          {prefix === 'command' && matchedCommands.length === 0 && rest.length > 0 && (
            <div style={{ padding: '32px 24px', textAlign: 'center', fontSize: 13, color: 'var(--text-3)' }}>
              No commands match &ldquo;<span className="mono">{rest}</span>&rdquo;.
            </div>
          )}
        </div>

        {/* Footer hints */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            padding: '8px 16px',
            borderTop: '1px solid var(--border-1)',
            background: 'var(--bg-surface-2)',
            fontSize: 11,
            color: 'var(--text-3)',
            flexWrap: 'wrap',
          }}
        >
          <Hint><Kbd>↑↓</Kbd> navigate</Hint>
          <Hint><Kbd>↵</Kbd> open</Hint>
          <Hint><Kbd>⌘↵</Kbd> open in new tab</Hint>
          <Hint><Kbd>esc</Kbd> close</Hint>
        </div>
      </div>
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{children}</span>;
}

/* ─────────────────────────────────────────────────────────────────────────
   Commands group view (FEAT-075)
   ───────────────────────────────────────────────────────────────────── */

interface CommandsGroupViewProps {
  commands: CommandAction[];
  query: string;
  activeCommand: CommandAction | undefined;
  onPick: (cmd: CommandAction) => void;
  onHoverIndex: (cmd: CommandAction) => void;
}

function CommandsGroupView({
  commands, query, activeCommand, onPick, onHoverIndex,
}: CommandsGroupViewProps) {
  return (
    <div>
      <div
        style={{
          padding: '8px 14px 4px',
          fontSize: 10.5,
          color: 'var(--text-3)',
          textTransform: 'uppercase',
          letterSpacing: 0.7,
          fontWeight: 600,
        }}
      >
        Commands
      </div>
      {commands.map((cmd) => {
        const active = activeCommand === cmd;
        return (
          <button
            key={cmd.id}
            type="button"
            onMouseEnter={() => onHoverIndex(cmd)}
            onClick={() => onPick(cmd)}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              cursor: 'pointer',
              border: 'none',
              background: active ? 'var(--accent-tint)' : 'transparent',
              borderInlineStart: active ? '2px solid var(--accent)' : '2px solid transparent',
              textAlign: 'start',
              color: 'var(--text-1)',
              fontFamily: 'inherit',
            }}
          >
            <span
              aria-hidden
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                flexShrink: 0,
                background: 'var(--bg-active)',
                color: 'var(--text-3)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 12,
              }}
            >
              ⚡
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 500 }}>
                <Highlight text={cmd.label} query={query} />
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{cmd.group}</div>
            </div>
            {active ? (
              <Kbd>↵</Kbd>
            ) : (
              <span style={{ fontSize: 10, color: 'var(--text-4)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                Action
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Ask AI prompt (FEAT-075)
   ───────────────────────────────────────────────────────────────────── */

function AskAiPrompt({ question, onSubmit }: { question: string; onSubmit: () => void }) {
  return (
    <div style={{ padding: '24px', textAlign: 'center' }}>
      <div
        aria-hidden
        style={{
          width: 44,
          height: 44,
          borderRadius: 99,
          background: 'var(--ai-tint, var(--accent-tint))',
          color: 'var(--ai-fg, var(--accent))',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 12,
          fontSize: 20,
        }}
      >
        ✨
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)', marginBottom: 6 }}>
        Ask AI
      </div>
      {question.length > 0 ? (
        <>
          <div style={{ fontSize: 13, color: 'var(--text-2)', maxWidth: 460, margin: '0 auto 14px' }}>
            &ldquo;{question}&rdquo;
          </div>
          <button
            type="button"
            onClick={onSubmit}
            style={{
              fontSize: 12,
              padding: '6px 14px',
              border: '1px solid var(--accent)',
              borderRadius: 6,
              background: 'var(--accent)',
              color: 'var(--bg-canvas)',
              cursor: 'pointer',
            }}
          >
            Send to AI agent <Kbd>↵</Kbd>
          </button>
        </>
      ) : (
        <div style={{ fontSize: 12.5, color: 'var(--text-3)', maxWidth: 360, margin: '0 auto' }}>
          Type your question after the <Kbd>?</Kbd> prefix.
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Result group view
   ───────────────────────────────────────────────────────────────────── */

interface ResultGroupViewProps {
  label: string;
  items: SearchResultItem[];
  query: string;
  activeItem: SearchResultItem | undefined;
  onPick: (item: SearchResultItem, newTab?: boolean) => void;
  onHoverIndex: (item: SearchResultItem) => void;
  showRecentTimestamp?: boolean;
}

function ResultGroupView({
  label,
  items,
  query,
  activeItem,
  onPick,
  onHoverIndex,
  showRecentTimestamp,
}: ResultGroupViewProps) {
  return (
    <div>
      <div
        style={{
          padding: '8px 14px 4px',
          fontSize: 10.5,
          color: 'var(--text-3)',
          textTransform: 'uppercase',
          letterSpacing: 0.7,
          fontWeight: 600,
        }}
      >
        {label}
      </div>
      {items.map((item) => {
        const active = activeItem === item;
        return (
          <button
            key={`${item.type}-${item.id}`}
            type="button"
            onMouseEnter={() => onHoverIndex(item)}
            onClick={(e) => onPick(item, e.metaKey || e.ctrlKey)}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              cursor: 'pointer',
              position: 'relative',
              border: 'none',
              background: active ? 'var(--accent-tint)' : 'transparent',
              borderInlineStart: active ? '2px solid var(--accent)' : '2px solid transparent',
              textAlign: 'start',
              color: 'var(--text-1)',
              fontFamily: 'inherit',
            }}
          >
            <EntityIcon kind={item.type} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13 }}>
                <span
                  className="mono"
                  style={{ fontWeight: 600, color: 'var(--text-1)', letterSpacing: -0.1 }}
                >
                  <Highlight text={item.title} query={query} />
                </span>
                {item.badge === 'voided' && (
                  // The document is found on purpose; without this the operator
                  // would open a voided record believing it to be live.
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: 10,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: 0.4,
                      color: 'var(--tone-attention-fg)',
                    }}
                  >
                    Voided
                  </span>
                )}
                {item.subtitle && (
                  <span
                    style={{
                      color: 'var(--text-3)',
                      fontWeight: 400,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      minWidth: 0,
                    }}
                  >
                    <Highlight text={item.subtitle} query={query} />
                  </span>
                )}
              </div>
            </div>
            {showRecentTimestamp && 'visitedAt' in item && (
              <span style={{ fontSize: 11, color: 'var(--text-4)' }}>
                {formatRelative((item as RecentItem).visitedAt)}
              </span>
            )}
            {active ? (
              <Kbd>↵</Kbd>
            ) : (
              <svg
                width={12}
                height={12}
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--text-4)"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M9 6l6 6-6 6" />
              </svg>
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Skeleton group (loading state)
   ───────────────────────────────────────────────────────────────────── */

function SkeletonGroup({ label, count = 3 }: { label: string; count?: number }) {
  return (
    <div>
      <div
        style={{
          padding: '8px 14px 4px',
          fontSize: 10.5,
          color: 'var(--text-3)',
          textTransform: 'uppercase',
          letterSpacing: 0.7,
          fontWeight: 600,
        }}
      >
        {label}
      </div>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px' }}>
          <div style={{ width: 26, height: 26, borderRadius: 6, background: 'var(--bg-active)' }} />
          <div style={{ flex: 1 }}>
            <div style={{ height: 11, width: '60%', background: 'var(--bg-active)', borderRadius: 3, marginBottom: 4 }} />
            <div style={{ height: 9, width: '40%', background: 'var(--bg-active)', borderRadius: 3, opacity: 0.6 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   No-results state
   ───────────────────────────────────────────────────────────────────── */

function NoResults({ query }: { query: string }) {
  return (
    <div style={{ padding: '40px 24px', textAlign: 'center' }}>
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: 99,
          background: 'var(--bg-surface-2)',
          color: 'var(--text-3)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: 10,
        }}
        aria-hidden
      >
        <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
          <circle cx="11" cy="11" r="6" />
          <path d="M20 20l-4-4" />
        </svg>
      </div>
      <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)', marginBottom: 4 }}>
        No matches for &ldquo;<span className="mono">{query}</span>&rdquo;
      </div>
      <div style={{ fontSize: 12.5, color: 'var(--text-3)', maxWidth: 360, margin: '0 auto' }}>
        Try searching by company name, RFQ number, MPN, or order number. Search needs at least 2 characters.
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Recents — client-side localStorage; never sent to server
   ───────────────────────────────────────────────────────────────────── */

function loadRecents(): RecentItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentItem[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENTS) : [];
  } catch {
    return [];
  }
}

function persistRecent(
  item: SearchResultItem,
  current: RecentItem[],
  setRecents: (items: RecentItem[]) => void,
) {
  if (typeof window === 'undefined') return;
  const next: RecentItem[] = [
    { ...item, visitedAt: Date.now() },
    ...current.filter((r) => !(r.type === item.type && r.id === item.id)),
  ].slice(0, MAX_RECENTS);
  setRecents(next);
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    /* localStorage may be full or disabled — ignore */
  }
}

function formatRelative(ts: number): string {
  const diff = Date.now() - ts;
  const m = Math.round(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  return `${d}d ago`;
}
