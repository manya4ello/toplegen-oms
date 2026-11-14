'use client';

// FEAT-094 — shared modals used by both Applications and Staff pages.
// `SecretLinkModal` shows a one-time-display secret (temp password / invite
// link / reset link) with a copy-to-clipboard button. The modal does NOT
// auto-close — operator dismisses it after copying.

import { useEffect, useState, type ReactNode } from 'react';

export function ModalShell({
  title,
  onClose,
  children,
  width = 480,
  preventBackdropClose = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
  /** When true, clicking the backdrop is ignored (use for single-show secrets). */
  preventBackdropClose?: boolean;
}) {
  // Esc closes (matches workspace pattern).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(15,23,42,0.55)' }}
      onClick={preventBackdropClose ? undefined : onClose}
    >
      <div
        className="w-full overflow-hidden rounded-lg"
        style={{
          maxWidth: width,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-1)',
          boxShadow: 'var(--shadow-pop)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center justify-between px-5 py-3.5"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          <h3 className="text-[14px] font-semibold" style={{ color: 'var(--text-1)' }}>
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1 transition hover:bg-slate-100 dark:hover:bg-slate-800"
            style={{ color: 'var(--text-3)' }}
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

interface SecretLinkModalProps {
  title: string;
  description?: string;
  /** Optional metadata rendered above the secret box (e.g. "Tenant: Acme · Login: a@b.c") */
  metadata?: ReactNode;
  secretLabel: string;
  secretValue: string;
  /** Helper line under the secret (e.g. "This password will not be shown again."). */
  warning: string;
  onClose: () => void;
}

export function SecretLinkModal({
  title,
  description,
  metadata,
  secretLabel,
  secretValue,
  warning,
  onClose,
}: SecretLinkModalProps) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(secretValue);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be unavailable; fallback: select the input.
    }
  }

  return (
    <ModalShell title={title} onClose={onClose} preventBackdropClose>
      {description && (
        <p className="mb-3 text-[13px]" style={{ color: 'var(--text-2)' }}>
          {description}
        </p>
      )}

      {metadata && (
        <div
          className="mb-3 rounded-md p-3 text-[12.5px]"
          style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}
        >
          {metadata}
        </div>
      )}

      <div className="mb-2 text-[10.5px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
        {secretLabel}
      </div>
      <div className="flex gap-2">
        <input
          readOnly
          value={secretValue}
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 flex-1 rounded-md px-2.5 py-2 font-mono text-[12px]"
          style={{
            background: 'var(--bg-surface-2)',
            border: '1px solid var(--border-1)',
            color: 'var(--text-1)',
          }}
        />
        <button
          type="button"
          onClick={copy}
          className="shrink-0 rounded-md px-3 py-2 text-[12px] font-semibold text-white transition"
          style={{ background: copied ? 'var(--tone-success-fg)' : 'var(--accent)' }}
        >
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>

      <div
        className="mt-3 rounded-md p-3 text-[12px]"
        style={{
          background: 'var(--tone-attention-bg)',
          border: '1px solid var(--tone-attention-bd)',
          color: 'var(--tone-attention-fg)',
        }}
      >
        ⚠ {warning}
      </div>

      <div className="mt-4 flex justify-end">
        <button
          type="button"
          onClick={onClose}
          className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white transition"
          style={{ background: 'var(--accent)' }}
        >
          Done
        </button>
      </div>
    </ModalShell>
  );
}
