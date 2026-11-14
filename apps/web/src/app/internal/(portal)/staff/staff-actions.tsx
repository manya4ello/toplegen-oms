'use client';

// FEAT-094 — Staff member action menu + supporting modals (edit, change role,
// delete-with-confirm, secret-link result for resend invite / reset password).
// Same API surface as the legacy users-table.tsx (kept identical PATCH/DELETE
// bodies) — only the presentation moved into the new design.

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ModalShell, SecretLinkModal } from './modals';

export interface StaffMember {
  id: string;
  login: string;
  displayName: string;
  role: string;
  isActive: boolean;
  pendingInvite: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

interface SecretResult {
  inviteLink?: string;
  resetLink?: string;
  emailSent?: boolean;
}

export function StaffActionMenu({
  user,
  isSelf,
}: {
  user: StaffMember;
  isSelf: boolean;
}) {
  const router = useRouter();
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modal, setModal] = useState<
    | null
    | { kind: 'edit' }
    | { kind: 'role' }
    | { kind: 'delete' }
    | { kind: 'secret'; title: string; description: string; secretLabel: string; secretValue: string; warning: string }
  >(null);

  useEffect(() => {
    if (!open) return;
    function onClick(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);

  async function callStaff<T extends SecretResult>(path: string, init: RequestInit = {}): Promise<T | null> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/staff/${user.id}${path}`, {
        headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) },
        ...init,
      });
      const data = (await res.json().catch(() => null)) as (T & { message?: string }) | null;
      if (!res.ok) {
        setError(data?.message ?? 'Failed');
        return null;
      }
      return data;
    } catch {
      setError('Network error');
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function resendInvite() {
    setOpen(false);
    const result = await callStaff<SecretResult>('/resend-invite', { method: 'POST' });
    if (result?.inviteLink) {
      setModal({
        kind: 'secret',
        title: 'Invite link generated',
        description: `Share this link with ${user.displayName} to complete onboarding.`,
        secretLabel: 'Invite link',
        secretValue: result.inviteLink,
        warning: 'This link will not be shown again. It expires in 72 hours.',
      });
    }
    router.refresh();
  }

  async function resetPassword() {
    setOpen(false);
    const result = await callStaff<SecretResult>('/reset-password', { method: 'POST' });
    if (result?.resetLink) {
      setModal({
        kind: 'secret',
        title: 'Reset link generated',
        description: `Share this link with ${user.displayName} to set a new password.`,
        secretLabel: 'Reset link',
        secretValue: result.resetLink,
        warning: 'This link will not be shown again. It expires in 24 hours.',
      });
    }
  }

  async function setActive(isActive: boolean) {
    setOpen(false);
    await callStaff('/status', { method: 'PATCH', body: JSON.stringify({ isActive }) });
    router.refresh();
  }

  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        aria-label="Actions"
        aria-haspopup="menu"
        aria-expanded={open}
        className="rounded-md p-1.5 transition hover:bg-slate-100 disabled:opacity-50 dark:hover:bg-slate-800"
        style={{ color: 'var(--text-3)' }}
      >
        <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <circle cx="8" cy="3.5" r="1" fill="currentColor" />
          <circle cx="8" cy="8" r="1" fill="currentColor" />
          <circle cx="8" cy="12.5" r="1" fill="currentColor" />
        </svg>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute end-0 top-full z-30 mt-1 w-48 overflow-hidden rounded-lg"
          style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            boxShadow: 'var(--shadow-pop)',
          }}
        >
          {user.pendingInvite && (
            <MenuItem onClick={resendInvite}>Resend invite</MenuItem>
          )}
          {!user.pendingInvite && user.isActive && (
            <MenuItem onClick={resetPassword}>Reset password</MenuItem>
          )}
          <MenuItem onClick={() => { setOpen(false); setModal({ kind: 'edit' }); }}>
            Edit name / email
          </MenuItem>
          {!isSelf && (
            <MenuItem onClick={() => { setOpen(false); setModal({ kind: 'role' }); }}>
              Change role
            </MenuItem>
          )}
          {!isSelf && user.isActive && (
            <MenuItem tone="warning" onClick={() => void setActive(false)}>
              Suspend
            </MenuItem>
          )}
          {!isSelf && !user.isActive && !user.pendingInvite && (
            <MenuItem tone="success" onClick={() => void setActive(true)}>
              Activate
            </MenuItem>
          )}
          {!isSelf && (
            <MenuItem
              tone="critical"
              divider
              onClick={() => { setOpen(false); setModal({ kind: 'delete' }); }}
            >
              Delete…
            </MenuItem>
          )}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="absolute end-0 top-full z-30 mt-1 w-64 rounded-md p-2 text-[11.5px]"
          style={{
            background: 'var(--tone-critical-bg)',
            color: 'var(--tone-critical-fg)',
            border: '1px solid var(--tone-critical-bd)',
          }}
        >
          {error}
        </div>
      )}

      {modal?.kind === 'edit' && (
        <EditProfileModal user={user} onClose={() => setModal(null)} onSaved={() => { setModal(null); router.refresh(); }} />
      )}
      {modal?.kind === 'role' && (
        <ChangeRoleModal user={user} onClose={() => setModal(null)} onSaved={() => { setModal(null); router.refresh(); }} />
      )}
      {modal?.kind === 'delete' && (
        <DeleteStaffModal user={user} onClose={() => setModal(null)} onDeleted={() => { setModal(null); router.refresh(); }} />
      )}
      {modal?.kind === 'secret' && (
        <SecretLinkModal
          title={modal.title}
          description={modal.description}
          secretLabel={modal.secretLabel}
          secretValue={modal.secretValue}
          warning={modal.warning}
          onClose={() => setModal(null)}
        />
      )}
    </div>
  );
}

function MenuItem({
  children,
  onClick,
  tone,
  divider,
}: {
  children: React.ReactNode;
  onClick: () => void;
  tone?: 'warning' | 'critical' | 'success';
  divider?: boolean;
}) {
  const color =
    tone === 'critical' ? 'var(--tone-critical-fg)' :
    tone === 'warning'  ? 'var(--tone-attention-fg)' :
    tone === 'success'  ? 'var(--tone-success-fg)' :
                          'var(--text-1)';
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className="block w-full px-3 py-2 text-start text-[12px] transition hover:bg-slate-50 dark:hover:bg-slate-800"
      style={{
        color,
        borderTop: divider ? '1px solid var(--border-1)' : undefined,
      }}
    >
      {children}
    </button>
  );
}

function EditProfileModal({
  user,
  onClose,
  onSaved,
}: {
  user: StaffMember;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [login, setLogin] = useState(user.login);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    const body: Record<string, string> = {};
    if (login.trim() !== user.login) body.login = login.trim();
    if (displayName.trim() !== user.displayName) body.displayName = displayName.trim();
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/staff/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setErr(data.message ?? 'Failed');
        return;
      }
      onSaved();
    } catch {
      setErr('Network error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell title="Edit user" onClose={onClose}>
      <div className="space-y-3">
        <Field label="Login (email)">
          <input
            type="email"
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            className="w-full rounded-md px-3 py-2 text-[13px] outline-none"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
          />
        </Field>
        <Field label="Display name">
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full rounded-md px-3 py-2 text-[13px] outline-none"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
          />
        </Field>
        {err && <p className="text-[12px]" style={{ color: 'var(--tone-critical-fg)' }}>{err}</p>}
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
            type="button"
            onClick={save}
            disabled={busy}
            className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
            style={{ background: 'var(--accent)' }}
          >
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function ChangeRoleModal({
  user,
  onClose,
  onSaved,
}: {
  user: StaffMember;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [role, setRole] = useState(user.role);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (role === user.role) {
      onClose();
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/staff/${user.id}/role`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setErr(data.message ?? 'Failed');
        return;
      }
      onSaved();
    } catch {
      setErr('Network error');
    } finally {
      setBusy(false);
    }
  }

  const ROLES = [
    { value: 'super_admin', label: 'Super Admin', detail: 'Full platform access — staff, tenants, audit, settings.' },
    { value: 'staff',       label: 'Staff',       detail: 'Standard team access — read-only on critical operations.' },
  ];

  return (
    <ModalShell title={`Change role · ${user.displayName}`} onClose={onClose}>
      <div className="space-y-2">
        {ROLES.map((r) => {
          const selected = role === r.value;
          return (
            <label
              key={r.value}
              className="flex cursor-pointer items-start gap-2 rounded-md p-3"
              style={{
                background: selected ? 'var(--accent-tint)' : 'var(--bg-surface)',
                border: `1px solid ${selected ? 'var(--accent-border)' : 'var(--border-1)'}`,
              }}
            >
              <input
                type="radio"
                name="role"
                value={r.value}
                checked={selected}
                onChange={(e) => setRole(e.target.value)}
                className="mt-0.5"
              />
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
                    {r.label}
                  </span>
                  <span className="font-mono text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                    {r.value}
                  </span>
                </div>
                <p className="mt-0.5 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                  {r.detail}
                </p>
              </div>
            </label>
          );
        })}
        {err && <p className="text-[12px]" style={{ color: 'var(--tone-critical-fg)' }}>{err}</p>}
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
            type="button"
            onClick={save}
            disabled={busy || role === user.role}
            className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
            style={{ background: 'var(--accent)' }}
          >
            {busy ? 'Saving…' : 'Apply'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

function DeleteStaffModal({
  user,
  onClose,
  onDeleted,
}: {
  user: StaffMember;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const matches = confirm.trim().toLowerCase() === user.login.toLowerCase();

  async function del() {
    if (!matches) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/staff/${user.id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmLogin: confirm.trim() }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setErr(data.message ?? 'Failed');
        return;
      }
      onDeleted();
    } catch {
      setErr('Network error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalShell title="Delete staff member" onClose={onClose}>
      <div
        className="mb-3 rounded-md p-3 text-[12px]"
        style={{
          background: 'var(--tone-critical-bg)',
          border: '1px solid var(--tone-critical-bd)',
          color: 'var(--tone-critical-fg)',
        }}
      >
        ⚠ This permanently removes <strong>{user.displayName}</strong> ({user.login}). This cannot be undone.
      </div>
      <Field
        label={
          <span>
            Type <code style={{ background: 'var(--bg-surface-2)', padding: '1px 4px', borderRadius: 3 }}>{user.login}</code> to confirm
          </span>
        }
      >
        <input
          type="text"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          autoFocus
          className="w-full rounded-md px-3 py-2 font-mono text-[13px] outline-none"
          style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
        />
      </Field>
      {err && <p className="mt-2 text-[12px]" style={{ color: 'var(--tone-critical-fg)' }}>{err}</p>}
      <div className="mt-4 flex justify-end gap-2">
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
          type="button"
          onClick={del}
          disabled={!matches || busy}
          className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
          style={{ background: 'var(--tone-critical-fg)' }}
        >
          {busy ? 'Deleting…' : 'Delete permanently'}
        </button>
      </div>
    </ModalShell>
  );
}

function Field({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div>
      <div
        className="mb-1 text-[10.5px] font-semibold uppercase"
        style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
      >
        {label}
      </div>
      {children}
    </div>
  );
}
