'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useLocale } from '@/components/providers';
import { emailSettingsCopy } from './email-settings-copy';
import { EmailSettingsView } from './email-settings-view';

export default function EmailSettingsPage() {
  return (
    <Suspense fallback={null}>
      <EmailSettingsPageContent />
    </Suspense>
  );
}

function EmailSettingsPageContent() {
  const params = useSearchParams();
  const { locale } = useLocale();
  const t = emailSettingsCopy(locale);
  const requestedScope = params.get('scope');
  const scope =
    requestedScope === 'personal' || requestedScope === 'organization'
      ? requestedScope
      : 'all';
  const backHref =
    scope === 'personal'
      ? '/app/settings/profile'
      : '/app/settings/integrations';

  return (
    <main className="page-bg min-h-screen px-4 py-6 text-text-1 sm:px-6 sm:py-8">
      <section className="mx-auto grid max-w-5xl gap-4">
        <header className="card-surface flex flex-col gap-4 rounded-card border p-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs font-medium uppercase tracking-[0.14em] text-text-3">
              {t.eyebrow}
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-text-1">
              {t.title}
            </h1>
            <p className="mt-1 text-sm text-text-3">{t.subtitle}</p>
          </div>
          <Link
            href={backHref}
            className="inline-flex min-h-11 items-center justify-center rounded-input border border-border-1 bg-surface px-4 text-sm font-semibold text-text-2 transition hover:border-text-2 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          >
            {t.back}
          </Link>
        </header>
        <EmailSettingsView scope={scope} />
      </section>
    </main>
  );
}
