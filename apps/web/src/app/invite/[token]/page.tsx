'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  getNewPasswordPolicyError,
  getNewPasswordPolicyMessage,
} from '@/lib/password-policy';
import { CompanyLogo } from '@/components/company-logo';
import { useLocale } from '@/components/providers';
import { getDir, type Locale } from '@/lib/i18n';

interface InviteInfo {
  email: string;
  displayName: string;
  tenantName: string;
}

function localizeInviteError(message: string, locale: Locale, copy: ReturnType<typeof useLocale>['t']['preAuth']) {
  const normalized = message.toLowerCase();
  if (normalized.includes('invite link is invalid or expired')) return copy.inviteLinkInvalid;
  if (normalized.includes('database not available')) return copy.databaseUnavailable;
  if (normalized.includes('login is required')) return copy.loginRequired;
  if (normalized.includes('login already taken')) return copy.loginAlreadyTaken;
  if (normalized.includes('password must not be empty or only whitespace')) {
    return getNewPasswordPolicyMessage(locale, 'empty');
  }
  if (normalized.includes('password must contain at least 15')) {
    return getNewPasswordPolicyMessage(locale, 'too-short');
  }
  if (normalized.includes('password must not exceed 72 utf-8 bytes')) {
    return getNewPasswordPolicyMessage(locale, 'too-long');
  }
  if (normalized.includes('failed to activate account')) return copy.failedToActivate;
  return message;
}

export default function AcceptInvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { locale, t } = useLocale();
  const copy = t.preAuth;
  const router = useRouter();

  const [token, setToken] = useState<string | null>(null);
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [login, setLogin] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    params.then(({ token: t }) => {
      setToken(t);
      fetch(`/api/proxy/users/invite/${t}`)
        .then((r) => r.json())
        .then((data: InviteInfo & { message?: string }) => {
          if (data.message) { setError(localizeInviteError(data.message, locale, copy)); return; }
          setInfo(data);
          setDisplayName(data.displayName);
          setLogin(data.email.split('@')[0] ?? '');
        })
        .catch(() => setError(copy.inviteLoadFailed))
        .finally(() => setLoading(false));
    });
  }, [params, locale, copy]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    if (password !== password2) { setError(copy.passwordsDoNotMatch); return; }
    const passwordPolicyError = getNewPasswordPolicyError(password);
    if (passwordPolicyError) {
      setError(getNewPasswordPolicyMessage(locale, passwordPolicyError));
      return;
    }
    if (!login.trim()) { setError(copy.loginRequired); return; }

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/proxy/users/invite/${token}/accept`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ login: login.trim(), password, displayName: displayName.trim() }),
      });
      const data = await res.json() as { token?: string; message?: string };
      if (!res.ok || !data.token) {
        setError(data.message ? localizeInviteError(data.message, locale, copy) : copy.failedToActivate);
        return;
      }
      // Store session token and redirect
      await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: data.token }),
      });
      router.push('/app');
    } catch {
      setError(copy.somethingWentWrong);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main lang={locale} dir={getDir(locale)} className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6 sm:py-12">
      <section aria-labelledby="invite-heading" className="w-full max-w-lg overflow-hidden rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] shadow-sm">
        <div className="flex items-center bg-[var(--login-brand-panel)] px-5 py-3.5 sm:px-6" dir="ltr">
          <CompanyLogo variant="dark" height={26} />
        </div>
        <div className="p-5 sm:p-7">
          {loading ? (
            <div role="status" className="py-8 text-center text-sm text-[var(--text-2)]">{copy.loadingInvite}</div>
          ) : error && !info ? (
            <div className="py-8 text-center">
              <h1 id="invite-heading" className="mb-3 text-xl font-semibold text-[var(--text-1)]">{copy.invitationUnavailable}</h1>
              <p role="alert" className="text-sm font-medium leading-5 text-[var(--tone-critical-fg)]">{error}</p>
              <p className="mt-2 text-sm leading-5 text-[var(--text-2)]">{copy.inviteExpiredHelp}</p>
              <a href="/login" className="mt-4 inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-[var(--accent-hover)] underline underline-offset-4 transition-colors hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]">{copy.backToLogin}</a>
            </div>
          ) : (
            <>
              <div className="mb-6">
                <p className="text-sm font-medium text-[var(--text-3)]">
                  {copy.invitedTo}
                </p>
                <h1 id="invite-heading" className="mt-1 break-words text-2xl font-semibold tracking-tight text-[var(--text-1)]">
                  {info?.tenantName}
                </h1>
                <p className="mt-2 text-sm leading-5 text-[var(--text-2)]">
                  {copy.setUpAccount} {copy.invitedAs}: <bdi dir="ltr" className="font-medium text-[var(--text-1)]">{info?.email}</bdi>
                </p>
              </div>

              {error && (
                <div role="alert" className="mb-4 rounded-md border border-[var(--tone-critical-bd)] bg-[var(--tone-critical-bg)] px-4 py-2.5 text-sm leading-5 text-[var(--tone-critical-fg)]">
                  {error}
                </div>
              )}

              <form onSubmit={handleSubmit} className="grid min-w-0 gap-4">
                <div className="grid gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-2)]" htmlFor="displayName">
                    {copy.fullName} <span className="font-normal text-[var(--text-2)]">({copy.optional})</span>
                  </label>
                  <input
                    id="displayName"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder=""
                    autoComplete="name"
                    dir="auto"
                    className="login-input min-h-11 min-w-0 rounded-md border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                  />
                </div>

                <div className="grid gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-2)]" htmlFor="login">
                    {copy.login} <span aria-hidden="true" className="text-[var(--tone-critical-fg)]">*</span><span className="sr-only">{copy.required}</span>
                  </label>
                  <input
                    id="login"
                    type="text"
                    required
                    value={login}
                    onChange={(e) => setLogin(e.target.value)}
                    placeholder=""
                    autoComplete="username"
                    dir="auto"
                    className="login-input min-h-11 min-w-0 rounded-md border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                  />
                  <p className="text-sm leading-5 text-[var(--text-2)]">{copy.loginHelp}</p>
                </div>

                <div className="grid gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-2)]" htmlFor="password">
                    {copy.password} <span aria-hidden="true" className="text-[var(--tone-critical-fg)]">*</span><span className="sr-only">{copy.required}</span>
                  </label>
                  <input
                    id="password"
                    type="password"
                    dir="ltr"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="new-password"
                    aria-describedby="password-policy-hint"
                    className="login-input min-h-11 min-w-0 rounded-md border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                  />
                  <p id="password-policy-hint" className="text-sm leading-5 text-[var(--text-3)]">
                    {getNewPasswordPolicyMessage(locale)}
                  </p>
                </div>

                <div className="grid gap-1.5">
                  <label className="text-sm font-medium text-[var(--text-2)]" htmlFor="password2">
                    {copy.confirmPassword} <span aria-hidden="true" className="text-[var(--tone-critical-fg)]">*</span><span className="sr-only">{copy.required}</span>
                  </label>
                  <input
                    id="password2"
                    type="password"
                    dir="ltr"
                    required
                    value={password2}
                    onChange={(e) => setPassword2(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="new-password"
                    aria-describedby="password-policy-hint"
                    className="login-input min-h-11 min-w-0 rounded-md border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-2 min-h-11 rounded-md bg-[var(--accent-hover)] px-4 text-sm font-semibold text-[var(--text-inverse)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting ? copy.activating : copy.activateAccount}
                </button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
