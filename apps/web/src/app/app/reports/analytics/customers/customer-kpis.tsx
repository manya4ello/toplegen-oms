import Link from 'next/link';
import { apiFetch } from '@/lib/api';
export async function CustomerKpis({
  token,
  locale,
}: {
  token: string;
  locale: string;
}) {
  let data: { lapsed: number; fresh: number; top10: string | null };
  try {
    data = await apiFetch('/api/v1/analytics/customers?view=kpis', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
    });
  } catch {
    return null;
  }
  const labels =
    locale === 'ru'
      ? ['Перестали покупать', 'Новые клиенты', 'Доля топ-10']
      : locale === 'he'
        ? ['לקוחות שהפסיקו לרכוש', 'לקוחות חדשים', 'נתח עשרת המובילים']
        : ['Lapsed customers', 'New customers', 'Top 10 share'];
  return (
    <nav className="grid gap-3 sm:grid-cols-3">
      {[
        data.lapsed,
        data.fresh,
        data.top10 === null ? '—' : data.top10 + '%',
      ].map((v, i) => (
        <Link
          className="rounded-input border border-border-1 bg-surface p-3"
          href={
            '/app/reports/analytics/customers#' +
            ['lapsed', 'fresh', 'concentration'][i]
          }
          key={i}
        >
          <span className="block text-sm">{labels[i]}</span>
          <strong className="text-xl tabular-nums">{v}</strong>
        </Link>
      ))}
    </nav>
  );
}
