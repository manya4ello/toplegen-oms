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
type Stage = {
  stage: 'rfq' | 'quote' | 'order';
  count: number;
  unknown: number;
  amount: string | null;
  days: number | null;
};
type Report = {
  totals: Stage[];
  groups: { key: string; label: string; stages: Stage[] }[];
  lost: {
    href: string;
    number: string;
    company: string;
    manager: string;
    loss: string | null;
    amount: string | null;
  }[];
};
export default async function Funnel({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const p = await searchParams,
    { from, to } = reportPeriod(p),
    by = p.by ?? 'manager';
  const { data, error, locale, t } = await loadMetric<{
    current: Report;
    prior: Report;
    previousPeriod: { from: string; to: string };
  }>('funnel', { from, to, by });
  const manager = t('Менеджер', 'Manager', 'מנהל'),
    company = t('Клиент', 'Customer', 'לקוח'),
    dim = by === 'manager' ? manager : company,
    stage = {
      rfq: t('Заявки', 'RFQs', 'בקשות להצעה'),
      quote: t('Отправленные КП', 'Sent quotations', 'הצעות שנשלחו'),
      order: t('Заказы', 'Orders', 'הזמנות'),
    },
    fmt = (v: string | null) => display(locale, v);
  const prev = new Map(data?.prior.groups.map((g) => [g.key, g]));
  return (
    <MetricPage
      title={t('Воронка продаж', 'Sales funnel', 'משפך מכירות')}
      locale={locale}
      error={error}
      filters={
        <>
          <Dates from={from} to={to} locale={locale} />
          <label>
            {t('Разрез', 'Group by', 'קיבוץ')}{' '}
            <select name="by" defaultValue={by}>
              <option value="manager">{manager}</option>
              <option value="company">{company}</option>
            </select>
          </label>
        </>
      }
    >
      {data && (
        <>
          <p>
            {t(
              'Заявки, полученные в периоде, и их продвижение до его конца. Стоимость заявки оценивается по единственному отправленному КП.',
              'RFQs received during the period and their progress by period end. RFQ value uses a single linked sent quotation when available.',
              'בקשות שהתקבלו בתקופה והתקדמותן עד סיומה. שווי הבקשה מבוסס על הצעה יחידה שנשלחה.',
            )}
          </p>
          <ReportChart
            title={t(
              'Документы на каждом этапе',
              'Documents at each stage',
              'מסמכים בכל שלב',
            )}
            labels={data.current.totals.map((s) => stage[s.stage])}
            locale={locale}
            series={[
              {
                label: from + ' — ' + to,
                values: data.current.totals.map((s) => s.count),
              },
              {
                label:
                  data.previousPeriod.from + ' — ' + data.previousPeriod.to,
                values: data.prior.totals.map((s) => s.count),
              },
            ]}
          />
          <MetricTable
            locale={locale}
            title={t('Этапы и сроки', 'Stages and durations', 'שלבים וזמנים')}
            headers={[
              dim,
              t('Этап', 'Stage', 'שלב'),
              t('Количество', 'Count', 'כמות'),
              t('Пред. период, шт.', 'Prior count', 'כמות קודמת'),
              t('Сумма, ₪', 'Amount, ₪', 'סכום, ₪'),
              t('Пред. период, ₪', 'Prior amount, ₪', 'סכום קודם, ₪'),
              t('Без оценки', 'Unvalued', 'ללא הערכה'),
              t(
                'Дней с пред. этапа',
                'Days from prior stage',
                'ימים מהשלב הקודם',
              ),
            ]}
            rows={[
              ...new Map(
                [...data.prior.groups, ...data.current.groups].map((g) => [
                  g.key,
                  g,
                ]),
              ).values(),
            ].flatMap((g) => {
              const curr = data.current.groups.find((x) => x.key === g.key);
              return g.stages.map((s, i) => {
                const cur = curr?.stages[i],
                  old = prev.get(g.key)?.stages[i];
                return [
                  g.label || '—',
                  stage[s.stage],
                  cur?.count ?? 0,
                  old?.count ?? 0,
                  fmt(cur?.amount ?? null),
                  fmt(old?.amount ?? null),
                  cur?.unknown ?? 0,
                  cur?.days?.toFixed(1) ?? '—',
                ];
              });
            })}
          />
          <MetricTable
            locale={locale}
            title={t(
              'Проигранные заявки и КП',
              'Lost requests and quotations',
              'בקשות והצעות שאבדו',
            )}
            headers={[
              t('Документ', 'Document', 'מסמך'),
              company,
              manager,
              t('Причина', 'Reason', 'סיבה'),
              t('Сумма, ₪', 'Amount, ₪', 'סכום, ₪'),
            ]}
            rows={data.current.lost.map((d) => [
              <Link key={d.href} href={d.href}>
                {d.number}
              </Link>,
              d.company,
              d.manager,
              d.loss || '—',
              fmt(d.amount),
            ])}
          />
          <Link className="text-accent" href="/app/reports/rfq-conversion">
            {t(
              'Отчёт о конверсии RFQ',
              'RFQ conversion report',
              'דוח המרת בקשות',
            )}
          </Link>
        </>
      )}
    </MetricPage>
  );
}
