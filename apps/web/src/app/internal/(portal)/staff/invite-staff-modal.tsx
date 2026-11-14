'use client';

// FEAT-094 — Invite staff modal triggered from the page header. Replaces the
// inline invite form. After API success, swaps to the SecretLinkModal showing
// the invite link (single-show) — operator copies, then closes manually.

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ModalShell, SecretLinkModal } from './modals';

export function InviteStaffButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-semibold text-white transition"
        style={{ background: 'var(--accent)' }}
      >
        <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M8 3v10M3 8h10" strokeLinecap="round" />
        </svg>
        Invite staff
      </button>
      {open && <InviteStaffModal onClose={() => setOpen(false)} />}
    </>
  );
}

function InviteStaffModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [login, setLogin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState<'staff' | 'super_admin'>('staff');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ inviteLink: string; emailSent: boolean } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/internal-proxy/admin/staff/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: login.trim(), displayName: displayName.trim(), role }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        inviteLink?: string;
        emailSent?: boolean;
        message?: string;
      };
      if (!res.ok || !data.inviteLink) {
        setError(data.message ?? 'Failed to create invite');
        return;
      }
      setResult({ inviteLink: data.inviteLink, emailSent: data.emailSent ?? false });
      router.refresh();
    } catch {
      setError('Network error');
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <SecretLinkModal
        title="Invite link generated"
        description={
          result.emailSent
            ? 'An email was sent automatically. The link below is also available if email delivery fails.'
            : 'Email could not be sent — share this link manually.'
        }
        secretLabel="Invite link"
        secretValue={result.inviteLink}
        warning="This link will not be shown again. It expires in 72 hours."
        onClose={onClose}
      />
    );
  }

  return (
    <ModalShell title="Invite staff member" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label
            className="mb-1 block text-[10.5px] font-semibold uppercase"
            style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
          >
            Login (email)
          </label>
          <input
            type="email"
            required
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            placeholder="e.g. john.smith@toplegen.com"
            className="w-full rounded-md px-3 py-2 text-[13px] outline-none"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
          />
        </div>
        <div>
          <label
            className="mb-1 block text-[10.5px] font-semibold uppercase"
            style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
          >
            Display name
          </label>
          <input
            type="text"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="e.g. John Smith"
            className="w-full rounded-md px-3 py-2 text-[13px] outline-none"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
          />
        </div>
        <div>
          <label
            className="mb-1 block text-[10.5px] font-semibold uppercase"
            style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
          >
            Role
          </label>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as 'staff' | 'super_admin')}
            className="w-full rounded-md px-3 py-2 text-[13px] outline-none capitalize"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
          >
            <option value="staff">Staff</option>
            <option value="super_admin">Super Admin</option>
          </select>
          <p className="mt-1 text-[11px]" style={{ color: 'var(--text-3)' }}>
            {role === 'super_admin'
              ? 'Full platform access — staff, tenants, audit, settings.'
              : 'Standard team member — read-only on critical operations.'}
          </p>
        </div>
        {error && (
          <p className="text-[12px]" style={{ color: 'var(--tone-critical-fg)' }}>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-full px-3 py-1.5 text-[12px]"
            style={{ color: 'var(--text-2)' }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
            style={{ background: 'var(--accent)' }}
          >
            {busy ? 'Sending…' : 'Send invite'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}
