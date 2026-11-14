import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { ApReport } from '@/lib/domain';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { Error403 } from '@/components/error-page';
import { PrintButton } from '@/components/print-button';
import {
  formatReportDateOnly,
  reportChromeCopy,
  reportDataState,
  reportHrefWithQuery,
  ReportErrorState,
  ReportKpi,
  ReportMetadata,
} from '../management-readiness';

interface Props {
  searchParams: Promise<Record<string, string>>;
}

const AP_REPORT_COPY = {
  ru: {
    eyebrow: 'Отчёты', heading: 'Кредиторская задолженность (AP)', subtitle: 'Открытые обязательства перед поставщиками с просроченными суммами и ближайшими сроками.',
    generated: 'Сформировано', sourceFreshness: 'Свежесть среза', fresh: 'актуально', stale: 'устарело', unavailable: 'недоступно', period: 'Период', allPeriod: 'Все открытые обязательства', metadata: 'Метаданные отчёта', back: 'Отчёты', company: 'Компания', companyPlaceholder: 'Название содержит…', apply: 'Применить', export: 'Экспорт Excel', summary: 'Итог', totalOwed: 'Всего к оплате', totalOverdue: 'Просрочено', counterparties: 'Компании-поставщики', rows: 'Поставщики', companyColumn: 'Компания', owedColumn: 'Всего к оплате', overdueColumn: 'Просрочено', dueColumn: 'Самый ранний срок', currencyColumn: 'Валюта', empty: 'Нет открытых обязательств по выбранным фильтрам.', unavailableRows: 'Отчёт недоступен: сервер вернул ошибку. Это не пустой период.', loadErrorTitle: 'Не удалось загрузить отчёт', loadErrorDetail: 'Сервер вернул ошибку. Повторите попытку; исходные данные не подменены пустым результатом.', retry: 'Повторить', zero: '0', statusAvailable: 'Данные доступны', statusEmpty: 'Нет строк', statusUnavailable: 'Данные недоступны',
  },
  en: {
    eyebrow: 'Reports', heading: 'Payables (AP)', subtitle: 'Open supplier obligations with overdue amounts and the earliest due dates.',
    generated: 'Generated', sourceFreshness: 'Snapshot freshness', fresh: 'fresh', stale: 'stale', unavailable: 'unavailable', period: 'Period', allPeriod: 'All open obligations', metadata: 'Report metadata', back: 'Reports', company: 'Company', companyPlaceholder: 'Name contains…', apply: 'Apply', export: 'Export Excel', summary: 'Summary', totalOwed: 'Total owed', totalOverdue: 'Overdue', counterparties: 'Supplier companies', rows: 'Suppliers', companyColumn: 'Company', owedColumn: 'Total owed', overdueColumn: 'Overdue', dueColumn: 'Oldest due', currencyColumn: 'CCY', empty: 'No open payables match the selected filters.', unavailableRows: 'Report unavailable: the server returned an error. This is not an empty period.', loadErrorTitle: 'Couldn’t load the report', loadErrorDetail: 'The server returned an error. Retry the request; the source was not replaced with an empty result.', retry: 'Retry', zero: '0', statusAvailable: 'Data available', statusEmpty: 'No rows', statusUnavailable: 'Data unavailable',
  },
  he: {
    eyebrow: 'דוחות', heading: 'זכאים (AP)', subtitle: 'התחייבויות פתוחות לספקים עם סכומים באיחור ומועדי פירעון הקרובים.',
    generated: 'נוצר', sourceFreshness: 'עדכניות תמונת המצב', fresh: 'עדכני', stale: 'מיושן', unavailable: 'לא זמין', period: 'תקופה', allPeriod: 'כל ההתחייבויות הפתוחות', metadata: 'מטא־נתונים של הדוח', back: 'דוחות', company: 'חברה', companyPlaceholder: 'השם מכיל…', apply: 'החלה', export: 'ייצוא Excel', summary: 'סיכום', totalOwed: 'סה״כ לתשלום', totalOverdue: 'באיחור', counterparties: 'חברות ספקים', rows: 'ספקים', companyColumn: 'חברה', owedColumn: 'סה״כ לתשלום', overdueColumn: 'באיחור', dueColumn: 'מועד מוקדם ביותר', currencyColumn: 'מטבע', empty: 'אין זכאים פתוחים התואמים למסננים.', unavailableRows: 'הדוח אינו זמין: השרת החזיר שגיאה. אין מדובר בתקופה ריקה.', loadErrorTitle: 'טעינת הדוח נכשלה', loadErrorDetail: 'השרת החזיר שגיאה. נסו שוב; נתוני המקור לא הוחלפו בתוצאה ריקה.', retry: 'ניסיון חוזר', zero: '0', statusAvailable: 'הנתונים זמינים', statusEmpty: 'אין שורות', statusUnavailable: 'הנתונים אינם זמינים',
  },
} as const;

