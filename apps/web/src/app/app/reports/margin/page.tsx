import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { MarginReport } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { PrintButton } from '@/components/print-button';
import { getServerLocale } from '@/lib/server-locale';
import { Error403 } from '@/components/error-page';

const MARGIN_REPORT_COPY = {
  ru: {
    eyebrow: 'Отчёты', heading: 'Маржинальность',
    subtitle: 'Плановая, ожидаемая и фактическая маржа с логистическими затратами, курсовым эффектом и возвратами.',
    generated: 'Сформировано', back: 'Отчёты', from: 'С', to: 'По', manager: 'Менеджер', allManagers: 'Все менеджеры', apply: 'Применить',
    orders: 'Заказы', avgPlanned: 'Средняя плановая маржа', avgExpected: 'Средняя ожидаемая маржа', avgActual: 'Средняя фактическая маржа',
    incomplete: 'Неполные расчёты', partial: 'частично', unavailable: 'недоступно', export: 'Экспорт Excel', noOrders: 'Нет заказов по выбранным фильтрам.',
    order: 'Заказ', customer: 'Клиент', date: 'Дата', amount: 'Сумма', planned: 'План, %', expected: 'Ожидаемая, %', actual: 'Факт, %', deviation: 'Отклонение, п.п.', evidence: 'Состав и состояние',
    revenue: 'Выручка', expectedCost: 'ожидаемая себестоимость', actualCost: 'фактическая себестоимость', landed: 'Логистика', fx: 'Курс', returns: 'Возвраты', notCalculated: 'Не рассчитано',
    states: { available: 'Доступно', partial: 'Частично', unavailable: 'Недоступно' },
  },
  en: {
    eyebrow: 'Reports', heading: 'Margin report',
    subtitle: 'Planned, expected and actual margin with landed cost, currency effect and return leakage.',
    generated: 'Generated', back: 'Reports', from: 'From', to: 'To', manager: 'Manager', allManagers: 'All managers', apply: 'Apply',
    orders: 'Orders', avgPlanned: 'Avg planned margin', avgExpected: 'Avg expected margin', avgActual: 'Avg actual margin',
    incomplete: 'Incomplete calculations', partial: 'partial', unavailable: 'unavailable', export: 'Export Excel', noOrders: 'No orders match the selected filters.',
    order: 'Order', customer: 'Customer', date: 'Date', amount: 'Amount', planned: 'Planned %', expected: 'Expected %', actual: 'Actual %', deviation: 'Deviation pp', evidence: 'Evidence and state',
    revenue: 'Revenue', expectedCost: 'expected cost', actualCost: 'actual cost', landed: 'Landed', fx: 'FX', returns: 'Returns', notCalculated: 'Not calculated',
    states: { available: 'Available', partial: 'Partial', unavailable: 'Unavailable' },
  },
  he: {
    eyebrow: 'דוחות', heading: 'דוח רווחיות',
    subtitle: 'רווחיות מתוכננת, צפויה ובפועל כולל עלויות נלוות, השפעת מטבע והחזרות.',
    generated: 'נוצר', back: 'דוחות', from: 'מתאריך', to: 'עד תאריך', manager: 'מנהל', allManagers: 'כל המנהלים', apply: 'החלה',
    orders: 'הזמנות', avgPlanned: 'רווחיות מתוכננת ממוצעת', avgExpected: 'רווחיות צפויה ממוצעת', avgActual: 'רווחיות בפועל ממוצעת',
    incomplete: 'חישובים חלקיים', partial: 'חלקי', unavailable: 'לא זמין', export: 'ייצוא Excel', noOrders: 'אין הזמנות התואמות למסננים.',
    order: 'הזמנה', customer: 'לקוח', date: 'תאריך', amount: 'סכום', planned: 'מתוכנן %', expected: 'צפוי %', actual: 'בפועל %', deviation: 'סטייה בנקודות אחוז', evidence: 'מרכיבים ומצב',
    revenue: 'הכנסה', expectedCost: 'עלות צפויה', actualCost: 'עלות בפועל', landed: 'עלויות נלוות', fx: 'מטבע', returns: 'החזרות', notCalculated: 'לא חושב',
    states: { available: 'זמין', partial: 'חלקי', unavailable: 'לא זמין' },
  },
};

interface Props {
  searchParams: Promise<Record<string, string>>;
}

