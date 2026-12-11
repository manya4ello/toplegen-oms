"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useSyncExternalStore, type ReactElement } from "react";
import { useLocale } from "@/components/providers";
import { useNavBadges } from "./nav-badges";
import { formatInboxUntriagedBadge } from "@/lib/work-counter-copy";
import { NAV_ROUTE_GROUPS, navGroupsForPermissions, navRouteLabel, type NavGroupKey, type NavIconName, type NavRoute } from "./nav-routes";

const COLLAPSE_KEY = "sidenav.collapsed";
const COLLAPSE_EVT = "sidenav-collapse-change";

function subscribeCollapse(cb: () => void) {
  window.addEventListener("storage", cb);
  window.addEventListener(COLLAPSE_EVT, cb);
  return () => {
    window.removeEventListener("storage", cb);
    window.removeEventListener(COLLAPSE_EVT, cb);
  };
}
function getCollapseSnapshot() {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}
function getCollapseServerSnapshot() {
  return false;
}


const CLOSED_GROUPS_KEY = "sidenav.closedGroups";
let unsavedGroups: string | undefined;

function closedGroupsSnapshot() {
  if (unsavedGroups !== undefined) return unsavedGroups;
  try {
    return localStorage.getItem(CLOSED_GROUPS_KEY) ?? "";
  } catch {
    return "";
  }
}

function setGroupClosed(key: NavGroupKey, closed: boolean) {
  const keys = new Set(closedGroupsSnapshot().split(",").filter(Boolean));
  if (keys.has(key) === closed) return;
  if (closed) keys.add(key);
  else keys.delete(key);
  const value = [...keys].join(",");
  try {
    localStorage.setItem(CLOSED_GROUPS_KEY, value);
    unsavedGroups = undefined;
  } catch {
    unsavedGroups = value;
  }
  window.dispatchEvent(new Event(COLLAPSE_EVT));
}

function serverGroupsSnapshot() { return ""; }

// Some detail screens live outside their visible parent URL.
const parentLinks: Record<string, string> = {
  "/app/contracts": "/app/companies",
  "/app/help/manual": "/app/support",
  "/app/users": "/app/settings/users",
  "/app/roles": "/app/settings/roles",
  "/app/my-tasks": "/app/my-work",
  "/app/settings/icount": "/app/settings/integrations",
  "/app/settings/qb-export": "/app/settings/integrations",
  "/app/settings/messenger": "/app/settings/integrations",
};

const groupIcons: Record<NavGroupKey, NavIconName> = {
  workspace: "work", sales: "invoice", procurement: "cube", catalog: "catalog",
  finance: "money", compliance: "shield", settings: "settings",
};
/* ────────────────────────────────────────────────────────────────────────
   Icon set — abstract, industry-neutral (design brief §5.9 / §1).
   Stroke 1.6, 16px default, currentColor.
   ──────────────────────────────────────────────────────────────────── */

