'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useState } from 'react';

function EyeIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <path d="M2 10c1.73-2.11 4.6-5 8-5s6.27 2.89 8 5c-1.73 2.11-4.6 5-8 5s-6.27-2.89-8-5z" strokeLinecap="round" strokeLinejoin="round"/>
      <circle cx="10" cy="10" r="3" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <path d="M3 3l14 14M8.46 8.51A3 3 0 0013.5 13.5M6.36 6.37C4.46 7.56 2.97 9.12 2 10c1.73 2.11 4.6 5 8 5a8.3 8.3 0 003.64-.85M9.9 5.07A8.58 8.58 0 0110 5c3.4 0 6.27 2.89 8 5-.6.73-1.36 1.55-2.24 2.24" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

export function PortalLoginForm({ registrationAvailable }: { registrationAvailable: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsPending(true);
    setError(null);

    const formData = new FormData(event.currentTarget);
    const response = await fetch('/api/portal-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: String(formData.get('email') ?? ''),
        password: String(formData.get('password') ?? ''),
      }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      setError(body?.message ?? 'Login failed');
      setIsPending(false);
      return;
    }

    router.push('/portal');
    router.refresh();
  }

  return (
    <form className="grid gap-4" onSubmit={handleSubmit}>
      <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        Email
        <input
          required
          type="email"
          name="email"
          autoComplete="email"
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-base outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
        />
      </label>
      <label className="grid gap-2 text-sm font-medium text-slate-700 dark:text-slate-300">
        Password
        <span className="relative">
          <input
            required
            type={showPassword ? 'text' : 'password'}
            name="password"
            autoComplete="current-password"
            className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 pr-12 text-base outline-none transition focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-slate-400"
          />
          <button
            type="button"
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            onClick={() => setShowPassword((v) => !v)}
            className="absolute inset-y-0 right-0 flex items-center px-4 text-slate-400 transition hover:text-slate-700 dark:hover:text-slate-200"
            tabIndex={-1}
          >
            {showPassword ? <EyeOffIcon /> : <EyeIcon />}
          </button>
        </span>
      </label>
      <div className="flex justify-end -mt-2">
        <a href="/portal/forgot-password" className="text-xs text-slate-500 underline transition hover:text-slate-900 dark:hover:text-slate-200">
          Forgot password?
        </a>
      </div>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      <button
        type="submit"
        disabled={isPending}
        className="rounded-lg bg-slate-950 px-4 py-3 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
      >
        {isPending ? 'Signing in…' : 'Sign in'}
      </button>

      <div className="grid gap-2 text-center text-sm">
        {registrationAvailable ? (
          <a href="/register" className="text-slate-500 underline transition hover:text-slate-900 dark:hover:text-slate-200">
            No account? Start free trial
          </a>
        ) : null}
        <a href="/login" className="text-slate-400 transition hover:text-slate-700 dark:hover:text-slate-300">
          My Toplegen — employee login →
        </a>
      </div>
    </form>
  );
}