function formatAmount(value: string, locale: string): string {
  const amount = Number.parseFloat(value);
  return Number.isFinite(amount) ? amount.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value;
}

function formatMoneyTotals(totals: Map<string, number>, locale: string, zero: string): string {
  if (totals.size === 0) return zero;
  return [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, amount]) => `${amount.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`)
    .join(' · ');
}

function summarizePayables(lines: ApReport['lines'], locale: string, zero: string) {
  const owedTotals = new Map<string, number>();
  const overdueTotals = new Map<string, number>();
  const counterparties = new Set<string>();
  let hasOverdue = false;
  const preparedLines = lines.map((line) => {
    counterparties.add(line.companyName);
    const owed = Number.parseFloat(line.totalOwed);
    const overdue = Number.parseFloat(line.overdueAmount);
    if (Number.isFinite(owed)) {
      owedTotals.set(line.currencyCode, (owedTotals.get(line.currencyCode) ?? 0) + owed);
    }
    if (Number.isFinite(overdue)) {
      overdueTotals.set(
        line.currencyCode,
        (overdueTotals.get(line.currencyCode) ?? 0) + overdue,
      );
    }
    const isOverdue = Number.isFinite(overdue) && overdue > 0;
    hasOverdue ||= isOverdue;
    return {
      line,
      isOverdue,
      totalOwed: formatAmount(line.totalOwed, locale),
      overdueAmount: formatAmount(line.overdueAmount, locale),
    };
  });

  return {
    preparedLines,
    hasOverdue,
    totalOwed: formatMoneyTotals(owedTotals, locale, zero),
    totalOverdue: formatMoneyTotals(overdueTotals, locale, zero),
    counterpartyCount: counterparties.size,
  };
}

