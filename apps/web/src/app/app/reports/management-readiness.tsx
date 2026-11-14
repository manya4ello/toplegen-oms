import type {
  ManagementDataState,
  ManagementLineage,
  ManagementPicture,
} from '@/lib/domain';
import type { MetricCopyLocale } from '@/lib/capture-metric-copy';
import { readinessBreakdown } from './readiness-breakdown';

export const managementDataStateClass: Record<ManagementDataState, string> = {
  available: 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg',
  partial: 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg',
  unavailable: 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg',
};

const reportKpiToneClass = {
  neutral: 'border-border-1 bg-surface text-text-1',
  available: managementDataStateClass.available,
  partial: managementDataStateClass.partial,
  unavailable: managementDataStateClass.unavailable,
  critical: 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg',
} as const;

const sourceLabels: Record<MetricCopyLocale, Record<string, string>> = {
  ru: {
    tasks: 'Контролируемые задачи',
    sales_orders: 'Заказы клиентов',
    margin_snapshots: 'Снимки маржи',
    purchase_order_lines: 'Строки заказов поставщикам',
    inventory_movements: 'Движения товара',
    balance_entries: 'Записи дебиторской задолженности',
    vat_recoveries: 'Реестр возмещения НДС',
    liquidity_snapshots: 'Снимки банковских и кассовых счетов',
    capture_events: 'События вмешательства руководителя',
    ai_execution_metrics: 'Результаты выполнения ИИ',
    capture_metrics: 'Воспроизводимые метрики фиксации и контроля',
  },
  en: {
    tasks: 'Controlled tasks',
    sales_orders: 'Sales orders',
    margin_snapshots: 'Margin snapshots',
    purchase_order_lines: 'Purchase order lines',
    inventory_movements: 'Inventory movements',
    balance_entries: 'Receivable balance entries',
    vat_recoveries: 'VAT recovery ledger',
    liquidity_snapshots: 'Bank and cash snapshots',
    capture_events: 'Manager intervention events',
    ai_execution_metrics: 'AI execution outcomes',
    capture_metrics: 'Reproducible capture and control metrics',
  },
  he: {
    tasks: 'משימות מבוקרות',
    sales_orders: 'הזמנות לקוחות',
    margin_snapshots: 'תמונות מצב של רווחיות',
    purchase_order_lines: 'שורות הזמנות מספקים',
    inventory_movements: 'תנועות מלאי',
    balance_entries: 'רשומות יתרות לקוחות',
    vat_recoveries: 'יומן החזר מע״מ',
    liquidity_snapshots: 'תמונות מצב של חשבונות בנק וקופה',
    capture_events: 'אירועי התערבות מנהל',
    ai_execution_metrics: 'תוצאות ביצועי בינה מלאכותית',
    capture_metrics: 'מדדי קליטה ובקרה הניתנים לשחזור',
  },
};

export function managementSourceLabel(
  source: ManagementLineage['sources'][number],
  locale: MetricCopyLocale,
): string {
  return sourceLabels[locale][source.code] ?? source.label;
}

interface ReadinessCopy {
  readiness: string;
  contributingSections: string;
  attentionSources: string;
  readinessBreakdown: string;
  notCounted: string;
  staleButCounted: string;
  notCountedSummary: string;
  sourceUpdated: string;
  stale: string;
  unavailable: string;
  partial: string;
  available: string;
}

export interface ReadinessSection {
  code: string;
  label: string;
  lineage: ManagementLineage;
}

interface Props {
  readiness: ManagementPicture['measurement']['managementPictureReadiness'];
  sections: ReadinessSection[];
  locale: MetricCopyLocale;
  copy: ReadinessCopy;
}

export interface ReportChromeCopy {
  metadata: string;
  generated: string;
  sourceFreshness: string;
  fresh: string;
  stale: string;
  unavailable: string;
  period: string;
  allPeriod: string;
}

export interface ReportDataStateCopy {
  statusAvailable: string;
  statusEmpty: string;
  statusUnavailable: string;
}

export function reportChromeCopy(copy: ReportChromeCopy): ReportChromeCopy {
  return {
    metadata: copy.metadata,
    generated: copy.generated,
    sourceFreshness: copy.sourceFreshness,
    fresh: copy.fresh,
    stale: copy.stale,
    unavailable: copy.unavailable,
    period: copy.period,
    allPeriod: copy.allPeriod,
  };
}

export function reportHrefWithQuery(path: string, query: URLSearchParams): string {
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

export function formatReportDateOnly(
  value: string | null,
  locale: string,
  fallback: string,
): string {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toLocaleDateString(locale);
}

export function reportDataState(
  loadError: boolean,
  rowCount: number,
  copy: ReportDataStateCopy,
): { state: 'available' | 'empty' | 'unavailable'; label: string } {
  if (loadError) return { state: 'unavailable', label: copy.statusUnavailable };
  if (rowCount === 0) return { state: 'empty', label: copy.statusEmpty };
  return { state: 'available', label: copy.statusAvailable };
}

interface ReportMetadataProps {
  generatedAt: string | null | undefined;
  sourceFreshnessAt?: string | null;
  stale?: boolean;
  period: string;
  locale: MetricCopyLocale;
  copy: ReportChromeCopy;
}

function formatReportDate(value: string | null | undefined, locale: MetricCopyLocale): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString(locale);
}

