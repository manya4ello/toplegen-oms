import type { ReactNode } from 'react';
import type { Locale } from '@/lib/i18n';
import type { MeetingCopy } from './meeting-copy';
import {
  moneyText, sourceHref, meetingIssues,
  type Comparison, type Display, type Drilldown, type MeetingFunnel, type MeetingReport,
  type MeetingRows, type MeetingSection, type MeetingTotals, type Section, type Stage,
} from './meeting-model';

const tableClass = 'w-full min-w-max border-collapse text-start text-sm';
const cell = 'px-3 py-2 text-start align-top';
const linkClass = 'text-accent underline underline-offset-2 focus-visible:outline focus-visible:outline-2';
const coverageKeys = {
  missing_date: 'missingDate', missing_amount: 'missingAmount',
  missing_currency: 'missingCurrency', missing_rate: 'missingRate', review: 'review',
} as const;
const periods = ['current', 'previous'] as const;

type Context = {
  copy: MeetingCopy;
  locale: Locale;
  display: Display;
  drillHref: (drill: Drilldown) => string;
};

function ReadTable({ title, headers, children }: { title: string; headers: readonly string[]; children: ReactNode }) {
  return (
    <div className="max-w-full overflow-x-auto rounded-input border border-border-1 focus-visible:outline focus-visible:outline-2" role="region" aria-label={title} tabIndex={0}>
      <table className={tableClass}>
        <thead className="bg-surface-2">
          <tr>{headers.map(header => <th key={header} scope="col" className={cell}>{header}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-border-1">{children}</tbody>
      </table>
    </div>
  );
}

export function dateText(value: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value.slice(0, 10) + 'T00:00:00Z'));
}

export function ReportDate({ value, locale }: { value: string; locale: Locale }) {
  return <time dateTime={value}><bdi>{dateText(value, locale)}</bdi></time>;
}

function Money({ amount, currency, context }: { amount: string | null; currency: string | null; context: Context }) {
  return amount !== null && currency ? <bdi className="tabular-nums">{moneyText(amount, currency, context.locale)}</bdi> : <span className="text-text-2">{context.copy.unknown}</span>;
}

function Amounts({ totals, context }: { totals: MeetingTotals; context: Context }) {
  const { copy, display } = context;
  return (
    <dl className="mt-1 grid gap-1 text-sm">
      {display !== 'ils' && <div>
        <dt className="text-text-2">{copy.original}</dt>
        <dd>{totals.currencies.length
          ? <ul>{totals.currencies.map(item => <li key={item.currency}><Money {...item} context={context} /></li>)}</ul>
          : copy.unknown}</dd>
      </div>}
      {display !== 'original' && <div>
        <dt className="text-text-2">{totals.ilsAmount !== null && (totals.coverage.missingRate || totals.coverage.missingAmount || totals.coverage.missingCurrency) ? copy.knownIls : copy.ils}</dt>
        <dd><Money amount={totals.ilsAmount} currency="ILS" context={context} /></dd>
      </div>}
    </dl>
  );
}

function Coverage({ totals, context, section, comparison, stage }: {
  totals: MeetingTotals; context: Context; section: Section; comparison: Comparison; stage?: Stage;
}) {
  const { copy, drillHref } = context;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-2" aria-label={copy.coverage}>
      {meetingIssues.map(issue => {
        const count = totals.coverage[coverageKeys[issue]];
        const label = <>{copy.issues[issue]} · <bdi>{count}</bdi></>;
        return <li key={issue} data-testid={`coverage-${issue}`}>{count
          ? <a className={linkClass} href={drillHref({ section, comparison, issue, stage, offset: 0 })}>{label}</a>
          : label}</li>;
      })}
    </ul>
  );
}

function SectionSummary({ data, context, section, comparison }: {
  data: MeetingSection; context: Context; section: Section; comparison: Comparison;
}) {
  const { copy, drillHref } = context;
  if (!('rowCount' in data)) return <p>{copy[data.status]}</p>;
  return (
    <>
      {data.status === 'partial' && data.coveredThrough && <p>{copy.partialThrough} <ReportDate value={data.coveredThrough} locale={context.locale} /></p>}
      <p className="font-medium"><bdi>{data.documentCount}</bdi> · {copy.count}</p>
      {comparison === 'unallocated' ? null : data.rowCount ? <Amounts totals={data} context={context} /> : <p className="mt-1 text-text-2">{copy.empty}</p>}
      <Coverage totals={data} context={context} section={section} comparison={comparison} />
      {data.rowCount > 0 && <a className={`mt-2 inline-flex ${linkClass}`} href={drillHref({ section, comparison, offset: 0 })}>{copy.seeRows}</a>}
    </>
  );
}