export default async function ApReportPage({ searchParams }: Props) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale();
  const copy = AP_REPORT_COPY[locale];

  const params = await searchParams;
  const { companyName = '' } = params;
  const qs = new URLSearchParams();
  if (companyName) qs.set('companyName', companyName);

  let report: ApReport = { filter: {}, lines: [], generatedAt: '' };
  let loadError = false;
  try {
    report = await apiFetch<ApReport>(`/reports/ap?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return <Error403 permission="balances.read" />;
    }
    loadError = true;
  }

  const exportHref = reportHrefWithQuery('/api/reports/ap/export', qs);
  const retryHref = reportHrefWithQuery('/app/reports/ap', qs);
  const { state: dataState, label: stateLabel } = reportDataState(
    loadError,
    report.lines.length,
    copy,
  );
  const summary = summarizePayables(report.lines, locale, copy.zero);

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
        <section className="mx-auto max-w-7xl space-y-5">
          <header className="rounded-card border border-border-1 bg-surface p-5 shadow-flat sm:p-6">
            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-medium text-accent">{copy.eyebrow}</p>
                <h1 className="mt-1 break-words text-2xl font-semibold tracking-tight sm:text-3xl">{copy.heading}</h1>
                <p className="mt-2 max-w-3xl break-words text-sm leading-6 text-text-2">{copy.subtitle}</p>
                {!loadError ? (
                  <ReportMetadata
                    generatedAt={report.generatedAt}
                    period={copy.allPeriod}
                    locale={locale}
                    copy={reportChromeCopy(copy)}
                  />
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <PrintButton />
                <Link href="/app/reports" className="inline-flex min-h-9 items-center rounded-input border border-border-2 bg-surface px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.back}</Link>
              </div>
            </div>
          </header>

          {loadError ? <ReportErrorState title={copy.loadErrorTitle} detail={copy.loadErrorDetail} retryHref={retryHref} retryLabel={copy.retry} /> : null}

          <form method="get" className="rounded-card border border-border-1 bg-surface p-4 shadow-flat">
            <div className="flex flex-wrap items-end gap-3">
              <label htmlFor="companyName" className="grid min-w-52 flex-1 gap-1 text-xs font-medium text-text-2">
                {copy.company}
                <input id="companyName" type="text" name="companyName" defaultValue={companyName} placeholder={copy.companyPlaceholder} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1 placeholder:text-text-3 focus:outline-none focus:ring-2 focus:ring-accent-border" />
              </label>
              <button type="submit" className="min-h-9 rounded-input border border-accent bg-accent px-4 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.apply}</button>
              <a href={exportHref} className="inline-flex min-h-9 items-center rounded-input border border-border-2 bg-surface px-4 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.export}</a>
            </div>
          </form>

          {!loadError ? (
            <section className="grid gap-3 sm:grid-cols-3" aria-label={copy.summary}>
              <ReportKpi label={copy.totalOwed} value={summary.totalOwed} />
              <ReportKpi
                label={copy.totalOverdue}
                value={summary.totalOverdue}
                tone={summary.hasOverdue ? 'critical' : 'neutral'}
              />
              <ReportKpi label={copy.counterparties} value={summary.counterpartyCount} />
            </section>
          ) : null}

          {!loadError ? <section data-state={dataState} className="overflow-x-auto rounded-card border border-border-1 bg-surface shadow-flat" aria-label={`${copy.rows}: ${stateLabel}`}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-1 px-5 py-4">
              <h2 className="text-sm font-semibold text-text-1">{copy.rows}</h2>
              {!loadError ? <span className="text-xs text-text-3">{stateLabel}</span> : null}
            </div>
            {report.lines.length === 0 ? (
              <p role="status" className="px-5 py-8 text-sm text-text-2">
                {copy.empty}
              </p>
            ) : (
              <table className="w-full min-w-[680px] text-sm">
                <caption className="sr-only">{copy.rows}</caption>
                <thead className="bg-surface-2">
                  <tr className="border-b border-border-1">
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.companyColumn}</th>
                    <th scope="col" className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.owedColumn}</th>
                    <th scope="col" className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.overdueColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.dueColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.currencyColumn}</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.preparedLines.map(({ line, isOverdue, totalOwed, overdueAmount }, index) => {
                    return (
                      <tr key={`${line.companyName}-${line.currencyCode}-${index}`} className={`border-b border-border-1 last:border-0 ${isOverdue ? 'bg-tone-critical-bg' : 'hover:bg-surface-2'}`}>
                        <td className="px-4 py-3 font-medium text-text-1">{line.companyName}</td>
                        <td className="px-4 py-3 text-end tnum">{totalOwed}</td>
                        <td className={`px-4 py-3 text-end tnum ${isOverdue ? 'font-semibold text-tone-critical-fg' : ''}`}>{overdueAmount}</td>
                        <td className="px-4 py-3 text-text-2">{formatReportDateOnly(line.oldestDueDate, locale, '—')}</td>
                        <td className="px-4 py-3 font-mono text-xs text-text-2">{line.currencyCode}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section> : null}
        </section>
      </main>
    </>
  );
}
