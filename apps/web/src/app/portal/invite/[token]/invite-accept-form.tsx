'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';

export function InviteAcceptForm({ token }: { token: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsPending(true);
    setError(null);

    const formData = new FormData(event.currentTarget);
    const password = String(formData.get('password') ?? '');
    const confirm = String(formData.get('confirm') ?? '');

    if (password !== confirm) {
      setError('Passwords do not match.');
      setIsPending(false);
      return;
    }

    const res = await fetch(`/api/portal-invite/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });

    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      setError(body?.message ?? 'Failed to activate account.');
      setIsPending(false);
      return;
    }

    router.push('/portal');
    router.refresh();
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        Choose a password
        <input
          required
          type="password"
          name="password"
          autoComplete="new-password"
          aria-describedby="portal-invite-password-hint"
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-base outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
        />
        <span id="portal-invite-password-hint" className="text-xs font-normal text-slate-500 dark:text-slate-400">
          New portal users: use at least 15 characters, up to 72 UTF-8 bytes. If you already have an account, enter your existing password.
        </span>
      </label>
      <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        Confirm password
        <input
          required
          type="password"
          name="confirm"
          autoComplete="new-password"
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-base outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
        />
      </label>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      <button
        type="submit"
        disabled={isPending}
        className="rounded-lg bg-slate-950 px-4 py-3 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
      >
        {isPending ? 'Activating…' : 'Activate account'}
      </button>
    </form>
  );
}
