'use client';

// User menu for the internal portal. Mirrors the tenant UserMenu shape but
// targets the internal auth contour (/api/internal-auth/logout, /internal/login)
// and surfaces Profile + Operations Manual links — they were removed from the
// sidebar in Brief 6 and now live here.

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Avatar } from '@/components/avatar';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ThemeSwitcher } from '@/components/theme-switcher';
import { useLocale } from '@/components/providers';

interface Props {
  displayName: string;
  login: string;
  role: string;
}

export function InternalUserMenu({ displayName, login, role }: Props) {
  const router = useRouter();
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  async function handleLogout() {
    setSigningOut(true);
    setOpen(false);
    try {
      await fetch('/api/internal-auth/logout', { method: 'POST' });
    } finally {
      router.push('/internal/login');
      router.refresh();
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-label="Internal user menu"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 rounded-md p-1 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 dark:hover:bg-slate-800"
      >
        <Avatar name={displayName} size="sm" />
        <div className="hidden text-start leading-tight sm:block">
          <div className="max-w-[140px] truncate text-xs font-semibold text-slate-800 dark:text-slate-100">
            {displayName}
          </div>
          <div className="truncate text-[10.5px] text-slate-500 dark:text-slate-400">{role}</div>
        </div>
        <svg
          className={`hidden h-3.5 w-3.5 text-slate-400 transition-transform duration-200 sm:block ${open ? 'rotate-180' : ''}`}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden
        >
          <path d="M2 4l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          dir="ltr"
          className="fixed end-4 top-14 z-[200] mt-1 w-72 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-[0_16px_48px_rgba(15,23,42,0.14)] dark:border-slate-700 dark:bg-slate-900 dark:shadow-[0_16px_48px_rgba(0,0,0,0.40)]"
        >
          <div className="flex items-start gap-3.5 px-4 py-4">
            <Avatar name={displayName} size="lg" />
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="truncate font-semibold leading-snug text-slate-950 dark:text-slate-100">
                {displayName}
              </p>
              <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">{login}</p>
              <div className="mt-2">
                <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                  {role}
                </span>
              </div>
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-700/60" />

          <div className="space-y-3 px-4 py-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {t.theme.label}
              </span>
              <ThemeSwitcher />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {t.locale.label}
              </span>
              <LanguageSwitcher variant="workspace" />
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-700/60" />

          <div className="px-3 pt-2">
            <Link
              href="/internal/settings/profile"
              onClick={() => setOpen(false)}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <svg className="h-4 w-4 flex-shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <circle cx="8" cy="5.5" r="2.5" strokeLinecap="round" />
                <path d="M2.5 13.5c0-2.485 2.462-4.5 5.5-4.5s5.5 2.015 5.5 4.5" strokeLinecap="round" />
              </svg>
              Profile
            </Link>
            <Link
              href="/internal/help/manual"
              onClick={() => setOpen(false)}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            >
              <svg className="h-4 w-4 flex-shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <path d="M3 2.5h7a2 2 0 012 2v9H5a2 2 0 01-2-2v-9z" strokeLinejoin="round" />
                <path d="M3 11.5a2 2 0 012-2h7" strokeLinecap="round" />
                <path d="M5.5 5.5h5M5.5 7.5h3" strokeLinecap="round" />
              </svg>
              Operations Manual
            </Link>
          </div>

          <div className="mt-2 border-t border-slate-100 dark:border-slate-700/60" />

          <div className="px-3 py-2">
            <button
              type="button"
              role="menuitem"
              onClick={handleLogout}
              disabled={signingOut}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium text-text-2 transition hover:bg-tone-critical-bg hover:text-tone-critical-fg disabled:cursor-not-allowed disabled:opacity-60"
            >
              <svg className="h-4 w-4 flex-shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <path
                  d="M10 2h3a1 1 0 011 1v10a1 1 0 01-1 1h-3M6.5 11L10 8l-3.5-3M10 8H2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {signingOut ? t.logout.pending : t.logout.button}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
