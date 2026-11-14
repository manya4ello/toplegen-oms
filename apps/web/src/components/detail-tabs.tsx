/**
 * Detail-view tabs — the missing piece of the DETAIL_VIEW shell (FEAT-076).
 *
 * Entity detail pages had grown into one continuous scroll where the customer
 * document, the internal workflow and the audit trail all competed in the first
 * viewport (FEAT-137, FEAT-138). Tabs separate those audiences without hiding
 * anything: every panel stays server-rendered and reachable by link.
 *
 * Deliberately URL-driven rather than client state. These pages are React
 * Server Components that load real data per section; a `useState` tab would
 * force the whole page client-side, break deep links into a specific panel, and
 * lose the tab on reload. A search param keeps the server in charge and makes
 * "open the approval trail of QT-2026-0004" a shareable address.
 *
 * Links, not buttons: each tab navigates, so it is a link in the accessibility
 * tree too. `aria-current` carries the selected state — `role="tab"` would
 * promise arrow-key roving that a set of links does not implement, and a false
 * promise is worse than none.
 */

import Link from 'next/link';
import type { ReactNode } from 'react';

export interface DetailTab {
  /** Stable id used in the URL. Keep it short and human-readable. */
  id: string;
  label: string;
  /** Optional count shown beside the label — omit rather than render zero. */
  count?: number;
}

interface DetailTabsProps {
  tabs: DetailTab[];
  activeId: string;
  /** Path the tab links point at, e.g. `/app/rfqs/${id}`. */
  basePath: string;
  /** Query key carrying the tab. Defaults to `tab`. */
  paramName?: string;
  /** Preserved alongside the tab so filters survive a tab switch. */
  preservedParams?: Record<string, string | undefined>;
  'aria-label': string;
}

/**
 * Resolves the active tab from a search param, falling back to the first tab.
 * An unknown value is treated as the default rather than rendering an empty
 * page, so a stale or hand-edited link still lands somewhere useful.
 */
export function resolveActiveTab(
  tabs: DetailTab[],
  requested: string | string[] | undefined,
): string {
  const candidate = Array.isArray(requested) ? requested[0] : requested;
  const fallback = tabs[0]?.id ?? '';
  if (!candidate) return fallback;
  return tabs.some((tab) => tab.id === candidate) ? candidate : fallback;
}

export function DetailTabs({
  tabs,
  activeId,
  basePath,
  paramName = 'tab',
  preservedParams,
  'aria-label': ariaLabel,
}: DetailTabsProps) {
  if (tabs.length < 2) return null;

  function href(tabId: string): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(preservedParams ?? {})) {
      if (value) params.set(key, value);
    }
    // The first tab is the default, so it stays out of the URL and the page has
    // exactly one canonical address.
    if (tabId !== tabs[0]?.id) params.set(paramName, tabId);
    const query = params.toString();
    return query ? `${basePath}?${query}` : basePath;
  }

  return (
    <nav
      aria-label={ariaLabel}
      className="flex flex-wrap items-center gap-1 border-b"
      style={{ borderColor: 'var(--border-1)' }}
    >
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <Link
            key={tab.id}
            href={href(tab.id)}
            scroll={false}
            aria-current={active ? 'page' : undefined}
            className="-mb-px inline-flex h-9 items-center gap-1.5 border-b-2 px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent motion-reduce:transition-none"
            style={{
              // The 2px rule is the selected indicator on a horizontal edge,
              // not a decorative side stripe.
              borderBottomColor: active ? 'var(--accent)' : 'transparent',
              color: active ? 'var(--accent)' : 'var(--text-2)',
            }}
          >
            {tab.label}
            {typeof tab.count === 'number' && tab.count > 0 && (
              <span
                className="tnum rounded-tag px-1.5 py-0.5 text-[11px] font-semibold"
                style={{
                  background: active
                    ? 'var(--accent-tint)'
                    : 'var(--bg-surface-2)',
                  color: active ? 'var(--accent)' : 'var(--text-3)',
                }}
              >
                {tab.count}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

/** Panel wrapper so every tab body shares one spacing rhythm. */
export function DetailTabPanel({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-5">{children}</div>;
}
