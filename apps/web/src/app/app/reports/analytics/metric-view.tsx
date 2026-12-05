import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { apiFetch, ApiError } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
export type Query = Record<string, string | undefined>;
export const translate =
  (locale: string) => (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
export async function loadMetric<T>(report: string, query: Query) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale(),
    t = translate(locale);
  const params = new URLSearchParams(
    Object.entries(query).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  let data: T | null = null,
    error = '';
  try {
    data = await apiFetch<T>('/api/v1/analytics/' + report + '?' + params, {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
    });
  } catch (e) {
    error =
      e instanceof ApiError && e.status === 403
        ? t('Нет доступа', 'Access denied', 'אין הרשאה')
        : t(
            'Не удалось загрузить отчёт. Проверьте параметры.',
            'Could not load the report. Check the filters.',
            'טעינת הדוח נכשלה. בדקו את המסננים.',
          );
  }
  return { data, error, locale, t };
}
export function MetricPage({
  title,
  locale,
  error,
  filters,
  children,
}: {
  title: string;
  locale: string;
  error: string;
  filters: ReactNode;
  children: ReactNode;
}) {
  const t = translate(locale);
  return (
    <main
      dir={locale === 'he' ? 'rtl' : undefined}
      className="mx-auto max-w-7xl space-y-5 p-6"
    >
      <Link className="text-accent" href="/app/reports">
        {t('Отчёты', 'Reports', 'דוחות')}
      </Link>
      <h1 className="text-3xl font-semibold">{title}</h1>
      <form className="flex flex-wrap items-end gap-3 rounded-input border border-border-1 bg-surface p-4">
        {filters}
        <button className="rounded-input bg-accent px-3 py-1.5 text-text-inverse">
          {t('Применить', 'Apply', 'החלה')}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {children}
    </main>
  );
}
export function MetricTable({
  title,
  headers,
  rows,
  locale,
}: {
  title: string;
  headers: string[];
  rows: ReactNode[][];
  locale: string;
}) {
  return (
    <section className="space-y-2">
      <h2 className="text-xl font-semibold">{title}</h2>
      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr>
                {headers.map((c) => (
                  <th className="p-2 text-start" key={c}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr className="border-t border-border-1" key={i}>
                  {r.map((v, j) => (
                    <td key={j} className="p-2">
                      {v ?? '—'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{translate(locale)('Нет данных', 'No data', 'אין נתונים')}</p>
      )}
    </section>
  );
}
export function Dates({
  from,
  to,
  locale,
}: {
  from: string;
  to: string;
  locale: string;
}) {
  const t = translate(locale);
  return (
    <>
      <label>
        {t('С', 'From', 'מתאריך')}{' '}
        <input type="date" name="from" defaultValue={from} />
      </label>
      <label>
        {t('По', 'To', 'עד תאריך')}{' '}
        <input type="date" name="to" defaultValue={to} />
      </label>
    </>
  );
}
export const display = (
  locale: string,
  v: string | null | undefined,
  places = 2,
) =>
  v == null
    ? '—'
    : Number(v).toLocaleString(locale, { maximumFractionDigits: places });
