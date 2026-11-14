'use client';

import { FormEvent, useState, useSyncExternalStore } from 'react';
import { useLocale } from '@/components/providers';
import { safeReturnTo } from '@/lib/safe-return-to';

/** Read subdomain from the current hostname, client-side. */
function readTenantSlug(): string | null {
  if (typeof window === 'undefined') return null;
  const hostname = window.location.hostname;
  const parts = hostname.split('.');
  const hasSubdomain =
    parts.length >= 3 || (parts.length === 2 && parts[1] === 'localhost');
  if (!hasSubdomain) return null;
  const sub = parts[0];
  if (!sub || sub === 'www') return null;
  return sub;
}

export function LoginForm({ registrationAvailable, returnTo = '/app' }: { registrationAvailable: boolean; returnTo?: string }) {
  const { t } = useLocale();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const tenantSlug = useSyncExternalStore(
    () => () => undefined,
    readTenantSlug,
    () => null,
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsPending(true);
    setError(null);

    const formData = new FormData(event.currentTarget);
    const response = await fetch('/api/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        login: String(formData.get('login') ?? ''),
        password: String(formData.get('password') ?? ''),
        ...(tenantSlug ? { tenantSlug } : {}),
      }),
    });

    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as
        | { message?: string }
        | null;
      setError(body?.message ?? t.login.errorFallback);
      setIsPending(false);
      return;
    }

    // If the API resolved a tenant subdomain different from the current
    // host, /api/session returns a cross-origin claim URL; otherwise the
    // cookie is already set and we can stay put.
    const data = (await response.json().catch(() => null)) as
      | { redirectUrl?: string }
      | null;
    const redirectUrl = data?.redirectUrl;
    if (redirectUrl && redirectUrl.startsWith('http')) {
      window.location.href = redirectUrl;
      return;
    }

    // Cross the authentication boundary with one document navigation. Pairing
    // router.push() with an immediate router.refresh() races two RSC requests
    // and can leave the first-run setup route with an empty document.
    window.location.assign(safeReturnTo(returnTo));
  }

  return (
    <form className="grid gap-5" onSubmit={handleSubmit} aria-busy={isPending}>
      {tenantSlug ? (
        <div role="status" className="flex min-w-0 items-center gap-2 rounded-md border border-[var(--accent-border)] bg-[var(--accent-tint)] px-3 py-2.5 text-sm">
          <svg className="h-4 w-4 shrink-0 text-[var(--accent)]" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path fillRule="evenodd" d="M5.05 4.05a7 7 0 119.9 9.9L10 18.9l-4.95-4.95a7 7 0 010-9.9zM10 11a2 2 0 100-4 2 2 0 000 4z" clipRule="evenodd" />
          </svg>
          <span className="min-w-0 text-[var(--text-2)]">
            {t.login.signInTo}{' '}
            <bdi dir="ltr" className="font-medium text-[var(--text-1)]">
              {tenantSlug}.toplegen.com
            </bdi>
          </span>
        </div>
      ) : null}
      <label className="login-label grid gap-2 text-sm font-medium">
        {t.login.loginField}
        <input
          id="login-username"
          required
          name="login"
          dir="auto"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={error ? 'login-error' : undefined}
          className="login-input min-h-11 rounded-md border px-3.5 py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
        />
      </label>
      <label className="login-label grid gap-2 text-sm font-medium">
        {t.login.passwordField}
        <span className="relative">
          <input
            id="login-password"
            required
            type={showPassword ? 'text' : 'password'}
            name="password"
            dir="auto"
            autoComplete="current-password"
            aria-describedby={error ? 'login-error' : undefined}
            className="login-input min-h-11 w-full rounded-md border ps-3.5 pe-12 py-2.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
          />
          <button
            type="button"
            aria-label={showPassword ? t.login.hidePassword : t.login.showPassword}
            aria-pressed={showPassword}
            aria-controls="login-password"
            onClick={() => setShowPassword((v) => !v)}
            className="login-subheading absolute inset-y-0 end-0 flex items-center px-4 transition hover:text-[var(--login-heading)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-border)]"
          >
            {showPassword ? (
              /* Eye-off */
              <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <path d="M3 3l14 14M8.46 8.51A3 3 0 0013.5 13.5M6.36 6.37C4.46 7.56 2.97 9.12 2 10c1.73 2.11 4.6 5 8 5a8.3 8.3 0 003.64-.85M9.9 5.07A8.58 8.58 0 0110 5c3.4 0 6.27 2.89 8 5-.6.73-1.36 1.55-2.24 2.24" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            ) : (
              /* Eye */
              <svg className="h-4 w-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                <path d="M2 10c1.73-2.11 4.6-5 8-5s6.27 2.89 8 5c-1.73 2.11-4.6 5-8 5s-6.27-2.89-8-5z" strokeLinecap="round" strokeLinejoin="round"/>
                <circle cx="10" cy="10" r="2.5" strokeLinecap="round"/>
              </svg>
            )}
          </button>
        </span>
      </label>
      <div className="flex justify-end -mt-1">
        <a href="/forgot-password" className="login-subheading rounded-sm text-sm underline underline-offset-4 transition hover:text-[var(--login-heading)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]">
          {t.login.forgotPassword}
        </a>
      </div>
      {error ? <p id="login-error" className="login-error text-sm leading-5" role="alert">{error}</p> : null}
      <button
        type="submit"
        disabled={isPending}
        className="min-h-12 rounded-md bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-[var(--text-inverse)] transition hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? t.login.submitting : t.login.submit}
      </button>

      {registrationAvailable ? (
        <p className="text-center text-sm login-subheading">
          {t.login.noAccount}{' '}
          <a href="/register" className="login-heading rounded-sm font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]">
            {t.login.register}
          </a>
        </p>
      ) : null}
    </form>
  );
}
