import { ReportChart } from './report-chart';
export type TrendGroup = { key: string; label: string; amount: string | null };
export type Trends = {
  months: TrendGroup[];
  annualMonths: TrendGroup[];
  top: TrendGroup[];
  others: { count: number; amount: string | null } | null;
  annualPeriod: { from: string; to: string };
};
type Query = Record<string, string | undefined>;
export function TradeTrends({
  data,
  locale,
  href,
  by,
  side,
}: {
  data: Trends;
  locale: string;
  href: (changes: Query) => string;
  by: string;
  side: string;
}) {
  const t = (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
  const nextYear = (month: string, change: number) =>
    String(Number(month.slice(0, 4)) + change) + month.slice(4);
  const current = new Map(data.months.map((g) => [g.key, g.amount]));
  const previous = new Map(
    data.annualMonths.map((g) => [nextYear(g.key, 1), g.amount]),
  );
  const months = [...new Set([...current.keys(), ...previous.keys()])].sort();
  const values = (table: Map<string, string | null>) =>
    months.map((m) =>
      table.get(m) === null ? null : Number(table.get(m) ?? 0),
    );
  const drill = (over: Query) =>
    href({ offset: undefined, rank: undefined, searchBy: by, ...over }) +
    '#facts';
  const ranked = [...data.top];
  if (data.others)
    ranked.push({
      key: '',
      label: t('Прочие', 'Others', 'אחרים') + ' (' + data.others.count + ')',
      amount: data.others.amount,
    });
  if (!months.length && !ranked.length) return null;
  return (
    <section className="grid gap-4 lg:grid-cols-2">
      <ReportChart
        title={t('По месяцам, ₪', 'Monthly totals, ₪', 'סכום חודשי, ₪')}
        labels={months}
        series={[
          {
            label: t('Выбранный период', 'Selected period', 'התקופה שנבחרה'),
            values: values(current),
            links: months.map((month) => drill({ by: 'month', group: month })),
          },
          {
            label: t('Годом ранее', 'One year earlier', 'שנה קודם'),
            values: values(previous),
            links: months.map((month) =>
              drill({
                preset: 'custom',
                ...data.annualPeriod,
                by: 'month',
                group: nextYear(month, -1),
              }),
            ),
          },
        ]}
        locale={locale}
      />
      <ReportChart
        title={
          side === 'sales'
            ? t(
                'Топ-10 клиентов, ₪',
                'Top 10 customers, ₪',
                'עשרת הלקוחות המובילים, ₪',
              )
            : t(
                'Топ-10 поставщиков, ₪',
                'Top 10 suppliers, ₪',
                'עשרת הספקים המובילים, ₪',
              )
        }
        labels={ranked.map((g) => g.label || '—')}
        series={[
          {
            label: 'ILS',
            values: ranked.map((g) =>
              g.amount === null ? null : Number(g.amount),
            ),
          },
        ]}
        links={ranked.map((g, i) =>
          drill({
            by: 'company',
            group: g.key,
            rank: i === 10 ? 'others' : undefined,
          }),
        )}
        locale={locale}
      />
    </section>
  );
}
