'use client';

import { useState } from 'react';

interface ProfileFormProps {
  displayName: string;
  login: string;
  role: string;
}

export function ProfileForm({ displayName: initialName, login, role }: ProfileFormProps) {
  const [name, setName] = useState(initialName);
  const [nameStatus, setNameStatus] = useState<'idle' | 'saving' | 'ok' | 'error'>('idle');
  const [nameError, setNameError] = useState('');

  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [pwStatus, setPwStatus] = useState<'idle' | 'saving' | 'ok' | 'error'>('idle');
  const [pwError, setPwError] = useState('');

  async function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setNameStatus('saving');
    setNameError('');
    try {
      const res = await fetch('/api/internal-proxy/internal-auth/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ displayName: name.trim() }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { message?: string };
        throw new Error(data.message ?? 'Failed to update');
      }
      setNameStatus('ok');
      setTimeout(() => setNameStatus('idle'), 2500);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : 'Unknown error');
      setNameStatus('error');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPw !== confirmPw) {
      setPwError('New passwords do not match');
      setPwStatus('error');
      return;
    }
    if (newPw.length < 8) {
      setPwError('Password must be at least 8 characters');
      setPwStatus('error');
      return;
    }
    setPwStatus('saving');
    setPwError('');
    try {
      const res = await fetch('/api/internal-proxy/internal-auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ currentPassword: currentPw, newPassword: newPw }),
      });
      if (!res.ok) {
        const data = (await res.json()) as { message?: string };
        throw new Error(data.message ?? 'Failed to change password');
      }
      setPwStatus('ok');
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
      setTimeout(() => setPwStatus('idle'), 2500);
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unknown error');
      setPwStatus('error');
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Account info (read-only) */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-slate-950">
        <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-slate-100">
          Account Info
        </h2>
        <dl className="grid gap-3">
          <div>
            <dt className="mb-0.5 text-xs font-medium text-slate-400">Login</dt>
            <dd className="font-mono text-sm text-slate-700 dark:text-slate-300">{login}</dd>
          </div>
          <div>
            <dt className="mb-0.5 text-xs font-medium text-slate-400">Role</dt>
            <dd>
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
                {role}
              </span>
            </dd>
          </div>
        </dl>
      </div>

      {/* Display name */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-slate-950">
        <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-slate-100">
          Display Name
        </h2>
        <form onSubmit={handleSaveName} className="flex flex-col gap-3">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your display name"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-amber-500 focus:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-amber-500"
          />
          {nameStatus === 'error' && (
            <p className="text-xs text-red-600">{nameError}</p>
          )}
          {nameStatus === 'ok' && (
            <p className="text-xs text-green-600">Display name updated!</p>
          )}
          <button
            type="submit"
            disabled={nameStatus === 'saving' || !name.trim()}
            className="self-start rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-amber-500 disabled:opacity-50"
          >
            {nameStatus === 'saving' ? 'Saving…' : 'Save Name'}
          </button>
        </form>
      </div>

      {/* Change password */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-slate-950 lg:col-span-2">
        <h2 className="mb-4 text-base font-semibold text-slate-900 dark:text-slate-100">
          Change Password
        </h2>
        <form onSubmit={handleChangePassword} className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-slate-400">Current password</label>
            <input
              type="password"
              value={currentPw}
              onChange={(e) => setCurrentPw(e.target.value)}
              autoComplete="current-password"
              className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-amber-500 focus:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-slate-400">New password</label>
            <input
              type="password"
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              autoComplete="new-password"
              className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-amber-500 focus:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-slate-400">Confirm new password</label>
            <input
              type="password"
              value={confirmPw}
              onChange={(e) => setConfirmPw(e.target.value)}
              autoComplete="new-password"
              className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-amber-500 focus:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-amber-500"
            />
          </div>

          {pwStatus === 'error' && (
            <p className="text-xs text-red-600 sm:col-span-3">{pwError}</p>
          )}
          {pwStatus === 'ok' && (
            <p className="text-xs text-green-600 sm:col-span-3">Password changed successfully!</p>
          )}

          <div className="sm:col-span-3">
            <button
              type="submit"
              disabled={pwStatus === 'saving' || !currentPw || !newPw || !confirmPw}
              className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-amber-500 disabled:opacity-50"
            >
              {pwStatus === 'saving' ? 'Changing…' : 'Change Password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
