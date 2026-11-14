'use client';

import { useLocale } from '@/components/providers';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ThemeToggle } from '@/components/theme-toggle';
import { CompanyLogo } from '@/components/company-logo';
import { RegisterForm } from './register-form';

export function RegisterContent() {
  const { t } = useLocale();
  const r = t.register;

  return (
    <main className="login-page flex min-h-screen items-center justify-center px-6 py-12">
      <section className="login-card grid w-full max-w-5xl overflow-hidden rounded-lg border lg:grid-cols-[1.1fr_0.9fr]">
        {/* Left branding panel */}
        <div className="login-panel grid gap-8 px-8 py-10 text-white md:px-10">
          <div className="space-y-4">
            <CompanyLogo variant="dark" height={30} />
            <h1 className="text-4xl font-semibold tracking-[-0.04em] text-balance md:text-5xl">
              {r.tagline}
            </h1>
            <p className="max-w-xl text-sm leading-7 text-slate-300 md:text-base">
              {r.description}
            </p>
          </div>
          <p className="text-sm text-slate-400">{r.system}</p>
        </div>

        {/* Right form panel */}
        <div className="grid gap-6 px-8 py-10 md:px-10">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-2">
              <p className="login-subheading font-mono text-xs uppercase tracking-[0.22em]">
                {r.eyebrow}
              </p>
              <h2 className="login-heading text-3xl font-semibold tracking-[-0.04em]">
                {r.heading}
              </h2>
            </div>

            <div className="flex shrink-0 items-center gap-2.5 pt-1">
              <LanguageSwitcher />
              <ThemeToggle />
            </div>
          </div>

          <RegisterForm />
        </div>
      </section>
    </main>
  );
}
