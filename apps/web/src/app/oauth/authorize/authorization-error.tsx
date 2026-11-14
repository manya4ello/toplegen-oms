'use client';

import { useLocale } from '@/components/providers';
import type { Locale } from '@/lib/i18n';

const COPY = {
  ru: {
    title: 'Запрос на подключение недействителен',
    body: 'ИИ-клиент отправил неверный или устаревший запрос. Вернитесь в клиент и начните подключение заново.',
  },
  en: {
    title: 'Invalid connection request',
    body: 'The AI client sent an invalid or expired request. Return to the client and start the connection again.',
  },
  he: {
    title: 'בקשת החיבור אינה תקינה',
    body: 'לקוח ה-AI שלח בקשה שגויה או שפג תוקפה. חזרו ללקוח והתחילו את החיבור מחדש.',
  },
} satisfies Record<Locale, { title: string; body: string }>;

export function AuthorizationError() {
  const { locale } = useLocale();
  const copy = COPY[locale];
  return (
    <main className="page-bg grid min-h-screen place-items-center px-4 text-text-1">
      <section className="max-w-lg rounded-lg border border-tone-critical-bd bg-surface p-6">
        <h1 className="text-xl font-semibold">{copy.title}</h1>
        <p className="mt-2 text-sm leading-6 text-text-2">{copy.body}</p>
      </section>
    </main>
  );
}
