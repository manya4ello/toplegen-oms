'use client';

import { FormEvent, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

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

    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setIsPending(true);

    try {
      const response = await fetch('/api/internal-auth/reset-password', {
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
        <p className="text-sm text-rose-400">
          Invalid or expired link.
        </p>
        <a
          href="/internal/forgot-password"
          className="inline-block text-sm text-amber-400 underline transition hover:text-amber-300"
        >
          Request a new reset link
        </a>
      </div>
    );
  }

  if (success) {
    return (
      <div className="space-y-4 text-center">
        <p className="text-sm text-slate-300">
          Password changed successfully. Sign in with your new password.
        </p>
        <a
          href="/internal/login"
          className="inline-block rounded-lg bg-amber-500 px-6 py-2.5 text-sm font-semibold text-amber-950 transition hover:bg-amber-400"
        >
          Go to login
        </a>
      </div>
    );
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      <label className="grid gap-2 text-xs font-medium text-slate-400">
        New password
        <input
          required
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          minLength={8}
          className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30"
        />
      </label>
      <label className="grid gap-2 text-xs font-medium text-slate-400">
        Confirm password
        <input
          required
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          minLength={8}
          className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30"
        />
      </label>
      {error ? (
        <p className="rounded-lg border border-rose-800/50 bg-rose-900/30 px-4 py-2.5 text-sm text-rose-300">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={isPending}
        className="rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-amber-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? 'Resetting...' : 'Reset password'}
      </button>
      <p className="text-center text-sm">
        <a href="/internal/login" className="text-slate-500 underline transition hover:text-slate-300">
          Back to login
        </a>
      </p>
    </form>
  );
}

export default function InternalResetPasswordPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 py-12">
      <div className="w-full max-w-sm rounded-lg border border-slate-800 bg-slate-900 p-8 shadow-[0_24px_80px_rgba(0,0,0,0.5)]">
        <div className="mb-6 text-center">
          <span className="mb-4 inline-block rounded-full bg-amber-900/40 px-3 py-1 font-mono text-xs font-bold uppercase tracking-widest text-amber-300">
            Toplegen Internal
          </span>
          <h1 className="mt-3 text-2xl font-semibold text-slate-50">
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
