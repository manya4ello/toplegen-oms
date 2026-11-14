'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export function InternalLoginForm() {
  const router = useRouter();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch('/api/internal-auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login, password }),
      });

      const data = (await res.json()) as { user?: unknown; error?: string };

      if (!res.ok) {
        setError(data.error ?? 'Invalid credentials');
        return;
      }

      router.push('/internal');
    } catch {
      setError('Network error — please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-6 py-12">
      <div className="w-full max-w-sm rounded-lg border border-slate-800 bg-slate-900 p-8 shadow-[0_24px_80px_rgba(0,0,0,0.5)]">
        {/* Header */}
        <div className="mb-8 text-center">
          <span className="mb-4 inline-block rounded-full bg-amber-900/40 px-3 py-1 font-mono text-xs font-bold uppercase tracking-widest text-amber-300">
            Toplegen Internal
          </span>
          <h1 className="mt-3 text-2xl font-semibold text-slate-50">Staff Login</h1>
          <p className="mt-1 text-sm text-slate-400">Authorised personnel only</p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-5">
          {/* Login field */}
          <div>
            <label
              htmlFor="internal-login"
              className="mb-1.5 block text-xs font-medium text-slate-400"
            >
              Login
            </label>
            <input
              id="internal-login"
              type="text"
              autoComplete="username"
              required
              value={login}
              onChange={(e) => setLogin(e.target.value)}
              placeholder="email"
              disabled={loading}
              className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30 disabled:cursor-not-allowed disabled:opacity-60"
            />
          </div>

          {/* Password field */}
          <div>
            <label
              htmlFor="internal-password"
              className="mb-1.5 block text-xs font-medium text-slate-400"
            >
              Password
            </label>
            <span className="relative block">
              <input
                id="internal-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                disabled={loading}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-4 py-2.5 pr-10 text-sm text-slate-100 placeholder-slate-500 outline-none transition focus:border-amber-500 focus:ring-2 focus:ring-amber-500/30 disabled:cursor-not-allowed disabled:opacity-60"
              />
              <button type="button" tabIndex={-1} onClick={() => setShowPassword((v) => !v)}
                className="absolute inset-y-0 right-0 flex items-center px-3 text-slate-500 hover:text-slate-300" aria-label="Toggle password">
                <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6">
                  {showPassword
                    ? <path d="M3 3l14 14M8.46 8.51A3 3 0 0013.5 13.5M6.36 6.37C4.46 7.56 2.97 9.12 2 10c1.73 2.11 4.6 5 8 5a8.3 8.3 0 003.64-.85M9.9 5.07A8.58 8.58 0 0110 5c3.4 0 6.27 2.89 8 5-.6.73-1.36 1.55-2.24 2.24" strokeLinecap="round" strokeLinejoin="round"/>
                    : <><path d="M2 10c1.73-2.11 4.6-5 8-5s6.27 2.89 8 5c-1.73 2.11-4.6 5-8 5s-6.27-2.89-8-5z" strokeLinecap="round" strokeLinejoin="round"/><circle cx="10" cy="10" r="3" strokeLinecap="round" strokeLinejoin="round"/></>
                  }
                </svg>
              </button>
            </span>
          </div>

          {/* Forgot password link */}
          <div className="flex justify-end -mt-2">
            <a href="/internal/forgot-password" className="text-xs text-slate-500 underline transition hover:text-slate-300">
              Forgot password?
            </a>
          </div>

          {/* Error message */}
          {error && (
            <p
              role="alert"
              className="rounded-lg border border-rose-800/50 bg-rose-900/30 px-4 py-2.5 text-sm text-rose-300"
            >
              {error}
            </p>
          )}

          {/* Submit */}
          <button
            type="submit"
            disabled={loading || !login || !password}
            className="mt-1 w-full rounded-lg bg-amber-500 px-4 py-2.5 text-sm font-semibold text-amber-950 transition hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? 'Signing in…' : 'Sign In'}
          </button>
        </form>
      </div>
    </main>
  );
}
