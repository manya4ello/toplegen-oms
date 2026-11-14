'use client';

import { useLocale } from '@/components/providers';

export default function PortalLoading() {
  const { locale } = useLocale();
  const label = {
    en: 'Loading current customer data…',
    ru: 'Загружаем актуальные данные клиента…',
    he: 'טוענים נתוני לקוח עדכניים…',
  }[locale];

  return (
    <main
      aria-busy="true"
      aria-live="polite"
      className="min-h-full bg-[var(--bg-canvas)] p-[clamp(16px,4vw,28px)]"
    >
      <span className="sr-only">{label}</span>
      <div className="mx-auto grid w-full max-w-5xl gap-4" aria-hidden="true">
        <div className="h-7 w-48 animate-pulse rounded-md bg-[var(--bg-active)] motion-reduce:animate-none" />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3">
          {[0, 1, 2].map((item) => (
            <div
              key={item}
              className="h-32 animate-pulse rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] motion-reduce:animate-none"
            />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] motion-reduce:animate-none" />
      </div>
    </main>
  );
}
