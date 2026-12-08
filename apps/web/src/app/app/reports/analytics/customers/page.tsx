import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { reportPeriod } from '../period';
import { ReportChart } from '../report-chart';
import { FollowUpButton } from './follow-up-button';
type Customer = {
  id: string | null;
  name: string;
  manager: string | null;
  last: string;
  first: string;
  firstHref: string;
  number: string;
  averageDays: number | null;
  priorYearAmount: string | null;
  assigneeId?: string | null;
  role?: string | null;
};
type Result = {
  fresh: Customer[];
  undatedSaleDocuments: number;
  lapsed: Customer[];
  concentration: { top5: string | null; top10: string | null };
  months: { month: string; top5: string | null; top10: string | null }[];
};
export default async function Customers({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale(),
    p = await searchParams;
  const t = (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
  const { from, to } = reportPeriod(p),
    factor = p.factor ?? '2';
  const title = t('Клиенты', 'Customers', 'לקוחות');
  let data: Result;
  try {
    data = await apiFetch(
      '/api/v1/analytics/customers?' +
        new URLSearchParams({ from, to, factor }),
      { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' },
    );
  } catch {
    return (
      <main className="p-6">
        <h1>{title}</h1>
        <p role="alert">
          {t(
            'Не удалось загрузить отчёт',
            'Could not load report',
            'לא ניתן לטעון את הדוח',
          )}
        </p>
        <Link href="/app/reports/analytics/customers">
          {t('Сбросить параметры', 'Reset filters', 'איפוס מסננים')}
        </Link>
      </main>
    );
  }
  const num = (v: string | null) =>
    v === null
      ? '—'
      : Number(v).toLocaleString(locale, { maximumFractionDigits: 2 });
  return (
    <main
      dir={locale === 'he' ? 'rtl' : undefined}
      className="mx-auto max-w-7xl space-y-5 p-6"
    >
      <Link href="/app/reports">{t('Отчёты', 'Reports', 'דוחות')}</Link>
      <h1 className="text-3xl font-semibold">{title}</h1>
      <form className="flex flex-wrap items-end gap-3">
        <label>
          {t('С', 'From', 'מתאריך')}{' '}
          <input type="date" name="from" defaultValue={from} />
        </label>
        <label>
          {t('По', 'To', 'עד תאריך')}{' '}
          <input type="date" name="to" defaultValue={to} />
        </label>
        <label>
          {t(
            'Порог в обычных интервалах покупки',
            'Threshold in usual purchase intervals',
            'סף במספר מרווחי רכישה רגילים',
          )}{' '}
          <input
            type="number"
            min=".1"
            max="100"
            step=".1"
            name="factor"
            defaultValue={factor}
          />
        </label>
        <button className="text-accent">
          {t('Применить', 'Apply', 'החלה')}
        </button>
      </form>
      <section id="concentration">
        <h2 className="text-xl font-semibold">
          {t('Доля оборота', 'Share of sales', 'נתח ממחזור המכירות')}
        </h2>
        <p>
          Top 5 · {num(data.concentration.top5)}%　 Top 10 ·{' '}
          {num(data.concentration.top10)}%
        </p>
        {data.months.length > 0 && (
          <ReportChart
            title={t(
              'Доля крупнейших клиентов по месяцам, %',
              'Monthly share of largest customers, %',
              'נתח חודשי של לקוחות מובילים, %',
            )}
            labels={data.months.map((m) => m.month)}
            locale={locale}
            series={(['top5', 'top10'] as const).map((k) => ({
              label: k === 'top5' ? 'Top 5' : 'Top 10',
              values: data.months.map((m) =>
                m[k] === null ? null : Number(m[k]),
              ),
            }))}
          />
        )}
      </section>
      {data.undatedSaleDocuments > 0 && <p className="text-sm text-text-2">
        {t('Продажи без даты учтены в обороте за период', 'Undated sales included in period turnover', 'מכירות ללא תאריך נכללו במחזור התקופה')} · {data.undatedSaleDocuments}
      </p>}
      {(['lapsed', 'fresh'] as const).map((k) => (
        <section id={k} key={k} className="space-y-2">
          <h2 className="text-xl font-semibold">
            {k === 'lapsed'
              ? t(
                  'Перестали покупать',
                  'Lapsed customers',
                  'לקוחות שהפסיקו לרכוש',
                )
              : t('Новые клиенты', 'New customers', 'לקוחות חדשים')}{' '}
            · {data[k].length}
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr>
                  {(k === 'fresh'
                    ? [
                        title,
                        t('Первая покупка', 'First purchase', 'רכישה ראשונה'),
                        t('Документ', 'Document', 'מסמך'),
                      ]
                    : [
                        title,
                        t('Менеджер', 'Manager', 'מנהל'),
                        t('Последняя покупка', 'Last purchase', 'רכישה אחרונה'),
                        t('Интервал, дней', 'Interval, days', 'מרווח בימים'),
                        t('Прошлый год, ₪', 'Previous year, ₪', 'שנה קודמת, ₪'),
                        t('Задача', 'Task', 'משימה'),
                      ]
                  ).map((c) => (
                    <th className="p-2 text-start" key={c}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data[k].map((c) => (
                  <tr key={c.id ?? c.name} className="border-t border-border-1">
                    <td className="p-2">
                      {c.id ? (
                        <Link href={'/app/companies/' + c.id}>{c.name}</Link>
                      ) : (
                        c.name
                      )}
                    </td>
                    {k === 'fresh' ? (
                      <>
                        <td>{c.first}</td>
                        <td>
                          <Link href={c.firstHref}>{c.number}</Link>
                        </td>
                      </>
                    ) : (
                      <>
                        <td>{c.manager ?? '—'}</td>
                        <td>{c.last}</td>
                        <td>{c.averageDays?.toFixed(1)}</td>
                        <td>{num(c.priorYearAmount)}</td>
                        <td>
                          {c.id && c.assigneeId && c.role ? (
                            <FollowUpButton
                              id={c.id}
                              name={c.name}
                              assigneeId={c.assigneeId}
                              role={c.role}
                              locale={locale}
                            />
                          ) : (
                            '—'
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </main>
  );
}
