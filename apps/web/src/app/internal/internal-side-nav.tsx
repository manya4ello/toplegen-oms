'use client';

// Brief 6 sidebar: 4 groups (Operations / Customers / Platform / Team),
// dark chrome palette via --chrome-* tokens, accent rail on active row,
// badge counters for Applications (pending) and Tickets (unread).
//
// Profile + Operations Manual are intentionally NOT in the sidebar — they live
// in the user menu (top-bar). Counts are passed in as props from the layout
// (server component) so the nav stays a thin client component.

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import type { ReactNode } from 'react';

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  badge?: number;
  badgeTone?: 'info' | 'attention';
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

interface Props {
  pendingApplications?: number;
  openTickets?: number;
}

export function InternalSideNav({
  pendingApplications = 0,
  openTickets = 0,
}: Props) {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const groups: NavGroup[] = [
    {
      title: 'Operations',
      items: [
        { href: '/internal', label: 'Dashboard', icon: <IconHome /> },
        {
          href: '/internal/applications',
          label: 'Applications',
          icon: <IconDocs />,
          badge: pendingApplications > 0 ? pendingApplications : undefined,
          badgeTone: 'info',
        },
        {
          href: '/internal/tickets',
          label: 'Tickets',
          icon: <IconTicket />,
          badge: openTickets > 0 ? openTickets : undefined,
          badgeTone: 'attention',
        },
      ],
    },
    {
      title: 'Customers',
      items: [{ href: '/internal/tenants', label: 'Tenants', icon: <IconCompany /> }],
    },
    {
      title: 'Platform',
      items: [
        { href: '/internal/audit', label: 'Audit log', icon: <IconHistory /> },
        { href: '/internal/health', label: 'System health', icon: <IconChart /> },
        { href: '/internal/settings/alerts', label: 'Alerts', icon: <IconBell /> },
      ],
    },
    {
      title: 'Team',
      items: [
        { href: '/internal/staff', label: 'Staff', icon: <IconUser /> },
        { href: '/internal/staff?tab=roles', label: 'Roles', icon: <IconLock /> },
      ],
    },
  ];

  // Pre-compute the active item per group so plain hrefs and query-bearing
  // hrefs can coexist (Staff vs. Staff?tab=roles). The most specific match
  // wins: a query-bearing item that matches all of its declared params beats
  // a plain item on the same path.
  const allHrefs = groups.flatMap((g) => g.items.map((i) => i.href));
  const activeHref = pickActiveHref(allHrefs, pathname, searchParams);

  function isActive(href: string): boolean {
    return href === activeHref;
  }

  return (
    <nav
      className="print:hidden flex w-[232px] shrink-0 flex-col"
      style={{
        background: 'var(--chrome-bg)',
        color: 'var(--chrome-fg)',
        borderInlineEnd: '1px solid var(--chrome-border)',
      }}
    >
      {/* Logo lock-up — Toplegen HQ + INTERNAL chip */}
      <div
        className="flex h-14 items-center gap-2 px-3.5"
        style={{ borderBottom: '1px solid var(--chrome-border)' }}
      >
        <span
          className="inline-flex h-[26px] w-[26px] items-center justify-center rounded-md text-[13px] font-bold"
          style={{
            background: '#fff',
            color: 'var(--chrome-bg)',
            letterSpacing: -0.5,
          }}
          aria-hidden
        >
          T
        </span>
        <span className="text-sm font-semibold text-white">Toplegen HQ</span>
        <span
          className="ms-auto inline-flex h-[18px] items-center rounded-[3px] px-1.5 text-[9.5px] font-bold uppercase tracking-[0.06em]"
          style={{ background: '#f59e0b', color: '#0a0c10' }}
        >
          Internal
        </span>
      </div>

      {/* Groups */}
      <div className="flex-1 overflow-y-auto px-2 py-2.5">
        {groups.map((group) => (
          <div key={group.title} className="mb-3.5">
            <div
              className="mb-0.5 px-2.5 py-1 text-[10px] font-semibold uppercase"
              style={{ color: 'var(--chrome-fg-dim)', letterSpacing: '0.07em' }}
            >
              {group.title}
            </div>
            {group.items.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  data-active={active}
                  className="internal-nav-row relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors"
                  style={{
                    background: active ? 'var(--chrome-active)' : 'transparent',
                    color: active ? '#fff' : 'var(--chrome-fg)',
                  }}
                >
                  {active && (
                    <span
                      aria-hidden
                      className="absolute top-1.5 bottom-1.5 w-0.5 rounded-sm"
                      style={{ insetInlineStart: 0, background: '#fff' }}
                    />
                  )}
                  <span
                    aria-hidden
                    className="flex h-4 w-4 items-center justify-center"
                    style={{ color: active ? '#fff' : 'var(--chrome-fg-dim)' }}
                  >
                    {item.icon}
                  </span>
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.badge != null && (
                    <span
                      className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-bold tabular-nums"
                      style={{
                        background: item.badgeTone === 'attention' ? '#f59e0b' : '#3b82f6',
                        color: '#0a0c10',
                      }}
                      aria-label={`${item.badge} ${item.label.toLowerCase()}`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </div>

      {/* Bottom — version + status indicator */}
      <div
        className="flex items-center justify-between px-3.5 py-2.5 text-[10.5px]"
        style={{
          borderTop: '1px solid var(--chrome-border)',
          color: 'var(--chrome-fg-dim)',
        }}
      >
        <span className="font-mono">{process.env.NEXT_PUBLIC_APP_VERSION ?? 'dev'}</span>
        <span className="inline-flex items-center gap-1">
          <span
            aria-hidden
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ background: '#10b981' }}
          />
          all systems normal
        </span>
      </div>
    </nav>
  );
}

/* ── Active item selection ─────────────────────────────────────────────── */

function pickActiveHref(
  hrefs: string[],
  pathname: string,
  searchParams: { get: (key: string) => string | null },
): string | null {
  let best: { href: string; specificity: number } | null = null;

  for (const href of hrefs) {
    const [hrefPath, hrefQuery] = href.split('?');
    if (!hrefPath) continue;

    // Special-case the dashboard root: only matches exactly.
    if (hrefPath === '/internal') {
      if (pathname === '/internal') {
        if (!best || best.specificity < 0) best = { href, specificity: 0 };
      }
      continue;
    }

    const pathMatches = pathname === hrefPath || pathname.startsWith(hrefPath + '/');
    if (!pathMatches) continue;

    // Verify all query params declared in href are present in the URL.
    let queryMatches = true;
    let specificity = 1; // pathname match
    if (hrefQuery) {
      const params = new URLSearchParams(hrefQuery);
      for (const [k, v] of params) {
        if (searchParams.get(k) !== v) {
          queryMatches = false;
          break;
        }
        specificity += 10;
      }
    }
    if (!queryMatches) continue;

    if (!best || specificity > best.specificity) {
      best = { href, specificity };
    }
  }

  return best?.href ?? null;
}

/* ── Inline icons (currentColor stroke, 16×16) ─────────────────────────── */

function svgProps() {
  return {
    width: 15,
    height: 15,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
}

function IconHome() {
  return (
    <svg {...svgProps()}>
      <path d="M2.5 7L8 2.5L13.5 7V13a1 1 0 01-1 1h-9a1 1 0 01-1-1V7z" />
      <path d="M6.5 14V9.5h3V14" />
    </svg>
  );
}
function IconDocs() {
  return (
    <svg {...svgProps()}>
      <path d="M4 1.5h5L12 4.5V14a.5.5 0 01-.5.5h-7a.5.5 0 01-.5-.5V2a.5.5 0 01.5-.5z" />
      <path d="M9 1.5V4.5H12" />
      <path d="M6 8h4M6 10.5h4" />
    </svg>
  );
}
function IconTicket() {
  return (
    <svg {...svgProps()}>
      <path d="M2 5.5a1 1 0 011-1h10a1 1 0 011 1v1.7a1.3 1.3 0 000 2.6v1.7a1 1 0 01-1 1H3a1 1 0 01-1-1V9.8a1.3 1.3 0 000-2.6V5.5z" />
      <path d="M6 4.5v7" strokeDasharray="1 1.5" />
    </svg>
  );
}
function IconCompany() {
  return (
    <svg {...svgProps()}>
      <path d="M2.5 14V3a.5.5 0 01.5-.5h6a.5.5 0 01.5.5v11" />
      <path d="M9.5 14V6.5h3.5a.5.5 0 01.5.5V14" />
      <path d="M2.5 14h11" />
      <path d="M5 5.5h2M5 8h2M5 10.5h2" />
    </svg>
  );
}
function IconHistory() {
  return (
    <svg {...svgProps()}>
      <path d="M2.5 8a5.5 5.5 0 105.5-5.5" />
      <path d="M2.5 4V8H6" />
      <path d="M8 5v3l2 1.5" />
    </svg>
  );
}
function IconChart() {
  return (
    <svg {...svgProps()}>
      <path d="M2.5 13.5h11" />
      <path d="M4 11V8M7 11V5M10 11V7M13 11V3" />
    </svg>
  );
}
function IconBell() {
  return (
    <svg {...svgProps()}>
      <path d="M3.5 11.5h9l-1.2-1.5a1 1 0 01-.3-.7V7a3 3 0 10-6 0v2.3a1 1 0 01-.3.7L3.5 11.5z" />
      <path d="M6.5 13a1.5 1.5 0 003 0" />
    </svg>
  );
}
function IconUser() {
  return (
    <svg {...svgProps()}>
      <circle cx="8" cy="5.5" r="2.5" />
      <path d="M2.5 13.5c0-2.485 2.462-4.5 5.5-4.5s5.5 2.015 5.5 4.5" />
    </svg>
  );
}
function IconLock() {
  return (
    <svg {...svgProps()}>
      <rect x="3" y="7.5" width="10" height="6" rx="1" />
      <path d="M5 7.5V5.5a3 3 0 016 0V7.5" />
    </svg>
  );
}
