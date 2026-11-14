'use client';

import Link from 'next/link';
import { useLocale } from '@/components/providers';

export default function PortalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { locale } = useLocale();
  const labels = {
    title: {
      en: 'Customer data could not be loaded',
      ru: 'Не удалось загрузить данные клиента',
      he: 'לא ניתן לטעון את נתוני הלקוח',
    }[locale],
    body: {
      en: 'Try again. If the problem continues, email your manager — email remains a valid service channel.',
      ru: 'Попробуйте ещё раз. Если проблема повторится, напишите менеджеру — почта остаётся рабочим каналом обслуживания.',
      he: 'נסו שוב. אם הבעיה נמשכת, כתבו למנהל — הדוא״ל נשאר ערוץ שירות תקף.',
    }[locale],
    retry: { en: 'Try again', ru: 'Повторить', he: 'לנסות שוב' }[locale],
    home: { en: 'Portal home', ru: 'На главную', he: 'לדף הראשי' }[locale],
    requestId: { en: 'Request ID', ru: 'Код запроса', he: 'מזהה בקשה' }[locale],
  };

  return (
    <main className="flex min-h-full items-center justify-center bg-[var(--bg-canvas)] p-[clamp(16px,4vw,32px)]">
      <section
        role="alert"
        className="w-full max-w-lg rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] p-6 shadow-[var(--shadow-1)]"
      >
        <div className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-[var(--tone-critical-bg)] text-lg text-[var(--tone-critical-fg)]" aria-hidden="true">
          !
        </div>
        <h1 className="m-0 text-xl font-semibold text-[var(--text-1)]">{labels.title}</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--text-2)]">{labels.body}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={reset}
            className="min-h-11 rounded-lg bg-[var(--accent)] px-4 text-sm font-medium text-white hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {labels.retry}
          </button>
          <Link
            href="/portal"
            className="inline-flex min-h-11 items-center rounded-lg border border-[var(--border-2)] px-4 text-sm font-medium text-[var(--text-1)] no-underline hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {labels.home}
          </Link>
        </div>
        {error.digest && (
          <p className="mt-5 text-xs text-[var(--text-3)]">
            {labels.requestId}: <span className="mono">{error.digest}</span>
          </p>
        )}
      </section>
    </main>
  );
}