const NAV_ICON: Record<NavIconName, ReactElement> = {
  alerts: svg(
    <>
      <path d="M6 10a6 6 0 0112 0v4l1.5 2.5h-15L6 14z" />
      <path d="M10 19a2 2 0 004 0" />
    </>,
  ),
  tasks: svg(
    <>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M8 9h8M8 13h5M8 17h8" />
    </>,
  ),
  work: svg(
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M8 3v4M16 3v4M3 10h18" />
    </>,
  ),
  inbox: svg(
    <>
      <path d="M4 5h16v10H4z" />
      <path d="M4 11h5l1 2h4l1-2h5" />
    </>,
  ),
  doc: svg(
    <>
      <path d="M7 3h8l4 4v14H7z" />
      <path d="M15 3v4h4" />
      <path d="M10 12h7M10 16h5" />
    </>,
  ),
  docs: svg(
    <>
      <path d="M8 2h7l4 4v13H8z" />
      <path d="M15 2v4h4" />
      <path d="M5 6v15h11" />
    </>,
  ),
  invoice: svg(
    <>
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </>,
  ),
  cube: svg(
    <>
      <path d="M12 2l9 5v10l-9 5-9-5V7z" />
      <path d="M3 7l9 5 9-5M12 12v10" />
    </>,
  ),
  alert: svg(
    <>
      <path d="M12 3l10 17H2z" />
      <path d="M12 10v5" />
      <circle cx="12" cy="18" r=".8" fill="currentColor" stroke="none" />
    </>,
  ),
  trial: svg(
    <>
      <path d="M9 3h6v3l4 6v6a3 3 0 01-3 3H8a3 3 0 01-3-3v-6l4-6z" />
      <path d="M9 12h6" />
    </>,
  ),
  building: svg(
    <>
      <rect x="4" y="4" width="16" height="16" rx="1" />
      <path d="M9 4v16M15 4v16M4 9h5M4 14h5M15 9h5M15 14h5" />
    </>,
  ),
  catalog: svg(
    <>
      <rect x="5" y="4" width="14" height="16" rx="1" />
      <path d="M9 8h6M9 12h6M9 16h4" />
    </>,
  ),
  tag: svg(
    <>
      <path d="M13 3H5v8l8 8 8-8z" />
      <circle cx="9" cy="9" r="1" />
    </>,
  ),
  money: svg(
    <>
      <rect x="3" y="6" width="18" height="12" rx="1" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M6 9v6M18 9v6" />
    </>,
  ),
  move: svg(
    <>
      <path d="M4 8h10l-3-3M20 16H10l3 3" />
    </>,
  ),
  chart: svg(
    <>
      <path d="M4 20V4" />
      <path d="M4 20h16" />
      <path d="M8 16v-5M12 16v-8M16 16v-3" />
    </>,
  ),
  shield: svg(
    <>
      <path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z" />
      <path d="M9 12l2 2 4-4" />
    </>,
  ),
  user: svg(
    <>
      <circle cx="12" cy="8" r="3.4" />
      <path d="M5 20c1-4 4-6 7-6s6 2 7 6" />
    </>,
  ),
  key: svg(
    <>
      <circle cx="7.5" cy="12.5" r="3.5" />
      <path d="M11 10l8-8M15 6l3 3M13 8l2 2" />
    </>,
  ),
  bell: svg(
    <>
      <path d="M6 10a6 6 0 0112 0v4l1.5 2.5h-15L6 14z" />
      <path d="M10 19a2 2 0 004 0" />
    </>,
  ),
  ticket: svg(
    <>
      <path d="M3 7v3a2 2 0 010 4v3h18v-3a2 2 0 010-4V7z" />
      <path d="M14 7v10" />
    </>,
  ),
  wiki: svg(
    <>
      <path d="M5 4h14v16H5z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>,
  ),
  settings: svg(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v2M12 19v2M5 5l1.5 1.5M17.5 17.5L19 19M3 12h2M19 12h2M5 19l1.5-1.5M17.5 6.5L19 5" />
    </>,
  ),
  fx: svg(
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M8 10h8M8 14h8" />
      <path d="M7 10l2-2M17 14l-2 2" />
    </>,
  ),
  vat: svg(
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M8 8l8 8M8 16l8-8" />
    </>,
  ),
  storage: svg(
    <>
      <rect x="3" y="5" width="18" height="4" rx="1" />
      <rect x="3" y="11" width="18" height="4" rx="1" />
      <rect x="3" y="17" width="18" height="2" rx="1" />
    </>,
  ),
  ai: svg(
    <>
      <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" />
    </>,
  ),
  brush: svg(
    <>
      <path d="M4 20l4-1 11-11-3-3L5 16z" />
      <path d="M14 6l3 3" />
    </>,
  ),
  users: svg(
    <>
      <circle cx="9" cy="8" r="3" />
      <path d="M3 20c1-3 3-5 6-5s5 2 6 5" />
      <circle cx="17" cy="9" r="2.4" />
      <path d="M21 20c-.5-2.4-2-4-4-4" />
    </>,
  ),
  plug: svg(
    <>
      <path d="M9 4v6h6V4" />
      <path d="M7 10h10v3a5 5 0 01-10 0z" />
      <path d="M12 18v3" />
    </>,
  ),
  panel: svg(
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>,
  ),
  collapse: svg(
    <>
      <path d="M11 6l-5 6 5 6M19 6l-5 6 5 6" />
    </>,
  ),
  expand: svg(
    <>
      <path d="M5 6l5 6-5 6M13 6l5 6-5 6" />
    </>,
  ),
};

function svg(children: ReactElement) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={{ flexShrink: 0 }}
    >
      {children}
    </svg>
  );
}

