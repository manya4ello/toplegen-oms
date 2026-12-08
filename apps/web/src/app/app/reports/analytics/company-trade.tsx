import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import type { TrendGroup } from './trade-trends';
import { ReportChart } from './report-chart';

export async function CompanyTrade({
  companyId,
  token,
  locale,
  side,
}: {
  companyId: string;
  token: string;
  locale: string;
  side: 'sales' | 'purchases';
}) {
  const t = (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
  const params = new URLSearchParams({
    companyId,
    from: '1900-01-01',
    to: new Date().toISOString().slice(0, 10),
  });
  const href = '/app/reports/analytics/' + side + '?' + params;
  const title =
    side === 'sales'
      ? t('Покупки клиента', 'Customer purchases', 'רכישות הלקוח')
      : t('Закупки у поставщика', 'Purchases from supplier', 'רכישות מהספק');
  let data: {
    months: TrendGroup[];
    products: TrendGroup[];
    latest: string | null;
    undatedSaleDocuments: number;
  };
  try {
    data = await apiFetch(
      '/api/v1/analytics/trade/' + side + '?view=profile&' + params,
      { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' },
    );
  } catch {
    return (
      <section>
        <h2>{title}</h2>
        <Link href={href}>
          {t('Открыть отчёт', 'Open report', 'פתיחת דוח')}
        </Link>
      </section>
    );
  }
  if (!data.months.length)
    return (
      <section>
        <h2>{title}</h2>
        <p>{t('Покупок пока нет', 'No purchases yet', 'עדיין אין רכישות')}</p>
      </section>
    );
  const months = data.months.slice(-12);
  return (
    <section className="my-5 space-y-3">
      <h2 className="text-xl font-semibold">{title}</h2>
      {data.latest && <p>
        {t('Последняя покупка', 'Last purchase', 'רכישה אחרונה')} ·{' '}
        {data.latest}
      </p>}
      {data.undatedSaleDocuments > 0 && <p className="text-sm text-text-2">
        {t('Покупки без даты, по дате создания сделки (UTC)', 'Undated purchases by trade creation date (UTC)', 'רכישות ללא תאריך לפי יצירת העסקה (UTC)')} · {data.undatedSaleDocuments}
      </p>}
      <ReportChart
        title={t('Сумма по месяцам, ₪', 'Monthly amount, ₪', 'סכום חודשי, ₪')}
        labels={months.map((g) => g.key)}
        series={[
          {
            label: 'ILS',
            values: months.map((g) =>
              g.amount === null ? null : Number(g.amount),
            ),
          },
        ]}
        links={months.map((g) => href + '&by=month&group=' + g.key + '#facts')}
        locale={locale}
      />
      <ul>
        {data.products.slice(0, 5).map((g) => (
          <li key={g.key}>
            <Link
              href={
                href +
                '&by=product&group=' +
                encodeURIComponent(g.key) +
                '#facts'
              }
            >
              {g.label || '—'} ·{' '}
              {g.amount === null
                ? '—'
                : Number(g.amount).toLocaleString(locale)}{' '}
              ₪
            </Link>
          </li>
        ))}
      </ul>
      <Link className="text-accent" href={href + '&by=product'}>
        {t('Все покупки', 'All purchases', 'כל הרכישות')}
      </Link>
    </section>
  );
}
