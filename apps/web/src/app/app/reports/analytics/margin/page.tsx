import Link from 'next/link';
import {
  Dates,
  display,
  loadMetric,
  MetricPage,
  MetricTable,
  type Query,
} from '../metric-view';
import { ReportChart } from '../report-chart';
import { reportPeriod } from '../period';
type Group = {
  key: string;
  label: string;
  documents: number;
  revenue: string;
  margin: string;
  percent: string | null;
};
type Result = {
  groups: Group[];
  undatedSaleDocuments: number;
  lowCustomers: Group[];
  months: Group[];
  low: {
    href: string;
    number: string;
    label: string;
    revenue: string;
    margin: string;
    percent: string;
  }[];
  coverage: {
    state: string;
    documents: number;
    amount: string;
    unknown: number;
  }[];
};
export default async function Margin({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const p = await searchParams,
    { from, to } = reportPeriod(p),
    by = p.by ?? 'company',
    threshold = p.threshold ?? '10';
  const { data, error, locale, t } = await loadMetric<Result>('margin', {
    from,
    to,
    by,
    threshold,
  });
  const dims: Record<string, string> = {
    company: t('Клиент', 'Customer', 'לקוח'),
    product: t('Товар', 'Item', 'מוצר'),
    brand: t('Бренд', 'Brand', 'מותג'),
    manager: t('Менеджер', 'Manager', 'מנהל'),
    month: t('Месяц', 'Month', 'חודש'),
  };
  const rev = t('Оборот, ₪', 'Revenue, ₪', 'מחזור, ₪'),
    profit = t('Маржа, ₪', 'Margin, ₪', 'רווח, ₪'),
    docs = t('Документы', 'Documents', 'מסמכים'),
    fmt = (n: string | null) => display(locale, n);
  const values = (g: Group) => [
    g.label || '—',
    g.documents,
    fmt(g.revenue),
    fmt(g.margin),
    fmt(g.percent),
  ];
  return (
    <MetricPage
      title={t('Маржа', 'Margin', 'רווחיות')}
      locale={locale}
      error={error}
      filters={
        <>
          <Dates from={from} to={to} locale={locale} />
          <label>
            {t('Разрез', 'Group by', 'קיבוץ')}{' '}
            <select name="by" defaultValue={by}>
              {Object.entries(dims).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t(
              'Низкая маржа ниже, %',
              'Low margin below, %',
              'רווח נמוך מתחת ל־%',
            )}{' '}
            <input
              name="threshold"
              type="number"
              step=".1"
              defaultValue={threshold}
            />
          </label>
        </>
      }
    >
      {data && data.undatedSaleDocuments > 0 && <p className="text-sm text-text-2">
        {t('Продажи без даты в покрытии отчёта', 'Sales without a sale date in report coverage', 'מכירות ללא תאריך בכיסוי הדוח')} · {data.undatedSaleDocuments}
      </p>}
      {data && (
        <>
          {(by === 'product' || by === 'brand') && (
            <p>
              {t(
                'Маржа сделки распределена между позициями пропорционально их выручке.',
                'Document margin is allocated to items in proportion to their sales.',
                'הרווח לעסקה מוקצה לפריטים ביחס להכנסותיהם.',
              )}
            </p>
          )}
          {data.months.length > 0 && (
            <ReportChart
              title={t(
                'Маржа по месяцам, ₪',
                'Monthly margin, ₪',
                'רווח חודשי, ₪',
              )}
              locale={locale}
              labels={data.months.map((m) => m.key)}
              series={[
                {
                  label: profit,
                  values: data.months.map((m) => Number(m.margin)),
                },
              ]}
            />
          )}
          <MetricTable
            locale={locale}
            title={t('Полный расчёт', 'Complete calculations', 'חישובים מלאים')}
            headers={[dims[by] ?? '', docs, rev, profit, '%']}
            rows={data.groups.map(values)}
          />
          <MetricTable
            locale={locale}
            title={t(
              'Неполные расчёты',
              'Incomplete calculations',
              'חישובים חסרים',
            )}
            headers={[
              t('Состояние', 'State', 'מצב'),
              docs,
              rev,
              t(
                'Неизвестный оборот, документов',
                'Documents with unknown revenue',
                'מסמכים ללא מחזור ידוע',
              ),
            ]}
            rows={data.coverage.map((g) => [
              g.state === 'partial'
                ? t('Частично', 'Partial', 'חלקי')
                : t('Нет расчёта', 'Unavailable', 'לא זמין'),
              g.documents,
              fmt(g.amount),
              g.unknown,
            ])}
          />
          <MetricTable
            locale={locale}
            title={t(
              'Клиенты ниже порога',
              'Customers below threshold',
              'לקוחות מתחת לסף',
            )}
            headers={[dims.company!, docs, rev, profit, '%']}
            rows={data.lowCustomers.map(values)}
          />
          <MetricTable
            locale={locale}
            title={t(
              'Сделки ниже порога',
              'Deals below threshold',
              'עסקאות מתחת לסף',
            )}
            headers={[docs, dims.company!, rev, profit, '%']}
            rows={data.low.map((d) => [
              <Link key={d.href} href={d.href}>
                {d.number}
              </Link>,
              d.label,
              fmt(d.revenue),
              fmt(d.margin),
              fmt(d.percent),
            ])}
          />
        </>
      )}
    </MetricPage>
  );
}