export default async function MarginReportPage({ searchParams }: Props) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale();
  const copy = MARGIN_REPORT_COPY[locale];

  const params = await searchParams;
  const { dateFrom = '', dateTo = '', managerName = '' } = params;

  const qs = new URLSearchParams();
  if (dateFrom) qs.set('dateFrom', dateFrom);
  if (dateTo) qs.set('dateTo', dateTo);
  if (managerName) qs.set('managerName', managerName);

  let report: MarginReport = {
    filter: {},
    lines: [],
    avgPlannedMarginPct: null,
    avgExpectedMarginPct: null,
    avgActualMarginPct: null,
    partialCount: 0,
    unavailableCount: 0,
    generatedAt: '',
  };
  try {
    report = await apiFetch<MarginReport>(`/reports/margin?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return <Error403 permission="pricing.margin.read" />;
    }
    throw error;
  }

  const exportHref = `/api/reports/margin/export?${qs.toString()}`;

  return (
    <>
      <style>{`
        @media print {
          nav, header > div:last-child { display: none !important; }
          .page-bg { background: white !important; }
          main { padding: 0 !important; }
          section { max-width: 100% !important; }
          a { color: inherit !important; text-decoration: none !important; }
        }
      `}</style>
    <main className="page-bg min-h-screen bg-canvas px-4 py-6 text-text-1 sm:px-6 lg:px-8">
      <section className="mx-auto max-w-7xl space-y-6">
        <header className="flex flex-col gap-4 rounded-card border border-border-1 bg-surface p-6 shadow-flat md:flex-row md:items-end md:justify-between">
          <div className="space-y-1">
            <p className="text-sm font-medium text-accent">{copy.eyebrow}</p>
            <h1 className="text-3xl font-semibold">{copy.heading}</h1>
            <p className="max-w-3xl text-sm leading-6 text-text-2">
              {copy.subtitle}
              {report.generatedAt && ` ${copy.generated}: ${new Date(report.generatedAt).toLocaleString(locale)}`}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <PrintButton />
            <Link
              href="/app/reports"
              className="rounded-input border border-border-2 bg-surface px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
            >
              {copy.back}
            </Link>
          </div>
        </header>

        {/* Filters */}
        <form method="GET" className="rounded-card border border-border-1 bg-surface p-5 shadow-flat">
          <div className="flex flex-wrap gap-4">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-2" htmlFor="dateFrom">{copy.from}</label>
              <input
                id="dateFrom"
                name="dateFrom"
                type="date"
                defaultValue={dateFrom}
                className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-border"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-2" htmlFor="dateTo">{copy.to}</label>
              <input
                id="dateTo"
                name="dateTo"
                type="date"
                defaultValue={dateTo}
                className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-border"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-medium text-text-2" htmlFor="managerName">{copy.manager}</label>
              <input
                id="managerName"
                name="managerName"
                type="text"
                defaultValue={managerName}
                placeholder={copy.allManagers}
                className="rounded-input border border-border-2 bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-border"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="rounded-input border border-accent bg-accent px-5 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
              >
                {copy.apply}
              </button>
            </div>
          </div>
        </form>

        {/* Summary */}
        {report.lines.length > 0 && (
          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <article className="rounded-card border border-border-1 bg-surface p-5 shadow-flat">
              <p className="text-xs font-medium text-text-2">{copy.orders}</p>
              <p className="mt-2 text-3xl font-semibold">{report.lines.length}</p>
            </article>
            <article className="rounded-card border border-border-1 bg-surface p-5 shadow-flat">
              <p className="text-xs font-medium text-text-2">{copy.avgPlanned}</p>
              <p className="mt-2 text-3xl font-semibold">
                {report.avgPlannedMarginPct != null ? `${report.avgPlannedMarginPct}%` : '—'}
              </p>
            </article>
            <article className="rounded-card border border-border-1 bg-surface p-5 shadow-flat">
              <p className="text-xs font-medium text-text-2">{copy.avgExpected}</p>
              <p className="mt-2 text-3xl font-semibold">
                {report.avgExpectedMarginPct != null ? `${report.avgExpectedMarginPct}%` : '—'}
              </p>
            </article>
            <article className="rounded-card border border-border-1 bg-surface p-5 shadow-flat">
              <p className="text-xs font-medium text-text-2">{copy.avgActual}</p>
              <p className={`mt-2 text-3xl font-semibold ${
                report.avgActualMarginPct != null && report.avgPlannedMarginPct != null &&
                report.avgActualMarginPct < report.avgPlannedMarginPct ? 'text-tone-critical-fg' : 'text-tone-success-fg'
              }`}>
                {report.avgActualMarginPct != null ? `${report.avgActualMarginPct}%` : '—'}
              </p>
            </article>
            <article className="rounded-card border border-tone-attention-bd bg-tone-attention-bg p-5 shadow-flat">
              <p className="text-xs font-medium text-tone-attention-fg">{copy.incomplete}</p>
              <p className="mt-2 text-3xl font-semibold text-tone-attention-fg">
                {report.partialCount + report.unavailableCount}
              </p>
              <p className="mt-1 text-xs text-tone-attention-fg">
                {report.partialCount} {copy.partial} · {report.unavailableCount} {copy.unavailable}
              </p>
            </article>
          </section>
        )}

        {/* Table */}
        <section className="overflow-x-auto rounded-card border border-border-1 bg-surface shadow-flat">
          <div className="flex items-center justify-between border-b border-border-1 px-6 py-4">
            <p className="text-xs font-medium text-text-2">
              {report.lines.length} · {copy.orders}
            </p>
            <a
              href={exportHref}
              className="rounded-input border border-border-2 px-4 py-1.5 text-xs font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
            >
              {copy.export}
            </a>
          </div>
          {report.lines.length === 0 ? (
            <p className="px-6 py-8 text-sm text-text-2">{copy.noOrders}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border-1 text-start">
                  <th className="px-4 py-3 text-xs font-medium text-text-2">{copy.order}</th>
                  <th className="px-4 py-3 text-xs font-medium text-text-2">{copy.customer}</th>
                  <th className="px-4 py-3 text-xs font-medium text-text-2">{copy.manager}</th>
                  <th className="px-4 py-3 text-xs font-medium text-text-2">{copy.date}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.amount}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.planned}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.expected}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.actual}</th>
                  <th className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.deviation}</th>
                  <th className="px-4 py-3 text-xs font-medium text-text-2">{copy.evidence}</th>
                </tr>
              </thead>
              <tbody>
                {report.lines.map((line) => {
                  const isBad = line.deviation != null && line.deviation < -2;
                  return (
                    <tr
                      key={line.orderNo}
                      className={`border-b border-border-1 last:border-0 ${isBad ? 'bg-tone-critical-bg' : 'hover:bg-surface-2'}`}
                    >
                      <td className="px-4 py-3 font-medium text-text-1">{line.orderNo}</td>
                      <td className="px-4 py-3 text-text-2">{line.customerName}</td>
                      <td className="px-4 py-3 text-text-2">{line.managerName}</td>
                      <td className="px-4 py-3 text-text-3">{line.confirmedAt ? new Date(line.confirmedAt).toLocaleDateString(locale) : '—'}</td>
                      <td className="px-4 py-3 text-end text-text-2">
                        {line.totalAmount}
                      </td>
                      <td className="px-4 py-3 text-end">
                        {line.plannedMarginPct != null ? `${line.plannedMarginPct}%` : '—'}
                      </td>
                      <td className="px-4 py-3 text-end">
                        {line.expectedMarginPct != null ? `${line.expectedMarginPct}%` : '—'}
                      </td>
                      <td className={`px-4 py-3 text-end font-medium ${isBad ? 'text-tone-critical-fg' : ''}`}>
                        {line.actualMarginPct != null ? `${line.actualMarginPct}%` : '—'}
                      </td>
                      <td className={`px-4 py-3 text-end ${isBad ? 'font-medium text-tone-critical-fg' : 'text-text-2'}`}>
                        {line.deviation != null ? `${line.deviation > 0 ? '+' : ''}${line.deviation}` : '—'}
                      </td>
                      <td className="min-w-72 px-4 py-3 text-xs text-text-2">
                        <p className="font-medium text-text-1">{copy.states[line.calculationState]}</p>
                        <p className="mt-1">
                          {copy.revenue} {line.revenueAmount ?? '—'} · {copy.expectedCost} {line.expectedCostAmount ?? '—'} · {copy.actualCost} {line.actualCostAmount ?? '—'} {line.baseCurrencyCode ?? ''}
                        </p>
                        <p className="mt-1">
                          {copy.landed} {line.landedCostAmount ?? '—'} · {copy.fx} {line.currencyEffectAmount ?? '—'} · {copy.returns} {line.returnCreditAmount ?? '—'}
                        </p>
                        {line.unavailableReasons.length > 0 ? (
                          <p className="mt-1 text-tone-attention-fg">{line.unavailableReasons.join(', ')}</p>
                        ) : null}
                        <p className="mt-1 text-text-3">
                          {line.calculatedAt ? new Date(line.calculatedAt).toLocaleString(locale) : copy.notCalculated}
                        </p>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </section>
    </main>
    </>
  );
}