function PartyBreakdown({ data, comparison, section, context }: {
  data: MeetingSection; comparison: Comparison; section: Exclude<Section, 'funnel'>; context: Context;
}) {
  const { copy, locale } = context;
  if (!('groups' in data) || !data.groups.length) return null;
  const title = section === 'purchases' ? copy.purchaseGroups : section === 'shipments' ? copy.shipmentGroups : copy[sectionTitle[section]] + ' · ' + copy.customer;
  const regions = new Intl.DisplayNames(locale, { type: 'region' });
  return (
    <div className="space-y-2">
      <h3 className="font-medium">{copy[comparison]}</h3>
      {data.status === 'partial' && data.coveredThrough && <p>{copy.partialThrough} <ReportDate value={data.coveredThrough} locale={locale} /></p>}
      {section === 'invoices' && <ReadTable title={copy.territory} headers={[copy.territory, copy.count, copy.currency]}>
        {data.territories.map(group => <tr key={group.territory}>
          <th scope="row" className={cell}>{copy.territories[group.territory]}</th>
          <td className={cell}>{group.documentCount}</td><td className={cell}>{group.rowCount ? <Amounts totals={group} context={context} /> : '—'}</td>
        </tr>)}
      </ReadTable>}
      <ReadTable title={`${title} · ${copy[comparison]}`} headers={[section === 'purchases' ? copy.supplier : copy.customer, copy.country, copy.count, copy.currency]}>
        {data.groups.map(group => (
          <tr key={group.key}>
            <th scope="row" className={`${cell} font-medium`}><bdi>{group.name ?? copy.unknown}</bdi></th>
            <td className={cell}>{group.countryCode && /^[A-Z]{2}$/.test(group.countryCode) ? regions.of(group.countryCode) : copy.territories[group.territory]}</td>
            <td className={cell}><bdi>{group.documentCount}</bdi></td>
            <td className={cell}><Amounts totals={group} context={context} /></td>
          </tr>
        ))}
      </ReadTable>
    </div>
  );
}

function Funnel({ data, comparison, context }: { data: MeetingFunnel; comparison: 'current' | 'previous'; context: Context }) {
  const { copy, drillHref } = context;
  return (
    <div className="min-w-0 space-y-2" data-testid={`funnel-${comparison}`}>
      <h3 className="font-medium">{copy[comparison]}</h3>
      {data.status !== 'available' ? <p>{copy[data.status]}</p> : (
        <>
          <ReadTable title={`${copy.funnelTitle} · ${copy[comparison]}`} headers={[copy.stage, copy.territory, copy.count, copy.currency]}>
            {data.stages.map(stage => <FunnelStageRows key={stage.stage} stage={stage} context={context} comparison={comparison} />)}
          </ReadTable>
          {data.stages.some(stage => stage.rowCount > 0) && <a className={linkClass} href={drillHref({ section: 'funnel', comparison, offset: 0 })}>{copy.seeRows}</a>}
        </>
      )}
    </div>
  );
}

function FunnelStageRows({ stage, context, comparison }: {
  stage: Extract<MeetingFunnel, { status: 'available' }>['stages'][number]; context: Context; comparison: 'current' | 'previous';
}) {
  return (
    <>
      <tr className="bg-surface-2" data-testid={`funnel-stage-${stage.stage}`}>
        <th scope="row" className={cell}>{context.copy.stages[stage.stage]}</th>
        <td className={cell} />
        <td className={cell}><bdi>{stage.documentCount}</bdi></td>
        <td className={cell}>
          {stage.rowCount > 0 ? <Amounts totals={stage} context={context} /> : context.copy.empty}
          <Coverage totals={stage} context={context} section="funnel" comparison={comparison} stage={stage.stage} />
        </td>
      </tr>
      {stage.groups.map(group => (
        <tr key={group.territory}>
          <td className={cell}>{context.copy.stages[stage.stage]}</td>
          <th scope="row" className={`${cell} font-normal`}>{context.copy.territories[group.territory]}</th>
          <td className={cell}><bdi>{group.documentCount}</bdi></td>
          <td className={cell}><Amounts totals={group} context={context} /></td>
        </tr>
      ))}
    </>
  );
}

const sectionTitle = { invoices: 'invoiceTitle', receipts: 'receiptTitle', tradeReceipts: 'tradeReceiptTitle', shipments: 'shipmentTitle', purchases: 'purchaseTitle', funnel: 'funnelTitle' } as const;

