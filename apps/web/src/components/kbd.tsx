/**
 * Kbd — keyboard shortcut chip. Used in palette footers, hover hints.
 * Design handoff (`primitives.jsx`): mono 10.5px, 18×min height, surface-2 bg,
 * border-2 with double-bottom for the physical-key feel.
 */

import type { ReactNode } from 'react';

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 18,
        height: 18,
        padding: '0 5px',
        fontSize: 10.5,
        fontWeight: 500,
        fontFamily: 'var(--font-plex-mono), ui-monospace, Menlo, monospace',
        border: '1px solid var(--border-2)',
        borderBottomWidth: 2,
        borderRadius: 3,
        background: 'var(--bg-surface-2)',
        color: 'var(--text-2)',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </kbd>
  );
}
