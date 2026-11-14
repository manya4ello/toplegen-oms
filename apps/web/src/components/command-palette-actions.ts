/**
 * Command-palette action registry (FEAT-075 / Brief §2.4).
 *
 * Static dictionary of commands surfaced in the palette under the
 * "Commands" group and via the `>` prefix. Each command knows how to
 * execute itself given a router + a small runtime context.
 *
 * Adding new commands: append to `COMMAND_ACTIONS` below. The match score
 * is computed by `scoreCommand()` against the user's query — exact label
 * match wins, then label prefix, then keyword substring.
 *
 * Side-effects that touch DOM / cookies / fetch live in each command's
 * `run()`. The palette host owns the router; commands receive it as
 * argument so they don't reach into a global.
 */

import type { Router } from './command-palette-actions.types';

export interface CommandAction {
  id: string;
  /** Visible label, e.g. "Toggle theme — dusk". */
  label: string;
  /** Optional secondary text shown next to the label. */
  hint?: string;
  /** Search keywords beyond the label — match is case-insensitive substring. */
  keywords?: string[];
  /** Group label for the palette UI. */
  group: 'Navigate' | 'Create' | 'Theme' | 'Language' | 'Account' | 'Misc';
  /** Run the command. May open a route, set a cookie, fetch, etc. */
  run: (ctx: { router: Router }) => void | Promise<void>;
}

/* ── Helpers ───────────────────────────────────────────────────────────── */

function setCookie(name: string, value: string) {
  if (typeof document === 'undefined') return;
  document.cookie = `${name}=${value};path=/;max-age=31536000;SameSite=Lax`;
}

async function signOut() {
  if (typeof window === 'undefined') return;
  // The session cookie is HttpOnly so we can't clear it from JS — call the
  // existing logout helper. Both the regular and portal session endpoints
  // accept DELETE for symmetry with the cookie they set.
  await fetch('/api/session', { method: 'DELETE' }).catch(() => undefined);
  window.location.href = '/login';
}

/* ── Registry ──────────────────────────────────────────────────────────── */

