'use client';

import { FormEvent, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import {
  getNewPasswordPolicyError,
  getNewPasswordPolicyMessage,
} from '@/lib/password-policy';

function ResetPasswordForm() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);

    const passwordPolicyError = getNewPasswordPolicyError(newPassword);
    if (passwordPolicyError) {
      setError(getNewPasswordPolicyMessage('en', passwordPolicyError));
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsPending(true);

    try {
      const response = await fetch('/api/portal-auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message ?? 'Invalid or expired link');
        setIsPending(false);
        return;
      }

      setSuccess(true);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setIsPending(false);
    }
  }

  if (!token) {
    return (
      <div className="space-y-4 text-center">
        <p className="text-sm text-red-600 dark:text-red-400">
          Invalid or expired link.
        </p>
        <a
          href="/portal/forgot-password"
          className="inline-block text-sm text-slate-900 underline transition hover:text-slate-600 dark:text-slate-100 dark:hover:text-slate-300"
        >
          Request a new reset link
        </a>
      </div>
    );
  }

  if (success) {
    return (
      <div className="space-y-4 text-center">
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Password changed successfully. Sign in with your new password.
        </p>
        <a
          href="/portal/login"
          className="inline-block rounded-lg bg-slate-950 px-6 py-3 text-sm font-medium text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
        >
          Go to login
        </a>
      </div>
    );
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        New password
        <input
          required
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          aria-describedby="portal-password-policy-hint"
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
        />
        <span id="portal-password-policy-hint" className="text-xs font-normal text-slate-500">
          {getNewPasswordPolicyMessage('en')}
        </span>
      </label>
      <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        Confirm password
        <input
          required
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
        />
      </label>
      {error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
      <button
        type="submit"
        disabled={isPending}
        className="rounded-lg bg-slate-950 px-4 py-3 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
      >
        {isPending ? 'Resetting...' : 'Reset password'}
      </button>
      <p className="text-center text-sm text-slate-500">
        <a href="/portal/login" className="underline transition hover:text-slate-900 dark:hover:text-slate-200">
          Back to login
        </a>
      </p>
    </form>
  );
}

export default function PortalResetPasswordPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-12 dark:bg-slate-950">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-8 shadow-lg dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-50">
            Set new password
          </h1>
        </div>
        <Suspense fallback={<div className="text-center text-sm text-slate-500">Loading...</div>}>
          <ResetPasswordForm />
        </Suspense>
      </div>
    </main>
  );
}
