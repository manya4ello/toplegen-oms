'use client';

import { FormEvent, useState } from 'react';

export default function InternalForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsPending(true);

    await fetch('/api/internal-auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });

    setSubmitted(true);
    setIsPending(false);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 py-12">
      <div className="w-full max-w-sm rounded-lg border border-slate-800 bg-slate-900 p-8 shadow-[0_24px_80px_rgba(0,0,0,0.5)]">
        <div className="mb-6 text-center">
          <span className="mb-4 inline-block rounded-full bg-amber-900/40 px-3 py-1 font-mono text-xs font-bold uppercase tracking-widest text-amber-300">
            Toplegen Internal
          </span>
          <h1 className="mt-3 text-2xl font-semibold text-slate-50">
            Reset password
          </h1>
          <p className="mt-2 text-sm text-slate-400">
            Enter your login or email and we will send you a reset link.
          </p>
        </div>

        {submitted ? (
          <div className="space-y-4 text-center">
            <p className="text-sm text-slate-300">
              If this account exists, you will receive a reset link shortly.
            </p>
            <a
              href="/internal/login"
              className="inline-block text-sm text-amber-400 underline transition hover:text-amber-300"
            >
              Back to login
            </a>
          </div>
        ) : (
          <form className="grid gap-4" onSubmit={handleSubmit}>
            <label className="grid gap-2 text-xs font-medium text-slate-400">
              Login / Email
              <input
                required
                type="text"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                placeholder="email"
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30"
              />
            </label>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-amber-950 transition hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPending ? 'Sending...' : 'Send reset link'}
            </button>
            <p className="text-center text-sm">
              <a href="/internal/login" className="text-slate-500 underline transition hover:text-slate-300">
                Back to login
              </a>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