export function MeetingReportView({ data, context }: { data: MeetingReport; context: Context }) {
  const { copy, locale } = context;

  return (
    <div className="min-w-0 space-y-8">
      <section aria-labelledby="meeting-comparison" className="space-y-3">
        <h2 id="meeting-comparison" className="text-lg font-semibold">{copy.comparison}</h2>
        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          {periods.map(comparison => <div key={comparison} data-testid={`period-${comparison}`}>
            <dt className="text-text-2">{copy[comparison]}</dt>
            <dd className="font-medium">
              <ReportDate value={data[comparison].from} locale={locale} /> – <ReportDate value={data[comparison].to} locale={locale} />
            </dd>
          </div>)}
        </dl>
        <p className="text-sm text-text-2">{copy.periodBoundaries} {context.display !== 'original' && copy.exchangeRatePolicy}</p>
        <ReadTable title={copy.comparison} headers={[copy.period, copy.current, copy.previous]}>
          {(['shipments', 'purchases', 'invoices', 'receipts', 'tradeReceipts'] as const).map(section => (
            <tr key={section}>
              <th scope="row" className={cell}>{copy[sectionTitle[section]]}{(section === 'invoices' || section === 'receipts') && ' · iCount'}</th>
              {periods.map(comparison => <td key={comparison} className={cell} data-testid={`summary-${comparison}-${section}`}>
                <SectionSummary data={data[comparison][section]} context={context} section={section} comparison={comparison} />
              </td>)}
            </tr>
          ))}
          {periods.some(period => 'combined' in data[period].receiptReconciliation) && ([
            ['linked', 'linkedReceipts'], ['additional', 'additionalReceipts'], ['combined', 'combinedReceipts'],
          ] as const).map(([key, title]) => <tr key={key}>
            <th scope="row" className={cell}>{copy[title]}</th>
            {periods.map(period => {
              const reconciliation = data[period].receiptReconciliation;
              if (!('combined' in reconciliation)) return <td key={period} className={cell}>{copy[reconciliation.status]}</td>;
              const totals = reconciliation[key];
              return <td key={period} className={cell}>
                {reconciliation.status === 'partial' && reconciliation.coveredThrough && <p>{copy.partialThrough} <ReportDate value={reconciliation.coveredThrough} locale={context.locale} /></p>}
                {totals ? totals.rowCount ? <><p>{copy.count} · {totals.documentCount}</p><Amounts totals={totals} context={context} /></> : copy.empty : copy.unresolvedOverlap}
              </td>;
            })}
          </tr>)}
        </ReadTable>
        <p className="text-sm text-text-2">{copy.receiptOverlap}</p>
      </section>

      {(['shipments', 'purchases', 'invoices', 'receipts', 'tradeReceipts'] as const).map(section => periods.some(comparison => {
        const summary = data[comparison][section];
        return 'groups' in summary && summary.groups.length > 0;
      }) && (
        <details className="min-w-0 space-y-3 rounded-input border border-border-1 bg-surface p-3" key={section}>
          <summary className="cursor-pointer font-medium">{section === 'purchases' ? copy.purchaseGroups : section === 'shipments' ? copy.shipmentGroups : copy[sectionTitle[section]] + ' · ' + copy.customer}</summary>
          {periods.map(comparison => <PartyBreakdown key={comparison} data={data[comparison][section]} context={context} comparison={comparison} section={section} />)}
        </details>
      ))}

      <section aria-labelledby="meeting-funnel" className="space-y-3">
        <h2 id="meeting-funnel" className="text-lg font-semibold">{copy.funnelTitle}</h2>
        <div className="grid gap-4 xl:grid-cols-2">
          {periods.map(comparison => <Funnel key={comparison} data={data[comparison].funnel} comparison={comparison} context={context} />)}
        </div>
      </section>

      <section aria-labelledby="meeting-unallocated" className="space-y-3">
        <h2 id="meeting-unallocated" className="text-lg font-semibold">{copy.unallocated}</h2>
        {data.coverageSources.legacyDirectTradeShipments === 'unverified_dispatch_date' &&
          <p className="text-sm text-text-2">{copy.historicalDispatchGap}</p>}
        <div className="grid gap-3 border-y border-border-1 py-3 md:grid-cols-3">
          {(['shipments', 'purchases', 'funnel'] as const).map(section => <div key={section} className="min-w-0" data-testid={`summary-unallocated-${section}`}>
            <h3 className="mb-1 font-medium">{copy[sectionTitle[section]]}</h3>
            <SectionSummary data={data.unallocated[section]} section={section} comparison="unallocated" context={context} />
          </div>)}
        </div>
      </section>

      <section aria-labelledby="meeting-companies" className="space-y-2">
        <h2 id="meeting-companies" className="text-lg font-semibold">{copy.companies}</h2>
        {data.companiesWithoutCountry.status === 'permission_required' ? <p>{copy.permission_required}</p> : data.companiesWithoutCountry.rows?.length ? (
          <>
            <p className="text-sm text-text-2">{copy.count} · <bdi>{data.companiesWithoutCountry.rows.length} / {data.companiesWithoutCountry.total}</bdi></p>
            <ul className="list-disc space-y-1 ps-5 text-sm">
              {data.companiesWithoutCountry.rows.map(company => {
                const href = sourceHref(company.href);
                return <li key={company.id}>
                  {href ? <a className={linkClass} href={href}><bdi>{company.name}</bdi></a> : <bdi>{company.name}</bdi>}
                  {company.uat ? ` · ${copy.issues.uat}` : ''}{company.review ? ` · ${copy.issues.review}` : ''}
                </li>;
              })}
            </ul>
          </>
        ) : <p>{copy.noCompanies}</p>}
      </section>
    </div>
  );
}

