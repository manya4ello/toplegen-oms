'use client';

import { useLocale } from '@/components/providers';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ThemeToggle } from '@/components/theme-toggle';
import { CompanyLogo } from '@/components/company-logo';
import { LoginForm } from './login-form';

export function LoginContent({ registrationAvailable, returnTo = '/app' }: { registrationAvailable: boolean; returnTo?: string }) {
  const { t } = useLocale();

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] px-4 py-6 sm:px-8 sm:py-10">
      <section
        aria-labelledby="login-heading"
        className="grid w-full max-w-5xl overflow-hidden rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] shadow-sm lg:grid-cols-[minmax(0,1fr)_minmax(25rem,1fr)]"
      >
        <div
          className="flex min-w-0 flex-col justify-between gap-4 p-5 text-white sm:gap-10 sm:p-9 lg:p-12"
          style={{ backgroundColor: 'var(--login-brand-panel)' }}
        >
          <div className="space-y-4 sm:space-y-10">
            <CompanyLogo variant="dark" height={36} />
            <div className="space-y-4">
              <p className="max-w-[24ch] text-lg font-semibold leading-tight tracking-tight text-balance sm:max-w-[18ch] sm:text-3xl">
                {t.login.tagline}
              </p>
              <p className="hidden max-w-[42ch] text-sm leading-6 opacity-95 sm:block sm:text-base sm:leading-7">
                {t.login.description}
              </p>
            </div>
          </div>
          <p className="hidden text-xs leading-5 opacity-90 sm:block">{t.login.system}</p>
        </div>

        <div className="min-w-0 p-5 sm:p-8 lg:p-10">
          <div className="mb-8 grid gap-5">
            <div className="flex justify-end gap-1.5 [&_[role=radio]]:min-h-11 [&_[role=radio]]:min-w-11 [&>button]:min-h-11 [&>button]:min-w-11">
              <LanguageSwitcher />
              <ThemeToggle />
            </div>
            <div className="min-w-0 space-y-2">
              <p className="login-subheading text-sm font-medium">{t.login.signInLabel}</p>
              <h1 id="login-heading" className="login-heading text-2xl font-semibold leading-tight tracking-tight text-balance sm:text-3xl">
                {t.login.signInHeading}
              </h1>
            </div>
          </div>

          <LoginForm registrationAvailable={registrationAvailable} returnTo={returnTo} />
        </div>
      </section>
    </main>
  );
}
