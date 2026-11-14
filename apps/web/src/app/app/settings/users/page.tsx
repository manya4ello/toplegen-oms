'use client';

import { useState, useEffect, Fragment, useReducer, useRef } from 'react';
import Link from 'next/link';
import { IdentityPanel } from './identity-panel';
import { identityCopy } from './identity-copy';
import { CredentialsPanel } from './credentials-panel';
import { credentialsCopy } from './credentials-copy';
import { ROLE_LABEL } from '@/lib/labels';
import { useLocale } from '@/components/providers';
import {
  INITIAL_INVITE_FORM_STATE,
  inviteFormReducer,
} from './invite-form-state';

interface ManagedUserSummary {
  id: string;
  login: string;
  email: string | null;
  displayName: string;
  roles: string[];
  permissions: string[];
  isActive: boolean;
  lastLoginAt: string | null;
  hasInvitePending?: boolean;
  principalType?: 'human' | 'ai' | 'service';
}

interface CurrentActor {
  id: string;
  principalType?: 'human' | 'ai' | 'service';
  permissions: string[];
}

interface RoleCatalogItem {
  code: string;
  displayName: string;
  description: string;
  permissions: string[];
  isSystem: boolean;
  assignedUsersCount: number;
}

async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`/api/proxy${path}`, options);
  if (!res.ok) {
    const err = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(err?.message ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function UsersSettingsPage() {
  const { t, locale } = useLocale();
  const p = t.pages.settings.users;

  const [users, setUsers] = useState<ManagedUserSummary[]>([]);
  const [roles, setRoles] = useState<RoleCatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Invite form state
  const [addEmail, setAddEmail] = useState('');
  const [addDisplayName, setAddDisplayName] = useState('');
  const [addRoles, setAddRoles] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [{ isOpen: showAddForm, inviteLink }, dispatchInviteForm] = useReducer(
    inviteFormReducer,
    INITIAL_INVITE_FORM_STATE,
  );
  const addEmailRef = useRef<HTMLInputElement>(null);

  // Edit roles state
  const [editRolesUserId, setEditRolesUserId] = useState<string | null>(null);
  const [editRoleSelection, setEditRoleSelection] = useState<string[]>([]);
  const [savingRoles, setSavingRoles] = useState(false);

  // Toggle active state
  const [togglingId, setTogglingId] = useState<string | null>(null);

  // Resend invite state
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [resendResult, setResendResult] = useState<{ userId: string; url: string } | null>(null);
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [identityUserId, setIdentityUserId] = useState<string | null>(null);
  const [credentialsUserId, setCredentialsUserId] = useState<string | null>(null);
  const [currentActor, setCurrentActor] = useState<CurrentActor | null>(null);
  const credentialsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const canManageCredentials = currentActor !== null &&
    (!currentActor.principalType || currentActor.principalType === 'human') &&
    currentActor.permissions.includes('users.manage');
  const credentialsUser = canManageCredentials ? users.find(user => user.id === credentialsUserId &&
    user.id !== currentActor?.id && (!user.principalType || user.principalType === 'human')) : undefined;

  // Delete state
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([
      apiFetch<{ items: ManagedUserSummary[] }>('/users'),
      apiFetch<{ items: RoleCatalogItem[] }>('/roles'),
    ])
      .then(([usersRes, rolesRes]) => {
        setUsers(usersRes.items);
        setRoles(rolesRes.items);
      })
      .catch((err: unknown) => {
        setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load data.' });
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    let current = true;
    void apiFetch<{ user: CurrentActor }>('/auth/me', { cache: 'no-store' })
      .then(result => { if (current) setCurrentActor(result.user); })
      .catch(() => { if (current) setCurrentActor(null); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (showAddForm && !inviteLink) {
      addEmailRef.current?.focus();
    }
  }, [inviteLink, showAddForm]);

  function clearMessage() {
    setMessage(null);
  }

  function toggleAddRole(code: string, selection: string[], setSelection: (v: string[]) => void) {
    setSelection(selection.includes(code) ? selection.filter((r) => r !== code) : [...selection, code]);
  }

  function resetInviteDraft() {
    setAddEmail('');
    setAddDisplayName('');
    setAddRoles([]);
  }

  function openInviteForm() {
    resetInviteDraft();
    dispatchInviteForm({ type: 'open' });
    clearMessage();
  }

  function closeInviteForm() {
    resetInviteDraft();
    dispatchInviteForm({ type: 'close' });
    clearMessage();
  }

  async function handleInviteUser() {
    if (!addEmail.trim()) {
      setMessage({ type: 'err', text: p.emailRequired });
      return;
    }
    setAdding(true);
    clearMessage();
    try {
      const result = await apiFetch<{ inviteUrl: string; user: ManagedUserSummary }>('/users/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: addEmail.trim(),
          displayName: addDisplayName.trim() || undefined,
          roles: addRoles,
        }),
      });
      setUsers((prev) => [...prev, result.user]);
      dispatchInviteForm({ type: 'created', inviteLink: result.inviteUrl });
      setAddEmail('');
      setAddDisplayName('');
      setAddRoles([]);
    } catch (err: unknown) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : p.inviteFailed });
    } finally {
      setAdding(false);
    }
  }

  function openEditRoles(user: ManagedUserSummary) {
    setEditRolesUserId(user.id);
    setEditRoleSelection([...user.roles]);
    clearMessage();
  }

  function closeEditRoles() {
    setEditRolesUserId(null);
    setEditRoleSelection([]);
  }

  async function handleSaveRoles(userId: string) {
    setSavingRoles(true);
    clearMessage();
    try {
      const res = await apiFetch<{ user: ManagedUserSummary }>(`/users/${userId}/roles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roles: editRoleSelection }),
      });
      setUsers((prev) => prev.map((u) => (u.id === userId ? res.user : u)));
      closeEditRoles();
      setMessage({ type: 'ok', text: 'Roles updated.' });
    } catch (err: unknown) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update roles.' });
    } finally {
      setSavingRoles(false);
    }
  }

  async function handleDeleteUser(user: ManagedUserSummary) {
    if (!confirm(`Delete user "${user.displayName}" (${user.login})? If mailbox history must be retained, the account will be deactivated instead.`)) return;
    setDeletingId(user.id);
    clearMessage();
    try {
      const result = await apiFetch<{
        ok: true;
        disposition: 'deleted' | 'deactivated';
      }>(`/users/${user.id}`, { method: 'DELETE' });
      if (result.disposition === 'deactivated') {
        setUsers((prev) =>
          prev.map((entry) =>
            entry.id === user.id
              ? { ...entry, isActive: false, hasInvitePending: false }
              : entry,
          ),
        );
        setMessage({
          type: 'ok',
          text: `User "${user.displayName}" deactivated. Mailbox access history was retained.`,
        });
      } else {
        setUsers((prev) => prev.filter((entry) => entry.id !== user.id));
        setMessage({ type: 'ok', text: `User "${user.displayName}" deleted.` });
      }
    } catch (err: unknown) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to delete user.' });
    } finally {
      setDeletingId(null);
    }
  }

  async function handleResendInvite(user: ManagedUserSummary) {
    setResendingId(user.id);
    setResendResult(null);
    clearMessage();
    try {
      const res = await apiFetch<{ inviteUrl: string }>(`/users/${user.id}/resend-invite`, { method: 'POST' });
      setResendResult({ userId: user.id, url: res.inviteUrl });
    } catch (err: unknown) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to resend invite.' });
    } finally {
      setResendingId(null);
    }
  }

  async function handleResetPassword(user: ManagedUserSummary) {
    if (resettingId !== null) return;
    if (!user.email || !confirm(p.resetConfirm.replace('{name}', user.displayName).replace('{email}', user.email))) return;
    setResettingId(user.id);
    clearMessage();
    try {
      const result = await apiFetch<{ ok: boolean }>(`/users/${user.id}/reset-password`, { method: 'POST' });
      if (!result.ok) throw new Error('Reset request was not accepted.');
      setMessage({ type: 'ok', text: p.resetRequested });
    } catch (err: unknown) {
      setMessage({ type: 'err', text: `${p.resetUnconfirmed} ${err instanceof Error ? err.message : ''}`.trim() });
    } finally {
      setResettingId(null);
    }
  }

  async function handleToggleActive(user: ManagedUserSummary) {
    setTogglingId(user.id);
    clearMessage();
    try {
      const res = await apiFetch<{ user: ManagedUserSummary }>(`/users/${user.id}/active`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !user.isActive }),
      });
      setUsers((prev) => prev.map((u) => (u.id === user.id ? res.user : u)));
      setMessage({ type: 'ok', text: `User "${res.user.displayName}" ${res.user.isActive ? 'activated' : 'deactivated'}.` });
    } catch (err: unknown) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update status.' });
    } finally {
      setTogglingId(null);
    }
  }

  return (
    <main className="page-bg min-h-screen min-w-0 w-full px-4 py-8 text-slate-950 dark:text-slate-100 sm:px-6">
      <section className="mx-auto grid min-w-0 w-full max-w-5xl gap-6">

        {/* Header */}
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.eyebrow}</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{p.heading}</h1>
            <p className="mt-1 text-sm text-text-3">{p.subtitle}</p>
          </div>
          <Link
            href="/app"
            className="onboarding-task-hide w-fit rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
          >
            {p.backLink}
          </Link>
        </header>

        {/* Message */}
        {message && (
          <div
            className={`rounded-lg border px-5 py-3 text-sm font-medium ${
              message.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-700'
            }`}
          >
            {message.text}
          </div>
        )}

        {/* Users list */}
        <article className="min-w-0 w-full rounded-lg card-surface border p-4 sm:p-6">
          <div className="flex items-center justify-between">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.allUsers}</p>
            <button
              type="button"
              onClick={showAddForm ? closeInviteForm : openInviteForm}
              className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
            >
              {showAddForm ? p.closeForm : p.addUser}
            </button>
          </div>

          {identityUserId && <IdentityPanel key={identityUserId} userId={identityUserId} />}
          {credentialsUser && <CredentialsPanel key={credentialsUser.id} userId={credentialsUser.id} userName={credentialsUser.displayName} onClose={() => {
            setCredentialsUserId(null);
            credentialsTriggerRef.current?.focus();
          }} />}
          {loading ? (
            <p className="mt-6 text-sm text-text-3">{p.loadingUsers}</p>
          ) : (
            <div className="mt-4 min-w-0 w-full max-w-full overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border-1 text-start text-xs font-medium uppercase tracking-wide text-text-3">
                    <th className="pb-2 pe-4">{p.colNameLogin}</th>
                    <th className="pb-2 pe-4">{p.colEmail}</th>
                    <th className="pb-2 pe-4">{p.colRoles}</th>
                    <th className="pb-2 pe-4">{p.colStatus}</th>
                    <th className="pb-2 pe-4">{p.colLastLogin}</th>
                    <th className="pb-2">{p.colActions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-1">
                  {users.map((user) => (
                    <Fragment key={user.id}>
                      <tr className="align-top">
                        <td className="py-3 pe-4">
                          <p className="font-medium text-text-1">{user.displayName}</p>
                          <p className="text-xs text-text-3">{user.login}</p>
                        </td>
                        <td className="py-3 pe-4 text-text-2">{user.email ?? '—'}</td>
                        <td className="py-3 pe-4">
                          <div className="flex flex-wrap gap-1">
                            {user.roles.length === 0 ? (
                              <span className="text-xs text-text-3">{p.noRoles}</span>
                            ) : (
                              user.roles.map((r) => (
                                <span
                                  key={r}
                                  className="rounded-full border border-border-1 bg-surface-2 px-2 py-0.5 text-xs text-text-2"
                                >
                                  {ROLE_LABEL[r] ?? r}
                                </span>
                              ))
                            )}
                          </div>
                        </td>
                        <td className="py-3 pe-4">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                              user.isActive
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {user.isActive ? p.statusActive : p.statusInactive}
                          </span>
                        </td>
                        <td className="py-3 pe-4 text-xs text-text-3">{formatDate(user.lastLoginAt)}</td>
                        <td className="py-3">
                          <div className="flex flex-wrap gap-2">
                            <button type="button" data-identity-user={user.id} aria-expanded={identityUserId === user.id} onClick={() => setIdentityUserId(identityUserId === user.id ? null : user.id)} className="min-h-11 rounded-md border border-border-1 px-3 text-xs text-text-1 focus-visible:outline focus-visible:outline-2">{identityCopy[locale].title}</button>
                            {canManageCredentials && user.id !== currentActor?.id && (!user.principalType || user.principalType === 'human') && <button type="button" aria-expanded={credentialsUserId === user.id} aria-controls={credentialsUserId === user.id ? `credentials-${user.id}` : undefined} onClick={event => {
                              credentialsTriggerRef.current = event.currentTarget;
                              setCredentialsUserId(credentialsUserId === user.id ? null : user.id);
                            }} className="min-h-11 rounded-md border border-border-2 bg-surface px-3 text-xs font-medium text-text-1 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{credentialsCopy[locale].title}</button>}
                            <button
                              type="button"
                              onClick={() =>
                                editRolesUserId === user.id ? closeEditRoles() : openEditRoles(user)
                              }
                              className="rounded-full border border-border-1 px-3 py-1 text-xs font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
                            >
                              {editRolesUserId === user.id ? p.cancelEditRoles : p.editRoles}
                            </button>
                            <button
                              type="button"
                              disabled={togglingId === user.id}
                              onClick={() => handleToggleActive(user)}
                              className={`rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50 ${
                                user.isActive
                                  ? 'border-red-200 bg-white text-red-600 hover:border-red-400 hover:bg-red-50 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300 dark:hover:bg-red-950/50'
                                  : 'border-emerald-200 bg-white text-emerald-700 hover:border-emerald-400 hover:bg-emerald-50 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-300 dark:hover:bg-emerald-950/50'
                              }`}
                            >
                              {togglingId === user.id
                                ? '…'
                                : user.isActive
                                ? p.deactivate
                                : p.activate}
                            </button>
                            {user.hasInvitePending && (
                              <button
                                type="button"
                                disabled={resendingId === user.id}
                                onClick={() => handleResendInvite(user)}
                                className="rounded-full border border-amber-200 bg-white px-3 py-1 text-xs font-medium text-amber-700 transition hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/50"
                              >
                                {resendingId === user.id ? '…' : 'Resend invite'}
                              </button>
                            )}
                            {user.isActive && user.email && !user.hasInvitePending && (
                              <button
                                type="button"
                                disabled={resettingId !== null}
                                onClick={() => handleResetPassword(user)}
                                className="rounded-full border border-border-1 px-3 py-1 text-xs font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 disabled:opacity-50"
                              >
                                {resettingId === user.id ? p.resetRequesting : p.resetPassword}
                              </button>
                            )}
                            {!user.lastLoginAt && (
                              <button
                                type="button"
                                disabled={deletingId === user.id}
                                onClick={() => handleDeleteUser(user)}
                                className="rounded-full border border-border-1 px-3 py-1 text-xs font-medium text-text-3 transition hover:border-red-300 hover:text-red-600 disabled:opacity-50"
                              >
                                {deletingId === user.id ? '…' : 'Delete'}
                              </button>
                            )}
                          </div>
                          {resendResult?.userId === user.id && (
                            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/40 dark:bg-amber-950/30">
                              <p className="text-xs font-medium text-amber-800 dark:text-amber-300">New invite link:</p>
                              <div className="mt-1 flex items-center gap-2">
                                <code className="flex-1 truncate rounded bg-white/80 px-2 py-1 text-xs text-text-2 border border-amber-200 dark:border-amber-900/40 dark:bg-white/5">
                                  {resendResult.url}
                                </code>
                                <button
                                  type="button"
                                  onClick={() => { void navigator.clipboard.writeText(resendResult.url); }}
                                  className="shrink-0 rounded-full border border-amber-300 bg-white px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-300 dark:hover:bg-amber-950/50"
                                >
                                  Copy
                                </button>
                              </div>
                              <button
                                type="button"
                                onClick={() => setResendResult(null)}
                                className="mt-1.5 text-xs text-text-3 underline hover:text-text-2"
                              >
                                Dismiss
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>

                      {/* Inline edit roles panel */}
                      {editRolesUserId === user.id && (
                        <tr>
                          <td colSpan={6} className="pb-4 pt-1">
                            <div className="rounded-lg border border-border-1 bg-surface-2 p-4">
                              <p className="mb-3 text-xs font-medium uppercase tracking-wide text-text-3">
                                {p.editRolesFor.replace('{name}', user.displayName)}
                              </p>
                              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                                {roles.map((role) => (
                                  <label
                                    key={role.code}
                                    className="card-surface flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition hover:border-text-3"
                                  >
                                    <input
                                      type="checkbox"
                                      checked={editRoleSelection.includes(role.code)}
                                      onChange={() =>
                                        toggleAddRole(role.code, editRoleSelection, setEditRoleSelection)
                                      }
                                      className="h-4 w-4 rounded border-border-1 accent-slate-950"
                                    />
                                    <span className="text-text-2">{role.displayName}</span>
                                  </label>
                                ))}
                              </div>
                              <div className="mt-4 flex gap-3">
                                <button
                                  type="button"
                                  disabled={savingRoles}
                                  onClick={() => handleSaveRoles(user.id)}
                                  className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
                                >
                                  {savingRoles ? p.savingRoles : p.saveRoles}
                                </button>
                                <button
                                  type="button"
                                  onClick={closeEditRoles}
                                  className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
                                >
                                  {p.cancel}
                                </button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}

                  {users.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-sm text-text-3">
                        {p.noUsers}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </article>

        {/* Invite user form */}
        {showAddForm && (
          <article className="rounded-lg card-surface border p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{p.newUserEyebrow}</p>
            <p className="mt-1 text-sm text-text-3">
              {p.inviteHelp}
            </p>

            {/* Invite link result */}
            {inviteLink && (
              <div
                className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900/40 dark:bg-emerald-950/30"
                aria-live="polite"
              >
                <p className="text-sm font-medium text-emerald-800 dark:text-emerald-300">{p.inviteCreated}</p>
                <p className="mt-1 text-sm text-emerald-800 dark:text-emerald-300">{p.inviteCreatedInstruction}</p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="flex-1 truncate rounded-lg bg-white/80 px-3 py-2 text-xs text-text-2 border border-emerald-200 dark:border-emerald-900/40 dark:bg-white/5">
                    {inviteLink}
                  </code>
                  <button
                    type="button"
                    onClick={() => { void navigator.clipboard.writeText(inviteLink); }}
                    className="shrink-0 rounded-full border border-emerald-300 bg-white px-3 py-1.5 text-xs font-medium text-emerald-700 transition hover:bg-emerald-50 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-300 dark:hover:bg-emerald-950/50"
                  >
                    {p.copyInviteLink}
                  </button>
                </div>
                <p className="mt-2 text-xs text-text-3">{p.inviteValidFor}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={openInviteForm}
                    className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border focus-visible:ring-offset-2"
                  >
                    {p.inviteAnother}
                  </button>
                  <button
                    type="button"
                    onClick={closeInviteForm}
                    className="rounded-md border border-border-2 bg-surface px-4 py-2 text-sm font-medium text-text-1 transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border focus-visible:ring-offset-2"
                  >
                    {p.done}
                  </button>
                </div>
              </div>
            )}

            {!inviteLink && (
              <>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <label htmlFor="addEmail" className="text-sm font-medium text-text-2">
                      {p.emailLabel} <span className="text-red-500">*</span>
                    </label>
                    <input
                      ref={addEmailRef}
                      id="addEmail"
                      type="email"
                      value={addEmail}
                      onChange={(e) => setAddEmail(e.target.value)}
                      placeholder="employee@company.com"
                      className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                    />
                  </div>

                  <div className="grid gap-1.5">
                    <label htmlFor="addDisplayName" className="text-sm font-medium text-text-2">
                      {p.displayNameLabel} <span className="text-text-3 font-normal">({p.optional})</span>
                    </label>
                    <input
                      id="addDisplayName"
                      type="text"
                      value={addDisplayName}
                      onChange={(e) => setAddDisplayName(e.target.value)}
                      placeholder=""
                      className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                    />
                  </div>
                </div>

                {roles.length > 0 && (
                  <div className="mt-4 grid gap-2">
                    <p className="text-sm font-medium text-text-2">{p.rolesLabel}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                      {roles.map((role) => (
                        <label
                          key={role.code}
                          className="flex cursor-pointer items-center gap-2 rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm transition hover:border-text-3"
                        >
                          <input
                            type="checkbox"
                            checked={addRoles.includes(role.code)}
                            onChange={() => toggleAddRole(role.code, addRoles, setAddRoles)}
                            className="h-4 w-4 rounded border-border-1 accent-slate-950"
                          />
                          <span className="text-text-2">{role.displayName}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <div className="mt-6 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={adding}
                    onClick={handleInviteUser}
                    className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
                  >
                    {adding ? p.sendingInvite : p.sendInvite}
                  </button>
                  <button
                    type="button"
                    onClick={closeInviteForm}
                    className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
                  >
                    {p.cancelCreate}
                  </button>
                </div>
              </>
            )}
          </article>
        )}

      </section>
    </main>
  );
}
