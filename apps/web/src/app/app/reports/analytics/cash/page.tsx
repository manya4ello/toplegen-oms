import { display, loadMetric, MetricTable } from '../metric-view';
import { ReportChart } from '../report-chart';
import Link from 'next/link';
type Aging = { name?: string; kind: string; values: string[]; missing: number };
type Cash = {
  asOf: string;
  aging: Aging[];
  totals: Aging[];
  weeks: {
    from: string;
    to: string;
    incoming: string;
    outgoing: string;
    net: string | null;
    missing: number;
  }[];
  terms: { name: string; actual: number; contract: number; count: number }[];
  statements:
    | {
        name: string;
        outcome: string;
        closing: string | null;
        through: string | null;
      }[]
    | null;
};
export default async function CashPage() {
  const { data, error, locale, t } = await loadMetric<Cash>('cash', {}),
    fmt = (n: string | null) => display(locale, n);
  const buckets = [
      t('Срок впереди или сегодня', 'Due today or later', 'היום או בעתיד'),
      '1–30',
      '31–60',
      '61–90',
      '90+',
      t('Без срока', 'Undated', 'ללא מועד'),
    ],
    incoming = t('Поступления', 'Receipts', 'תקבולים'),
    outgoing = t('Платежи', 'Payments', 'תשלומים'),
    kind = (k: string) => (k === 'receivable' ? incoming : outgoing),
    missing = t('Без курса, записей', 'Entries without FX', 'רשומות ללא שער');
  return (
    <main
      dir={locale === 'he' ? 'rtl' : undefined}
      className="mx-auto max-w-7xl space-y-5 p-6"
    >
      <Link href="/app/reports">{t('Отчёты', 'Reports', 'דוחות')}</Link>
      <h1 className="text-3xl font-semibold">
        {t('Деньги', 'Cash flow', 'תזרים מזומנים')}
      </h1>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            {data.asOf} ·{' '}
            {t(
              'Суммы с известным курсом, ₪',
              'Amounts with known exchange rates, ₪',
              'סכומים עם שער ידוע, ₪',
            )}
          </p>
          <ReportChart
            title={t(
              'Долги по сроку просрочки, ₪',
              'Debt by days overdue, ₪',
              'חובות לפי ימי פיגור, ₪',
            )}
            labels={buckets}
            series={data.totals.map((g) => ({
              label: kind(g.kind),
              values: g.values.map(Number),
            }))}
            locale={locale}
          />
          <MetricTable
            locale={locale}
            title={t('Возраст долгов, ₪', 'Aging, ₪', 'גיול חובות, ₪')}
            headers={[
              t('Контрагент', 'Company', 'חברה'),
              t('Направление', 'Direction', 'כיוון'),
              ...buckets,
              missing,
            ]}
            rows={[...data.totals, ...data.aging].map((g) => [
              g.name ?? t('Всего', 'Total', 'סה״כ'),
              kind(g.kind),
              ...g.values.map(fmt),
              g.missing,
            ])}
          />
          <MetricTable
            locale={locale}
            title={t(
              'Календарь на 8 недель, ₪',
              'Eight-week cash calendar, ₪',
              'תחזית לשמונה שבועות, ₪',
            )}
            headers={[
              t('Неделя', 'Week', 'שבוע'),
              incoming,
              outgoing,
              t('Разница', 'Net', 'נטו'),
              missing,
            ]}
            rows={data.weeks.map((w) => [
              w.from + ' — ' + w.to,
              fmt(w.incoming),
              fmt(w.outgoing),
              fmt(w.net),
              w.missing,
            ])}
          />
          <MetricTable
            locale={locale}
            title={t(
              'Срок оплаты от открытия долга, дней',
              'Payment days from opening a receivable',
              'ימי תשלום מפתיחת החוב',
            )}
            headers={[
              t('Клиент', 'Customer', 'לקוח'),
              t('Фактически', 'Actual', 'בפועל'),
              t('По договору', 'Contractual', 'חוזי'),
              t('Платежи', 'Payments', 'תשלומים'),
            ]}
            rows={data.terms.map((r) => [
              r.name,
              r.actual.toFixed(1),
              r.contract.toFixed(1),
              r.count,
            ])}
          />
          {data.statements && (
            <MetricTable
              locale={locale}
              title={t(
                'Сверка выписок iCount в валюте провайдера',
                'iCount statements in provider currency',
                'התאמת כרטסות iCount במטבע הספק',
              )}
              headers={[
                t('Клиент', 'Customer', 'לקוח'),
                t('Результат', 'Outcome', 'תוצאה'),
                t('На дату', 'Through', 'עד תאריך'),
                t('Сальдо выписки', 'Statement balance', 'יתרת כרטסת'),
              ]}
              rows={data.statements.map((s) => [
                s.name,
                s.outcome,
                s.through,
                fmt(s.closing),
              ])}
            />
          )}
        </>
      )}
    </main>
  );
}