export function SideNav({
  userPermissions = [],
}: {
  userPermissions?: string[];
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const { locale, t } = useLocale();
  const navGroups = navGroupsForPermissions(userPermissions);
  const { getBadge } = useNavBadges();

  const collapsed = useSyncExternalStore(
    subscribeCollapse,
    getCollapseSnapshot,
    getCollapseServerSnapshot,
  );

  function toggle() {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? "0" : "1");
      window.dispatchEvent(new Event(COLLAPSE_EVT));
    } catch {
      /* ignore */
    }
  }

  const matchesPath = (item: NavRoute) => pathname === item.href ||
    (!item.exactMatchOnly && pathname.startsWith(item.href + "/"));
  const matchedGroup = NAV_ROUTE_GROUPS.flatMap(group =>
    group.items.filter(matchesPath).map(item => ({ key: group.key, item })),
  ).sort((a, b) => b.item.href.length - a.item.href.length)[0];
  const links = navGroups.flatMap(group => group.items);
  const matchedHref = matchedGroup?.item.href;
  const parentHref = matchedHref === "/app/settings/email"
    ? (params.get("scope") === "personal" ? "/app/settings/profile" : "/app/settings/integrations")
    : matchedHref && parentLinks[matchedHref];
  const activeHref = links.find(item => item.href === parentHref)?.href ??
    links.filter(matchesPath).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const activeGroup = navGroups.find(group => group.items.some(item => item.href === activeHref))?.key ??
    navGroups.find(group => group.key === matchedGroup?.key)?.key;

  const closedGroups = useSyncExternalStore(subscribeCollapse, closedGroupsSnapshot, serverGroupsSnapshot);
  useEffect(() => {
    if (activeGroup) setGroupClosed(activeGroup, false);
  }, [activeGroup, activeHref, pathname]);
  const widthClass = collapsed ? "w-14" : "w-14 md:w-52";

  return (
    <nav
      data-collapsed={collapsed ? "true" : "false"}
      className={`group/nav ${widthClass} relative shrink-0 flex flex-col border-e border-slate-200/80 bg-white py-3 dark:border-slate-800/80 dark:bg-slate-950 transition-[width] duration-150`}
      aria-label="Primary"
    >
      {/* Collapse toggle */}
      <button
        type="button"
        onClick={toggle}
        title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        className="mx-2 mb-2 hidden h-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 md:flex dark:hover:bg-slate-800 dark:hover:text-slate-200"
      >
        {NAV_ICON[collapsed ? "expand" : "collapse"]}
      </button>

      <div className="flex-1 overflow-x-hidden overflow-y-auto">
        {navGroups.map((group, gi) => {
          const expanded = !closedGroups.split(",").includes(group.key);
          const listId = "sidenav-items-" + group.key;
          const groupLabel = t.nav.groups[group.key];
          return (
            <div key={group.key} className={`${gi > 0 ? "mt-3" : ""}`}>
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={listId}
                aria-label={groupLabel}
                title={groupLabel}
                onClick={() => setGroupClosed(group.key, expanded)}
                className={`mb-1 flex h-7 w-full items-center justify-center gap-1 rounded-md px-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 ${collapsed ? "" : "md:justify-between md:px-3"}`}
              >
                <span aria-hidden className={collapsed ? "" : "md:hidden"}>{NAV_ICON[groupIcons[group.key]]}</span>
                {!collapsed && <span className="hidden truncate font-mono text-[10px] uppercase tracking-[0.16em] md:block">{groupLabel}</span>}
                <svg aria-hidden width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" className={expanded ? "" : "-rotate-90 rtl:rotate-90"}>
                  <path d="m2 4 4 4 4-4" />
                </svg>
              </button>
              <ul id={listId} hidden={!expanded} className={expanded ? "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 px-1.5" : "hidden"}>
                {group.items.map((item) => {
                  const label = navRouteLabel(t, item.labelKey);
                  // Active = exact match or sub-path. The previous "settings
                  // prefix shortcut" highlighted EVERY settings/* item when
                  // any settings page was open (BUG-110: 10+ items rendered
                  // as active simultaneously, looked like the sidebar broke).
                  const active = item.href === activeHref;
                  const badgeCount = getBadge(item.href);
                  const badgeLabel =
                    item.href === "/app/inbox"
                      ? formatInboxUntriagedBadge(locale, badgeCount)
                      : `${label}: ${badgeCount}`;
                  return (
                    <li key={item.href} className="min-w-0">
                      <Link
                        href={item.href}
                        title={label}
                        aria-current={active ? "page" : undefined}
                        aria-label={badgeCount > 0 ? badgeLabel : label}
                        className={`relative flex h-8 min-w-0 w-full items-center rounded-md px-2.5 text-[13px] font-medium transition ${
                          active
                            ? "bg-[var(--accent-tint)] text-[var(--accent)]"
                            : "text-slate-600 hover:bg-slate-100 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                        } ${collapsed ? "justify-center" : "justify-center md:justify-start md:gap-2.5"}`}
                      >
                        {active && (
                          <span
                            aria-hidden
                            className="absolute inset-y-1.5 start-0 w-0.5 rounded-full bg-[var(--accent)]"
                          />
                        )}
                        <span
                          className={
                            active ? "text-[var(--accent)]" : "text-slate-400"
                          }
                        >
                          {NAV_ICON[item.icon]}
                        </span>
                        {!collapsed && (
                          <>
                            <span className="hidden min-w-0 flex-1 truncate md:block">
                              {label}
                            </span>
                            {badgeCount > 0 && (
                              <span className="hidden shrink-0 md:inline-flex">
                                <SideBadge count={badgeCount} label={badgeLabel} />
                              </span>
                            )}
                            {badgeCount > 0 && (
                              <span
                                aria-hidden="true"
                                className="absolute end-1 top-1 h-1.5 w-1.5 rounded-full bg-rose-500 md:hidden"
                              />
                            )}
                          </>
                        )}
                        {collapsed && badgeCount > 0 && (
                          <span
                            aria-hidden="true"
                            className="absolute end-1 top-1 h-1.5 w-1.5 rounded-full bg-rose-500"
                          />
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </nav>
  );
}

function SideBadge({ count, label }: { count: number; label: string }) {
  const display = count > 99 ? "99+" : String(count);
  return (
    <span
      title={label}
      className="ms-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold tabular-nums leading-none text-white"
    >
      {display}
    </span>
  );
}