/** Shared metadata row that keeps generation time distinct from source freshness. */
export function ReportMetadata({
  generatedAt,
  sourceFreshnessAt,
  stale = false,
  period,
  locale,
  copy,
}: ReportMetadataProps) {
  const generatedLabel = formatReportDate(generatedAt, locale) ?? copy.unavailable;
  const freshnessAt = formatReportDate(sourceFreshnessAt, locale);
  const freshnessLabel = freshnessAt ? (stale ? copy.stale : copy.fresh) : copy.unavailable;

  return (
    <dl
      aria-label={copy.metadata}
      className="mt-3 grid gap-x-5 gap-y-2 text-xs text-text-3 sm:grid-cols-3"
    >
      <div className="min-w-0">
        <dt className="font-medium text-text-2">{copy.generated}</dt>
        <dd className="mt-0.5 break-words">{generatedLabel}</dd>
      </div>
      <div className="min-w-0">
        <dt className="font-medium text-text-2">{copy.sourceFreshness}</dt>
        <dd className="mt-0.5 flex flex-wrap items-center gap-2">
          <span className={`font-medium ${stale ? 'text-tone-attention-fg' : ''}`}>{freshnessLabel}</span>
          {freshnessAt ? <span className="break-words">{freshnessAt}</span> : null}
        </dd>
      </div>
      <div className="min-w-0">
        <dt className="font-medium text-text-2">{copy.period}</dt>
        <dd className="mt-0.5 break-words">{period || copy.allPeriod}</dd>
      </div>
    </dl>
  );
}

export function ReportKpi({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: string | number;
  hint?: string;
  tone?: keyof typeof reportKpiToneClass;
}) {
  return (
    <article className={`min-w-0 rounded-card border p-4 shadow-flat ${reportKpiToneClass[tone]}`}>
      <p className="text-xs font-medium">{label}</p>
      <p className="mt-1 break-words text-xl font-semibold tnum">{value}</p>
      {hint ? <p className="mt-1 break-words text-xs text-text-2">{hint}</p> : null}
    </article>
  );
}

export function ReportErrorState({
  title,
  detail,
  retryHref,
  retryLabel,
}: {
  title: string;
  detail: string;
  retryHref: string;
  retryLabel: string;
}) {
  return (
    <section
      role="alert"
      className="flex flex-col gap-3 rounded-card border border-tone-critical-bd bg-tone-critical-bg p-5 text-tone-critical-fg sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <h2 className="font-semibold">{title}</h2>
        <p className="mt-1 break-words text-sm">{detail}</p>
      </div>
      <a
        href={retryHref}
        className="inline-flex min-h-9 shrink-0 items-center justify-center rounded-input border border-tone-critical-bd bg-surface px-4 text-sm font-medium text-tone-critical-fg hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
      >
        {retryLabel}
      </a>
    </section>
  );
}

export function reportRefreshHref(query: URLSearchParams): string {
  const search = query.toString();
  return search ? `/app/reports?${search}` : '/app/reports';
}

export function ManagementStateChip({ state, label }: { state: ManagementDataState; label: string }) {
  return (
    <span className={`inline-flex rounded-pill border px-2 py-0.5 text-[11px] font-medium ${managementDataStateClass[state]}`}>
      {label}
    </span>
  );
}

export function ManagementReadiness({ readiness, sections, locale, copy }: Props) {
  // The percentage was a bare number, and the ratio beside it did not reconcile
  // with the list under it: only an unavailable section lowers readiness, while
  // a stale-but-available one appeared in that list and still counted in full.
  // The whole arithmetic is now on the page, one row per section.
  const breakdown = readinessBreakdown(
    sections.map(({ code, label, lineage }) => ({
      code,
      label,
      state: lineage.state,
      stale: lineage.stale,
    })),
  );
  const lineageByCode = new Map(sections.map((s) => [s.code, s.lineage]));
  const notCounted = breakdown.rows.filter((row) => !row.counted).length;

  return (
    <article className={`col-span-2 rounded-card border p-4 shadow-flat ${managementDataStateClass[readiness.state]}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium">{copy.readiness}</p>
          <p className="mt-1 text-2xl font-semibold tnum">
            {Math.round(readiness.value * 100)}%
          </p>
        </div>
        <p className="text-xs font-medium tnum">
          {copy.contributingSections}: {readiness.availableSections} / {readiness.requiredSections}
        </p>
      </div>

      {breakdown.total > 0 ? (
        <details className="mt-3 border-t border-current/20 pt-3">
          <summary className="cursor-pointer list-none rounded-input text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">
            {copy.readinessBreakdown}
            {notCounted > 0 ? ` · ${notCounted} ${copy.notCountedSummary}` : ''}
          </summary>
          <ul className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
            {breakdown.rows.map((row) => {
              const lineage = lineageByCode.get(row.code);
              return (
                <li key={row.code} className="min-w-0 rounded-input border border-current/20 bg-surface/60 px-3 py-2 text-text-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-text-1">{row.label}</span>
                    {row.state !== 'available' ? (
                      <ManagementStateChip state={row.state} label={copy[row.state]} />
                    ) : null}
                    {row.stale ? (
                      <ManagementStateChip state="partial" label={copy.stale} />
                    ) : null}
                    {row.note === 'not_counted' ? (
                      <span className="text-text-3">{copy.notCounted}</span>
                    ) : null}
                    {row.note === 'stale_but_counted' ? (
                      <span className="text-tone-attention-fg">{copy.staleButCounted}</span>
                    ) : null}
                  </div>
                  {lineage ? (
                    <p className="mt-1 break-words text-text-3">
                      {lineage.sources.map((source) => managementSourceLabel(source, locale)).join(' · ')}
                    </p>
                  ) : null}
                  {lineage?.stale && lineage.freshnessAt ? (
                    <p className="mt-1 text-tone-attention-fg">
                      {copy.sourceUpdated}: {new Date(lineage.freshnessAt).toLocaleString(locale)}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </article>
  );
}
