'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useKeyboardShortcuts, type ShortcutMap } from '@/hooks/use-keyboard-shortcuts';

/**
 * Global keyboard shortcuts + cheat-sheet overlay (design brief §5.6 / §2.1).
 *
 * Mounts in the AppLayout once. Wires global g-prefix navigation, ⌘K hooks
 * (existing GlobalSearch already handles ⌘K — we don't override), and `?`
 * to toggle the cheat-sheet. Per-page shortcuts (j/k/x/c on lists) are
 * declared by individual pages with their own useKeyboardShortcuts call.
 */

const GROUPS = [
  {
    label: 'Navigate',
    items: [
      { keys: ['g', 'h'], desc: 'Home' },
      { keys: ['g', 'i'], desc: 'Inbox' },
      { keys: ['g', 'm'], desc: 'My work' },
      { keys: ['g', 't'], desc: 'My tasks' },
      { keys: ['g', 'r'], desc: 'RFQs' },
      { keys: ['g', 'q'], desc: 'Quotations' },
      { keys: ['g', 'o'], desc: 'Orders' },
      { keys: ['g', 's'], desc: 'Shipments' },
      { keys: ['g', 'a'], desc: 'Alerts' },
      { keys: ['g', 'c'], desc: 'Companies' },
      { keys: ['g', 'p'], desc: 'Products' },
      { keys: ['g', 'b'], desc: 'Balances' },
    ],
  },
  {
    label: 'Global',
    items: [
      { keys: ['⌘', 'K'], desc: 'Open command palette / search' },
      { keys: ['?'], desc: 'Show this shortcut sheet' },
      { keys: ['Esc'], desc: 'Close dialog / clear selection' },
    ],
  },
  {
    label: 'In list views',
    items: [
      { keys: ['j'], desc: 'Next row' },
      { keys: ['k'], desc: 'Previous row' },
      { keys: ['x'], desc: 'Toggle row selection' },
      { keys: ['Space'], desc: 'Peek (open drawer preview)' },
      { keys: ['Enter'], desc: 'Open record' },
      { keys: ['c'], desc: 'Create new' },
      { keys: ['f'], desc: 'Focus filter' },
      { keys: ['/'], desc: 'Focus search' },
    ],
  },
];

export function KeyboardShortcutsOverlay() {
  const router = useRouter();
  const [showSheet, setShowSheet] = useState(false);

  const map: ShortcutMap = {
    'g h': () => router.push('/app'),
    'g i': () => router.push('/app/inbox'),
    'g m': () => router.push('/app/my-work'),
    'g t': () => router.push('/app/my-tasks'),
    'g r': () => router.push('/app/rfqs'),
    'g q': () => router.push('/app/quotations'),
    'g o': () => router.push('/app/sales-orders'),
    'g s': () => router.push('/app/shipments'),
    'g a': () => router.push('/app/alerts'),
    'g c': () => router.push('/app/companies'),
    'g p': () => router.push('/app/products'),
    'g b': () => router.push('/app/balances'),
    '?':   () => setShowSheet((v) => !v),
  };

  useKeyboardShortcuts(map);

  // Esc closes the sheet
  useEffect(() => {
    if (!showSheet) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowSheet(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showSheet]);

  if (!showSheet) return null;

  return (
    <div
      role="dialog"
      aria-label="Keyboard shortcuts"
      onClick={(e) => { if (e.target === e.currentTarget) setShowSheet(false); }}
      className="fixed inset-0 z-[100] flex items-start justify-center pt-[8vh]"
      style={{ background: 'rgba(10, 14, 24, 0.45)' }}
    >
      <div
        className="w-full max-w-2xl overflow-hidden rounded-lg shadow-2xl"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        <header className="flex items-center justify-between px-5 py-3" style={{ borderBottom: '1px solid var(--border-1)' }}>
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-1)' }}>Keyboard shortcuts</h2>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setShowSheet(false)}
            className="rounded-md p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            style={{ color: 'var(--text-3)' }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </header>
        <div className="grid gap-6 p-5 sm:grid-cols-2">
          {GROUPS.map((g) => (
            <section key={g.label}>
              <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.18em]" style={{ color: 'var(--text-3)' }}>
                {g.label}
              </h3>
              <ul className="space-y-1.5">
                {g.items.map((it) => (
                  <li key={g.label + it.desc} className="flex items-center justify-between gap-3 text-[13px]" style={{ color: 'var(--text-2)' }}>
                    <span>{it.desc}</span>
                    <span className="flex items-center gap-1">
                      {it.keys.map((k, idx) => (
                        <kbd
                          key={idx}
                          className="mono rounded border px-1.5 py-0.5 text-[11px] font-medium"
                          style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)', color: 'var(--text-1)' }}
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <footer className="px-5 py-3 text-center text-[11px]" style={{ borderTop: '1px solid var(--border-1)', background: 'var(--bg-surface-2)', color: 'var(--text-3)' }}>
          Press <kbd className="mono mx-1 rounded border px-1 py-0.5 text-[10px]" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}>?</kbd> anywhere to toggle this sheet
        </footer>
      </div>
    </div>
  );
}