export function SourceRows({ data, drill, context }: { data: MeetingRows | null; drill: Drilldown; context: Context }) {
  const { copy, locale, display, drillHref } = context;
  const sourceLabels = new Map(Object.entries(copy.evidence));
  const scope = [copy[sectionTitle[drill.section]], drill.stage && copy.stages[drill.stage], copy[drill.comparison]];
  const heading = scope.filter(Boolean).join(' · ');
  return (
    <section id="meeting-source-rows" aria-labelledby="meeting-rows-title" className="scroll-mt-6 space-y-3 border-t border-border-1 pt-4" data-testid="meeting-source-rows">
      <h2 id="meeting-rows-title" className="text-lg font-semibold">{copy.rows} · {heading}</h2>
      {drill.issue && <p>{copy.byFilter} · {copy.issues[drill.issue]}</p>}
      {!data ? <p role="alert">{copy.rowFailure}</p> : data.status !== 'available' && data.status !== 'partial' ? <p>{copy[data.status]}</p> : (
        <>
          {data.status === 'partial' && data.coveredThrough && <p>{copy.partialThrough} <ReportDate value={data.coveredThrough} locale={locale} /></p>}
          <p className="text-sm">{copy.count} · <bdi>{data.total}</bdi></p>
          {data.rows.length ? (
            <ReadTable title={heading} headers={[
              copy.source, copy.sourceDate, copy.company,
              ...(display === 'ils' ? [] : [copy.original]),
              ...(display === 'original' ? [] : [copy.ils]), copy.flags,
            ]}>
              {data.rows.map(row => {
                const href = sourceHref(row.href);
                const valuationHref = row.valuationHref ? sourceHref(row.valuationHref) : undefined;
                const basis = row.dateBasis ? sourceLabels.get(row.dateBasis) : undefined;
                const reasons = row.reasons.flatMap(reason => sourceLabels.get(reason) ?? []);
                const flags = [...new Set([...row.issues, ...(row.uat ? ['uat'] as const : [])])];
                return <tr key={row.rowId} data-testid="meeting-source-row">
                  <th scope="row" className={cell}>
                    {href ? <a className={linkClass} href={href}><bdi>{row.number}</bdi></a> : <bdi>{row.number}</bdi>}
                    {valuationHref && <div className="font-normal"><a className={linkClass} href={valuationHref}>{copy.valuationDocument}</a></div>}
                  </th>
                  <td className={cell}>
                    {row.date ? <ReportDate value={row.date} locale={locale} /> : copy.noDate}
                    {basis && <div className="text-xs text-text-2">{basis}</div>}
                  </td>
                  <td className={cell}><bdi>{row.party.name ?? copy.territories[row.party.territory]}</bdi></td>
                  {display !== 'ils' && <td className={cell}><Money amount={row.amount} currency={row.currency} context={context} /></td>}
                  {display !== 'original' && <td className={cell}>
                    <Money amount={row.ilsAmount} currency="ILS" context={context} />
                    {row.rateDate && row.rateBasis !== 'identity' && <div className="text-xs text-text-2">
                      {copy.rateDate} · <ReportDate value={row.rateDate} locale={locale} />
                    </div>}
                  </td>}
                  <td className={cell}>
                    {flags.map(flag => copy.issues[flag]).join(' · ') || '—'}
                    {reasons.map(reason => <div key={reason} className="text-xs text-text-2">{reason}</div>)}
                  </td>
                </tr>;
              })}
            </ReadTable>
          ) : <p>{copy.noRows}</p>}
          {(data.offset > 0 || data.offset + data.limit < data.total) && <nav className="flex flex-wrap gap-4 text-sm" aria-label={copy.pagination}>
            {data.offset > 0 && <a className={linkClass} href={drillHref({ ...drill, offset: Math.max(0, data.offset - data.limit) })}>{copy.earlier}</a>}
            {data.offset + data.limit < data.total && <a className={linkClass} href={drillHref({ ...drill, offset: data.offset + data.limit })}>{copy.later}</a>}
          </nav>}
        </>
      )}
    </section>
  );
}
