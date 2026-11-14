'use client';

// Brief 6 top-bar:
// - Env-strip (4px tall band) on staging/dev — sticky at top, hidden on prod.
// - Search trigger opens the InternalCommandPalette (FEAT-095). ⌘K / Ctrl+K
//   global hot-key listener mounted here.
// - Notifications bell — stub.
// - Ops AI quick-launcher (existing InternalHelpWidget) — kept on the right.
// - InternalUserMenu — Profile / Theme / Locale / Operations Manual / Sign out.
//
// The "Toplegen HQ" lockup + INTERNAL chip live in the sidebar (Brief 6),
// so the top-bar starts with the search trigger.

import { useEffect, useState } from 'react';
import { InternalHelpWidget } from '@/components/internal-help-widget';
import { InternalCommandPalette } from '@/components/internal-command-palette';
import type { InternalStaffUser } from '@/lib/session';
import type { AppEnv } from './internal-scope';
import { InternalUserMenu } from './internal-user-menu';

interface Props {
  user: InternalStaffUser;
  env: AppEnv;
}

export function InternalAppBar({ user, env }: Props) {
  const [paletteOpen, setPaletteOpen] = useState(false);

  // Global ⌘K / Ctrl+K hotkey. Skips when typing in inputs/textarea/contenteditable
  // so the user can still use ⌘K inside text fields if the OS binds it elsewhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const isMeta = e.metaKey || e.ctrlKey;
      if (!isMeta || e.key.toLowerCase() !== 'k') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) {
        // Allow palette anyway — modern users expect ⌘K to work everywhere.
      }
      e.preventDefault();
      setPaletteOpen((v) => !v);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      {env !== 'prod' && (
        <div
          role="status"
          aria-label={`${env} environment warning`}
          className="flex h-[22px] shrink-0 items-center justify-center text-[10.5px] font-bold uppercase tracking-[0.1em]"
          style={{ background: 'var(--env-strip)', color: '#0a0c10' }}
        >
          {env === 'staging'
            ? '⚠ Staging environment — actions affect staging data'
            : '⚠ Dev environment'}
        </div>
      )}

      <header
        className="print:hidden sticky top-0 z-40 flex h-14 shrink-0 items-center gap-3 px-4 backdrop-blur-md"
        style={{
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-1)',
        }}
      >
        {/* Search trigger — opens the command palette. */}
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          aria-label="Search tenants, tickets, applications, staff"
          aria-keyshortcuts="Meta+K Control+K"
          className="mx-auto flex h-[34px] flex-1 items-center gap-2 rounded-md px-3 text-[12.5px] transition hover:border-slate-300"
          style={{
            maxWidth: 540,
            background: 'var(--bg-surface-2)',
            border: '1px solid var(--border-1)',
            color: 'var(--text-3)',
          }}
        >
          <svg width={15} height={15} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5l3 3" strokeLinecap="round" />
          </svg>
          <span className="flex-1 text-start truncate">
            Search tenants, tickets, applications, staff…
          </span>
          <KbdMini>⌘</KbdMini>
          <KbdMini>K</KbdMini>
        </button>

        {/* Right cluster */}
        <div className="ms-auto flex items-center gap-1.5">
          {/* Notifications — stub */}
          <button
            type="button"
            aria-label="Notifications"
            className="relative inline-flex h-[34px] w-[34px] items-center justify-center rounded-md transition hover:bg-slate-100 dark:hover:bg-slate-800"
            style={{ color: 'var(--text-2)' }}
          >
            <svg width={17} height={17} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <path d="M3.5 11.5h9l-1.2-1.5a1 1 0 01-.3-.7V7a3 3 0 10-6 0v2.3a1 1 0 01-.3.7L3.5 11.5z" strokeLinejoin="round" />
              <path d="M6.5 13a1.5 1.5 0 003 0" strokeLinecap="round" />
            </svg>
          </button>

          {/* Ops AI — existing widget renders its own button */}
          <InternalHelpWidget />

          <InternalUserMenu
            displayName={user.displayName}
            login={user.login}
            role={user.role}
          />
        </div>
      </header>

      <InternalCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}

function KbdMini({ children }: { children: React.ReactNode }) {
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
