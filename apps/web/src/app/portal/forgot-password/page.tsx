'use client';

import { FormEvent, useState } from 'react';

export default function PortalForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsPending(true);

    await fetch('/api/portal-auth/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });

    setSubmitted(true);
    setIsPending(false);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-12 dark:bg-slate-950">
      <div className="w-full max-w-sm rounded-lg border border-slate-200 bg-white p-8 shadow-lg dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-6 text-center">
          <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-50">
            Reset password
          </h1>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Enter your email and we will send you a reset link.
          </p>
        </div>

        {submitted ? (
          <div className="space-y-4 text-center">
            <p className="text-sm text-slate-700 dark:text-slate-300">
              If this email is registered, you will receive a reset link shortly.
            </p>
            <a
              href="/portal/login"
              className="inline-block text-sm text-slate-900 underline transition hover:text-slate-600 dark:text-slate-100 dark:hover:text-slate-300"
            >
              Back to login
            </a>
          </div>
        ) : (
          <form className="grid gap-4" onSubmit={handleSubmit}>
            <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
              Email
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
              />
            </label>
            <button
              type="submit"
              disabled={isPending}
              className="rounded-lg bg-slate-950 px-4 py-3 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
            >
              {isPending ? 'Sending...' : 'Send reset link'}
            </button>
            <p className="text-center text-sm text-slate-500">
              <a href="/portal/login" className="underline transition hover:text-slate-900 dark:hover:text-slate-200">
                Back to login
              </a>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
