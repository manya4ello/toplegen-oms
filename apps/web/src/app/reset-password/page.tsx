'use client';

import { FormEvent, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import {
  getNewPasswordPolicyError,
  getNewPasswordPolicyMessage,
} from '@/lib/password-policy';
import { CompanyLogo } from '@/components/company-logo';
import { useLocale } from '@/components/providers';
import { getDir, type Locale } from '@/lib/i18n';

function localizeResetError(message: string, locale: Locale, copy: ReturnType<typeof useLocale>['t']['preAuth']) {
  if (/invalid or expired reset link/i.test(message)) return copy.invalidOrExpiredLink;
  if (/password reset is currently unavailable/i.test(message)) return copy.resetUnavailable;
  if (/password must not be empty or only whitespace/i.test(message)) {
    return getNewPasswordPolicyMessage(locale, 'empty');
  }
  if (/password must contain at least 15/i.test(message)) {
    return getNewPasswordPolicyMessage(locale, 'too-short');
  }
  if (/password must not exceed 72 utf-8 bytes/i.test(message)) {
    return getNewPasswordPolicyMessage(locale, 'too-long');
  }
  return message;
}

function ResetPasswordForm() {
  const { locale, t } = useLocale();
  const copy = t.preAuth;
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
      setError(getNewPasswordPolicyMessage(locale, passwordPolicyError));
      return;
    }

    if (newPassword !== confirmPassword) {
      setError(copy.passwordsDoNotMatch);
      return;
    }

    setIsPending(true);

    try {
      const response = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword }),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message ? localizeResetError(body.message, locale, copy) : copy.invalidOrExpiredLink);
        setIsPending(false);
        return;
      }

      setSuccess(true);
    } catch {
      setError(copy.networkError);
    } finally {
      setIsPending(false);
    }
  }

  if (!token) {
    return (
      <div className="space-y-4 text-center">
        <p role="alert" className="text-sm leading-5 text-[var(--tone-critical-fg)]">
          {copy.invalidOrExpiredLink}
        </p>
        <a
          href="/forgot-password"
          className="inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-[var(--accent-hover)] underline underline-offset-4 transition-colors hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
        >
          {copy.requestNewResetLink}
        </a>
      </div>
    );
  }

  if (success) {
    return (
      <div className="space-y-4 text-center">
        <p role="status" className="text-sm leading-5 text-[var(--text-2)]">
          {copy.passwordChanged}
        </p>
        <a
          href="/login"
          className="inline-flex min-h-11 items-center rounded-md bg-[var(--accent-hover)] px-4 text-sm font-semibold text-[var(--text-inverse)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
        >
          {copy.goToLogin}
        </a>
      </div>
    );
  }

  return (
    <form className="grid min-w-0 gap-4" onSubmit={handleSubmit}>
      <label className="grid min-w-0 gap-2 text-sm font-medium text-[var(--text-2)]">
        {copy.newPassword}
        <input
          required
          type="password"
          dir="ltr"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          aria-describedby="password-policy-hint"
          className="login-input min-h-11 min-w-0 rounded-md border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
        />
        <span id="password-policy-hint" className="text-sm font-normal leading-5 text-[var(--text-3)]">
          {getNewPasswordPolicyMessage(locale)}
        </span>
      </label>
      <label className="grid min-w-0 gap-2 text-sm font-medium text-[var(--text-2)]">
        {copy.confirmPassword}
        <input
          required
          type="password"
          dir="ltr"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          aria-describedby="password-policy-hint"
          className="login-input min-h-11 min-w-0 rounded-md border px-3.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
        />
      </label>
      {error ? <p role="alert" className="text-sm leading-5 text-[var(--tone-critical-fg)]">{error}</p> : null}
      <button
        type="submit"
        disabled={isPending}
        className="min-h-11 rounded-md bg-[var(--accent-hover)] px-4 text-sm font-semibold text-[var(--text-inverse)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? copy.resetting : copy.resetPassword}
      </button>
      <p className="text-sm text-[var(--text-3)]">
        <a href="/login" className="inline-flex min-h-11 items-center rounded-sm text-[var(--accent-hover)] underline underline-offset-4 transition-colors hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]">
          {copy.backToLogin}
        </a>
      </p>
    </form>
  );
}

export default function ResetPasswordPage() {
  const { locale, t } = useLocale();
  return (
    <main lang={locale} dir={getDir(locale)} className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6 sm:py-12">
      <section aria-labelledby="reset-password-heading" className="w-full max-w-md overflow-hidden rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] shadow-sm">
        <div className="flex items-center bg-[var(--login-brand-panel)] px-5 py-3.5 sm:px-6" dir="ltr">
          <CompanyLogo variant="dark" height={26} />
        </div>
        <div className="p-5 sm:p-7">
          <div className="mb-6">
            <h1 id="reset-password-heading" className="text-2xl font-semibold text-[var(--text-1)]">
              {t.preAuth.setNewPassword}
            </h1>
          </div>
          <Suspense fallback={<div role="status" className="text-sm text-[var(--text-2)]">{t.preAuth.loading}</div>}>
            <ResetPasswordForm />
          </Suspense>
        </div>
      </section>
    </main>
  );
}