export const COMMAND_ACTIONS: CommandAction[] = [
  // Navigation
  { id: 'nav.dashboard', group: 'Navigate', label: 'Go to Dashboard', keywords: ['home'], run: ({ router }) => router.push('/app') },
  { id: 'nav.inbox', group: 'Navigate', label: 'Go to Inbox', keywords: ['mail', 'messages'], run: ({ router }) => router.push('/app/inbox') },
  { id: 'nav.my-work', group: 'Navigate', label: 'Go to My Work', keywords: ['my', 'tasks', 'todo'], run: ({ router }) => router.push('/app/my-work') },
  { id: 'nav.rfqs', group: 'Navigate', label: 'Go to RFQs', keywords: ['requests', 'quotes'], run: ({ router }) => router.push('/app/rfqs') },
  { id: 'nav.quotations', group: 'Navigate', label: 'Go to Quotations', keywords: ['quotes', 'qt'], run: ({ router }) => router.push('/app/quotations') },
  { id: 'nav.orders', group: 'Navigate', label: 'Go to Sales Orders', keywords: ['so', 'sales'], run: ({ router }) => router.push('/app/sales-orders') },
  { id: 'nav.companies', group: 'Navigate', label: 'Go to Companies', keywords: ['customers', 'crm'], run: ({ router }) => router.push('/app/companies') },
  { id: 'nav.products', group: 'Navigate', label: 'Go to Products', keywords: ['catalog', 'sku'], run: ({ router }) => router.push('/app/products') },
  { id: 'nav.procurement', group: 'Navigate', label: 'Go to Procurement', keywords: ['po', 'purchase', 'suppliers'], run: ({ router }) => router.push('/app/procurement') },
  { id: 'nav.shipments', group: 'Navigate', label: 'Go to Shipments', keywords: ['logistics', 'delivery'], run: ({ router }) => router.push('/app/shipments') },
  { id: 'nav.trials', group: 'Navigate', label: 'Go to Trials', keywords: ['testing'], run: ({ router }) => router.push('/app/trials') },
  { id: 'nav.claims', group: 'Navigate', label: 'Go to Claims', keywords: ['returns', 'complaints'], run: ({ router }) => router.push('/app/claims') },
  { id: 'nav.reports', group: 'Navigate', label: 'Go to Reports', keywords: ['analytics', 'dashboard'], run: ({ router }) => router.push('/app/reports') },
  { id: 'nav.settings', group: 'Navigate', label: 'Go to Settings', run: ({ router }) => router.push('/app/settings/company') },

  // Create
  { id: 'create.rfq', group: 'Create', label: 'Create RFQ', keywords: ['new', 'request'], run: ({ router }) => router.push('/app/rfqs?create=1') },
  { id: 'create.quotation', group: 'Create', label: 'Create Quotation', keywords: ['new', 'quote'], run: ({ router }) => router.push('/app/quotations?create=1') },
  { id: 'create.order', group: 'Create', label: 'Create Sales Order', keywords: ['new', 'so'], run: ({ router }) => router.push('/app/sales-orders?create=1') },
  { id: 'create.company', group: 'Create', label: 'Create Company', keywords: ['new', 'customer', 'supplier'], run: ({ router }) => router.push('/app/companies?create=1') },
  { id: 'create.product', group: 'Create', label: 'Create Product', keywords: ['new', 'sku'], run: ({ router }) => router.push('/app/products?create=1') },

  // Theme
  { id: 'theme.light', group: 'Theme', label: 'Theme — Light', keywords: ['light', 'day'], run: () => { setCookie('theme', 'light'); window.location.reload(); } },
  { id: 'theme.dark', group: 'Theme', label: 'Theme — Dark', keywords: ['dark', 'night'], run: () => { setCookie('theme', 'dark'); window.location.reload(); } },
  { id: 'theme.dusk', group: 'Theme', label: 'Theme — Dusk', keywords: ['dusk', 'dim'], run: () => { setCookie('theme', 'dusk'); window.location.reload(); } },

  // Language
  { id: 'lang.en', group: 'Language', label: 'Language — English', keywords: ['en'], run: () => { setCookie('locale', 'en'); window.location.reload(); } },
  { id: 'lang.ru', group: 'Language', label: 'Language — Русский', keywords: ['ru', 'russian'], run: () => { setCookie('locale', 'ru'); window.location.reload(); } },
  { id: 'lang.he', group: 'Language', label: 'Language — עברית', keywords: ['he', 'hebrew'], run: () => { setCookie('locale', 'he'); window.location.reload(); } },

  // Account
  { id: 'account.profile', group: 'Account', label: 'Open my profile', keywords: ['settings'], run: ({ router }) => router.push('/app/settings/profile') },
  { id: 'account.signout', group: 'Account', label: 'Sign out', keywords: ['logout', 'log out', 'exit'], run: () => signOut() },
];

/* ── Matching ──────────────────────────────────────────────────────────── */

/**
 * Score a command against a free-form query. Higher = better match.
 *   100 — exact case-insensitive label match
 *    80 — label starts with the query
 *    60 — label substring match
 *    40 — keyword substring match
 *     0 — no match
 *
 * The palette host calls this for every command and keeps the top N at
 * score > 0.
 */
export function scoreCommand(cmd: CommandAction, query: string): number {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 0;
  const label = cmd.label.toLowerCase();
  if (label === q) return 100;
  if (label.startsWith(q)) return 80;
  if (label.includes(q)) return 60;
  for (const kw of cmd.keywords ?? []) {
    if (kw.toLowerCase().includes(q)) return 40;
  }
  return 0;
}

/** Top N commands matching the query, sorted by score then group order. */
export function searchCommands(query: string, limit = 8): CommandAction[] {
  if (query.trim().length === 0) return [];
  const scored = COMMAND_ACTIONS
    .map((cmd) => ({ cmd, score: scoreCommand(cmd, query) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.cmd);
}
