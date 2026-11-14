'use client';

import { FormEvent, useState } from 'react';
import { useRouter } from 'next/navigation';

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

    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      setIsPending(false);
      return;
    }

    if (password !== confirm) {
      setError('Passwords do not match.');
      setIsPending(false);
      return;
    }

    const res = await fetch(`/api/internal-invite-accept/${token}`, {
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

    router.push('/internal/login');
    router.refresh();
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      <label className="grid gap-2 text-sm font-medium text-slate-700">
        Choose a password
        <input
          required
          type="password"
          name="password"
          autoComplete="new-password"
          minLength={8}
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-base outline-none transition focus:border-slate-950"
        />
      </label>
      <label className="grid gap-2 text-sm font-medium text-slate-700">
        Confirm password
        <input
          required
          type="password"
          name="confirm"
          autoComplete="new-password"
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-base outline-none transition focus:border-slate-950"
        />
      </label>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      <button
        type="submit"
        disabled={isPending}
        className="rounded-lg bg-slate-950 px-4 py-3 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? 'Activating…' : 'Activate account'}
      </button>
    </form>
  );
}
