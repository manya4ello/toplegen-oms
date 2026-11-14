'use client';

import { FormEvent, useState } from 'react';
import { TurnstileWidget, useTurnstileConfig } from '@/components/turnstile-widget';
import { CompanyLogo } from '@/components/company-logo';
import { useLocale } from '@/components/providers';
import { getDir } from '@/lib/i18n';

type SubmitErrorKey = 'tooManyAttempts' | 'submitFailed' | 'networkError';

export default function ForgotPasswordPage() {
  const { locale, t } = useLocale();
  const copy = t.preAuth;
  const [email, setEmail] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaWidgetError, setCaptchaWidgetError] = useState(false);
  const [captchaAttempt, setCaptchaAttempt] = useState(0);
  const [submitError, setSubmitError] = useState<SubmitErrorKey | null>(null);
  const {
    enabled: captchaRequired,
    loading: captchaLoading,
    siteKey: captchaSiteKey,
    error: captchaConfigError,
    retry: retryCaptchaConfig,
  } = useTurnstileConfig();
  const captchaError = captchaConfigError || captchaWidgetError;
  const captchaBlocked =
    captchaLoading || captchaConfigError || (captchaRequired && !captchaToken);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (captchaBlocked) return;
    setIsPending(true);
    setSubmitError(null);

    try {
      const response = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          ...(captchaToken ? { captchaToken } : {}),
        }),
      });

      if (!response.ok) {
        setSubmitError(response.status === 429 ? 'tooManyAttempts' : 'submitFailed');
        setCaptchaToken(null);
        setCaptchaAttempt((attempt) => attempt + 1);
        return;
      }

      setSubmitted(true);
    } catch {
      setSubmitError('networkError');
      setCaptchaToken(null);
      setCaptchaAttempt((attempt) => attempt + 1);
    } finally {
      setIsPending(false);
    }
  }

  function retryCaptcha() {
    setCaptchaWidgetError(false);
    setCaptchaToken(null);
    setCaptchaAttempt((attempt) => attempt + 1);
    if (captchaConfigError) retryCaptchaConfig();
  }

  return (
    <main lang={locale} dir={getDir(locale)} className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] px-4 py-8 sm:px-6 sm:py-12">
      <section aria-labelledby="forgot-password-heading" className="w-full max-w-md overflow-hidden rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] shadow-sm">
        <div className="flex items-center bg-[var(--login-brand-panel)] px-5 py-3.5 sm:px-6" dir="ltr">
          <CompanyLogo variant="dark" height={26} />
        </div>
        <div className="p-5 sm:p-7">
          <div className="mb-6">
            <h1 id="forgot-password-heading" className="text-2xl font-semibold text-[var(--text-1)]">
              {copy.forgotTitle}
            </h1>
            <p className="mt-2 text-sm leading-5 text-[var(--text-2)]">
              {copy.forgotDescription}
            </p>
          </div>

          {submitted ? (
            <div className="space-y-4">
              <p role="status" className="text-sm leading-5 text-[var(--text-2)]">
                {copy.resetIfRegistered}
              </p>
              <p className="text-sm leading-5 text-[var(--text-3)]">
                {copy.deliveryMayTake}
              </p>
              <a
                href="/login"
                className="inline-flex min-h-11 items-center rounded-sm text-sm font-medium text-[var(--accent-hover)] underline underline-offset-4 transition-colors hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
              >
                {copy.backToLogin}
              </a>
            </div>
          ) : (
            <form className="grid min-w-0 gap-4" onSubmit={handleSubmit}>
              <label className="grid min-w-0 gap-2 text-sm font-medium text-[var(--text-2)]">
                {copy.email}
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                  dir="auto"
                  className="min-h-11 min-w-0 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-1)] outline-none transition-colors focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-border)]"
                />
              </label>
              {captchaSiteKey ? (
                <div className="min-w-0 max-w-full overflow-hidden" aria-label={copy.securityCheck} dir="ltr">
                  <TurnstileWidget
                    key={captchaAttempt}
                    siteKey={captchaSiteKey}
                    scriptRetryKey={captchaAttempt}
                    onVerify={(token) => {
                      setCaptchaToken(token);
                      setCaptchaWidgetError(false);
                    }}
                    onExpire={() => setCaptchaToken(null)}
                    onError={() => {
                      setCaptchaToken(null);
                      setCaptchaWidgetError(true);
                    }}
                  />
                </div>
              ) : null}
              {captchaError ? (
                <div
                  id="security-check-status"
                  role="alert"
                  className="rounded-md border border-[var(--tone-critical-bd)] bg-[var(--tone-critical-bg)] p-3 text-sm leading-5 text-[var(--tone-critical-fg)]"
                >
                  <p>
                    {copy.securityCheckFailed}
                  </p>
                  <button
                    type="button"
                    onClick={retryCaptcha}
                    className="mt-2 min-h-11 rounded-md border border-[var(--tone-critical-bd)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--tone-critical-fg)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]"
                  >
                    {copy.retrySecurityCheck}
                  </button>
                </div>
              ) : null}
              {!captchaError && (captchaLoading || (captchaRequired && !captchaToken)) ? (
                <p
                  id="security-check-status"
                  aria-live="polite"
                  className="text-sm leading-5 text-[var(--text-3)]"
                >
                  {captchaLoading
                    ? copy.loadingSecurityCheck
                    : copy.completeSecurityCheck}
                </p>
              ) : null}
              {submitError ? (
                <p role="alert" className="text-sm leading-5 text-[var(--tone-critical-fg)]">
                  {copy[submitError]}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={isPending || captchaBlocked}
                aria-describedby={captchaError || captchaBlocked ? 'security-check-status' : undefined}
                className="min-h-11 rounded-md bg-[var(--accent-hover)] px-4 text-sm font-semibold text-[var(--text-inverse)] transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isPending ? copy.sending : copy.sendResetLink}
              </button>
              <p className="text-sm text-[var(--text-3)]">
                <a href="/login" className="inline-flex min-h-11 items-center rounded-sm text-[var(--accent-hover)] underline underline-offset-4 transition-colors hover:text-[var(--accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]">
                  {copy.backToLogin}
                </a>
              </p>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}
