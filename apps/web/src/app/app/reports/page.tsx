import Link from 'next/link';
import { AnalyticsLinks, analyticsLinks } from './analytics/report-links';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type {
  ManagementLineage,
  ManagementPicture,
} from '@/lib/domain';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { Error403 } from '@/components/error-page';
import { availableTotal } from '@/lib/finance-presentation';
import {
  metricCodeLabel,
  type MetricCopyLocale,
} from '@/lib/capture-metric-copy';
import {
  ManagementReadiness,
  managementDataStateClass,
  ReportErrorState,
  reportRefreshHref,
} from './management-readiness';
import { WORK_COUNTER_COPY } from '@/lib/work-counter-copy';
import { MANAGEMENT_COPY, type Copy } from './management-copy';
import { Lineage, StateChip } from './management-lineage';

export const metadata = { title: 'Management picture | Toplegen' };

interface Props {
  searchParams: Promise<Record<string, string>>;
}

function totals(rows: Array<{ currencyCode: string; amount: string }>): string {
  return rows.length > 0
    ? rows.map((row) => `${Number(row.amount).toLocaleString()} ${row.currencyCode}`).join(' · ')
    : '0';
}

function quantities(rows: Array<{ uom: string; quantity: number }>): string {
  return rows.length > 0
    ? rows.map((row) => `${row.quantity.toLocaleString()} ${row.uom}`).join(' · ')
    : '0';
}

function pct(value: number | null): string {
  return value == null ? '—' : `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}

function Section({ title, hint, lineage, copy, locale, children, action }: { title: string; hint?: string; lineage: ManagementLineage; copy: Copy; locale: MetricCopyLocale; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="rounded-card border border-border-1 bg-surface shadow-flat">
      <header className="flex flex-col gap-3 border-b border-border-1 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text-1">{title}</h2>
          {hint ? <p className="mt-1 text-sm text-text-3">{hint}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">{action}<Lineage value={lineage} copy={copy} locale={locale} /></div>
      </header>
      {children}
    </section>
  );
}

export default async function ReportsPage({ searchParams }: Props) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale();
  const copy = MANAGEMENT_COPY[locale];
  const counterCopy = WORK_COUNTER_COPY[locale];
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const key of ['dateFrom', 'dateTo', 'companyName', 'search', 'waitingParty', 'exception', 'overdue']) {
    if (params[key]) query.set(key, params[key]);
  }
  const refreshHref = reportRefreshHref(query);

  async function reportPermissions() {
    try {
      const me = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', { headers: { Authorization: 'Bearer ' + token } });
      return me.user.permissions;
    } catch {
      return [];
    }
  }
  let picture: ManagementPicture;
  try {
    picture = await apiFetch<ManagementPicture>(`/reports/management-picture?${query.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      const missing = Array.isArray(error.payload.missingPermissions)
        ? String(error.payload.missingPermissions[0] ?? 'tasks.oversee')
        : 'tasks.oversee';
      const permissions = await reportPermissions();
      if (!analyticsLinks.some(link => link.permissions.every(p => permissions.includes(p)))) {
        return <Error403 permission={missing} />;
      }
      return <><div className="p-4"><AnalyticsLinks locale={locale} permissions={permissions}/></div><Error403 permission={missing} /></>;
    }
    return (
      <main className="page-bg min-h-screen bg-canvas px-4 py-6 text-text-1 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-[1500px]">
          <ReportErrorState
            title={copy.loadErrorTitle}
            detail={copy.loadErrorDetail}
            retryHref={refreshHref}
            retryLabel={copy.retry}
          />
        </div>
      </main>
    );
  }

  const readiness = picture.measurement.managementPictureReadiness;
  const KPI = [
    { label: copy.openWork, value: picture.openWork.summary.total, tone: 'available' as const, hint: counterCopy.reportsAllActive },
    { label: `${copy.overdue} · ${copy.openWork}`, value: picture.openWork.summary.overdue, tone: picture.openWork.summary.overdue > 0 ? 'unavailable' as const : 'available' as const },
    { label: `${copy.overdue} · ${copy.portfolio}`, value: picture.unshippedPortfolio.overdueCount, tone: picture.unshippedPortfolio.overdueCount > 0 ? 'unavailable' as const : 'available' as const },
    { label: copy.exceptions, value: picture.openWork.summary.exceptions, tone: picture.openWork.summary.exceptions > 0 ? 'partial' as const : 'available' as const, hint: counterCopy.reportsExceptions },
  ];
  const readinessSections = [
    { code: 'open_work', label: copy.openWork, lineage: picture.openWork.lineage },
    { code: 'order_intake', label: copy.intake, lineage: picture.orderIntake.lineage },
    { code: 'unshipped_portfolio', label: copy.portfolio, lineage: picture.unshippedPortfolio.lineage },
    { code: 'working_capital', label: copy.workingCapital, lineage: picture.workingCapital.lineage },
    { code: 'receivables', label: copy.receivables, lineage: picture.receivables.lineage },
    { code: 'vat_recovery', label: copy.vat, lineage: picture.vatRecovery.lineage },
    { code: 'liquidity', label: copy.liquidity, lineage: picture.liquidity.lineage },
    { code: 'margin', label: copy.margin, lineage: picture.margin.lineage },
    { code: 'interventions', label: copy.interventions, lineage: picture.interventions.lineage },
  ];
  const detailLinks = [
    { href: '/app/reports/sales', label: copy.sales },
    { href: '/app/reports/ar', label: copy.ar },
    { href: '/app/reports/ap', label: copy.ap },
    { href: '/app/reports/margin', label: copy.marginReport },
    { href: '/app/my-work', label: copy.work },
    { href: '/app/balances', label: copy.balances },
  ];

  return (
    <main className="page-bg min-h-screen bg-canvas px-4 py-6 text-text-1 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-[1500px] space-y-5">
        <header className="flex flex-col gap-4 border-b border-border-1 pb-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">{copy.heading}</h1>
            <AnalyticsLinks locale={locale} permissions={await reportPermissions()}/>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-text-2">{copy.subtitle}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-3">
              <span>{copy.generated}: {new Date(picture.generatedAt).toLocaleString(locale)}</span>
              <span aria-hidden="true">·</span>
              <a href={refreshHref} className="font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">
                {copy.refreshReport}
              </a>
            </p>
          </div>
          <nav aria-label={copy.reports} className="flex flex-wrap gap-2 text-sm">
            {detailLinks.map(({ href, label }) => <Link key={href} href={href} className="rounded-input border border-border-2 bg-surface px-3 py-2 text-text-2 hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{label}</Link>)}
          </nav>
        </header>

        <form method="GET" className="rounded-card border border-border-1 bg-surface p-4 shadow-flat">
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-xs text-text-3">{copy.from}<input name="dateFrom" type="date" defaultValue={params.dateFrom} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1" /></label>
            <label className="grid gap-1 text-xs text-text-3">{copy.to}<input name="dateTo" type="date" defaultValue={params.dateTo} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1" /></label>
            <label className="grid min-w-48 flex-1 gap-1 text-xs text-text-3">{copy.customer}<input name="companyName" defaultValue={params.companyName} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1" /></label>
            <label className="grid min-w-48 flex-1 gap-1 text-xs text-text-3">{copy.search}<input name="search" defaultValue={params.search} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1" /></label>
            <label className="grid gap-1 text-xs text-text-3">{copy.waitingParty}<select name="waitingParty" defaultValue={params.waitingParty ?? ''} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1"><option value="">{copy.any}</option><option value="customer">{copy.customerWait}</option><option value="supplier">{copy.supplierWait}</option><option value="internal">{copy.internalWait}</option><option value="system">{copy.systemWait}</option><option value="other">{copy.otherWait}</option></select></label>
            <label className="flex min-h-9 items-center gap-2 text-sm text-text-2"><input name="exception" type="checkbox" value="true" defaultChecked={params.exception === 'true'} />{copy.exceptionsOnly}</label>
            <label className="flex min-h-9 items-center gap-2 text-sm text-text-2"><input name="overdue" type="checkbox" value="true" defaultChecked={params.overdue === 'true'} />{copy.overdueOnly}</label>
            <button className="min-h-9 rounded-input bg-accent px-4 text-sm font-medium text-text-inverse hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.apply}</button>
            <Link href="/app/reports" className="inline-flex min-h-9 items-center rounded-input border border-border-2 px-4 text-sm text-text-2 hover:border-text-1">{copy.clear}</Link>
          </div>
        </form>

        <section className="grid grid-cols-2 gap-3 lg:grid-cols-6" aria-label={copy.readiness}>
          <ManagementReadiness
            readiness={readiness}
            sections={readinessSections}
            locale={locale}
            copy={copy}
          />
          {KPI.map((item) => (
            <div key={item.label} className={`rounded-card border p-4 shadow-flat ${managementDataStateClass[item.tone]}`}>
              <p className="text-xs font-medium">{item.label}</p>
              <p className="mt-1 text-2xl font-semibold tnum">{item.value}</p>
              {'hint' in item && item.hint ? <p className="mt-1 text-[11px] leading-4">{item.hint}</p> : null}
            </div>
          ))}
        </section>

        <Section title={copy.openWork} hint={counterCopy.reportsAllActive} lineage={picture.openWork.lineage} copy={copy} locale={locale} action={<Link href="/app/my-work" className="text-sm text-accent hover:underline">{copy.work}</Link>}>
          {picture.openWork.items.length === 0 ? <p className="p-5 text-sm text-text-3">{copy.noWork}</p> : (
            <div className="overflow-x-auto"><table className="w-full min-w-[920px] text-sm"><thead className="bg-surface-2 text-left text-xs text-text-3"><tr><th className="px-4 py-2">{copy.state}</th><th className="px-4 py-2">{copy.openWork}</th><th className="px-4 py-2">{copy.owner}</th><th className="px-4 py-2">{copy.waitFor}</th><th className="px-4 py-2">{copy.due}</th><th className="px-4 py-2">{copy.next}</th></tr></thead><tbody>{picture.openWork.items.map((item) => <tr key={item.id} className="border-t border-border-1 align-top"><td className="px-4 py-3"><span className={item.isOverdue ? 'text-tone-critical-fg' : item.isException ? 'text-tone-attention-fg' : 'text-text-2'}>{item.isOverdue ? copy.overdue : item.isException ? copy.exceptions : item.status}</span></td><td className="px-4 py-3"><Link href={`/app/my-tasks/${item.id}`} className="font-medium text-text-1 hover:text-accent">{item.taskNo} · {item.title}</Link><p className="mt-1 text-xs text-text-3">{item.companyName ?? item.processKey ?? '—'}</p></td><td className="px-4 py-3">{item.assigneeName ?? item.responsibleRoleCode ?? '—'}</td><td className="px-4 py-3">{item.waitingPartyName ?? item.waitingPartyType ?? '—'}{item.waitingReason ? <p className="mt-1 text-xs text-text-3">{item.waitingReason}</p> : null}</td><td className="px-4 py-3 tnum">{item.dueDate ? new Date(item.dueDate).toLocaleDateString(locale) : '—'}</td><td className="min-w-[20rem] max-w-none whitespace-normal break-words px-4 py-3" title={item.nextAction ?? item.exceptionReason ?? undefined}>{item.nextAction ?? item.exceptionReason ?? '—'}</td></tr>)}</tbody></table></div>
          )}
        </Section>

        <div className="grid gap-5 xl:grid-cols-[0.8fr_1.2fr]">
          <Section title={copy.intake} hint={copy.intakeHint} lineage={picture.orderIntake.lineage} copy={copy} locale={locale}>
            <div className="grid gap-4 p-5 sm:grid-cols-2"><div><p className="text-xs text-text-3">{copy.total}</p><p className="mt-1 text-2xl font-semibold tnum">{picture.orderIntake.count}</p></div><div><p className="text-xs text-text-3">{copy.nativeTotals}</p><p className="mt-1 font-medium tnum">{totals(picture.orderIntake.nativeTotals)}</p></div><div><p className="text-xs text-text-3">{copy.baseView}</p><p className="mt-1 font-medium tnum">{picture.orderIntake.baseRevenueAmount ?? '—'} {picture.orderIntake.baseRevenueAmount ? picture.orderIntake.baseCurrencyCode : ''}</p></div><div><p className="text-xs text-text-3">{copy.planned} / {copy.expected} / {copy.actual}</p><p className="mt-1 font-medium tnum">{pct(picture.orderIntake.avgPlannedMarginPct)} · {pct(picture.orderIntake.avgExpectedMarginPct)} · {pct(picture.orderIntake.avgActualMarginPct)}</p></div></div>
          </Section>
          <Section title={copy.portfolio} hint={copy.portfolioHint} lineage={picture.unshippedPortfolio.lineage} copy={copy} locale={locale}>
            {picture.unshippedPortfolio.items.length === 0 ? <p className="p-5 text-sm text-text-3">{copy.noPortfolio}</p> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm"><thead className="bg-surface-2 text-left text-xs text-text-3"><tr><th className="px-4 py-2">{copy.openWork}</th><th className="px-4 py-2">{copy.age}</th><th className="px-4 py-2">{copy.due}</th><th className="px-4 py-2">{copy.amount}</th><th className="px-4 py-2">{copy.planned} / {copy.expected} / {copy.actual}</th></tr></thead><tbody>{picture.unshippedPortfolio.items.map((item) => <tr key={item.id} className="border-t border-border-1"><td className="px-4 py-3"><Link href={`/app/sales-orders/${item.id}`} className="font-medium hover:text-accent">{item.orderNo}</Link><p className="text-xs text-text-3">{item.customerName}</p></td><td className="px-4 py-3 tnum">{item.ageDays}</td><td className={`px-4 py-3 tnum ${item.overdue ? 'text-tone-critical-fg' : ''}`}>{item.promisedDate}</td><td className="px-4 py-3 tnum">{item.amount} {item.currencyCode}</td><td className="px-4 py-3 tnum"><StateChip state={item.marginState} copy={copy} /> <span className="ms-2">{pct(item.plannedMarginPct)} · {pct(item.expectedMarginPct)} · {pct(item.actualMarginPct)}</span></td></tr>)}</tbody></table></div>}
          </Section>
        </div>

        <Section title={copy.workingCapital} lineage={picture.workingCapital.lineage} copy={copy} locale={locale}>
          <div className="divide-y divide-border-1">{picture.workingCapital.stages.map((stage) => <Link key={stage.code} href={stage.drilldownHref} className="grid gap-2 px-5 py-4 hover:bg-surface-2 sm:grid-cols-[1.4fr_0.4fr_1fr_1fr] sm:items-center"><span className="font-medium">{copy.stages[stage.code as keyof typeof copy.stages] ?? stage.code}</span><span className="text-sm text-text-3">{stage.itemCount} {copy.items}</span><span className="text-sm tnum">{quantities(stage.quantities)}</span><span className="flex items-center gap-2 text-sm tnum"><StateChip state={stage.state} copy={copy} /> {totals(stage.nativeAmounts)}</span></Link>)}</div>
        </Section>

        <div className="grid gap-5 xl:grid-cols-2">
          <Section title={copy.receivables} lineage={picture.receivables.lineage} copy={copy} locale={locale} action={<Link href="/app/balances" className="text-sm text-accent hover:underline">{copy.balances}</Link>}>
            <div className="grid grid-cols-2 gap-3 border-b border-border-1 p-5"><div><p className="text-xs text-text-3">{copy.total}</p><p className="font-semibold tnum">{totals(picture.receivables.nativeTotals)}</p></div><div><p className="text-xs text-text-3">{copy.overdue}</p><p className="font-semibold text-tone-critical-fg tnum">{totals(picture.receivables.overdueNativeTotals)}</p></div></div>
            {picture.receivables.items.length === 0 ? <p className="p-5 text-sm text-text-3">{copy.noReceivables}</p> : <div className="divide-y divide-border-1">{picture.receivables.items.map((item) => <Link key={item.id} href={`/app/balances?focus=${item.id}`} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 hover:bg-surface-2"><span><span className="font-medium">{item.customerName}</span><span className="ms-2 text-xs text-text-3">{item.referenceNo} · {item.relatedOpenWorkCount} {copy.relatedWork}</span></span><span className={`text-sm tnum ${item.overdue ? 'text-tone-critical-fg' : ''}`}>{item.openAmount} {item.currencyCode} · {item.dueDate}</span></Link>)}</div>}
          </Section>
          <Section title={copy.liquidity} lineage={picture.liquidity.lineage} copy={copy} locale={locale}>
            <div className="border-b border-border-1 p-5"><p className="text-xs text-text-3">{copy.baseView}</p>{(() => { const total = availableTotal(picture.liquidity.state, picture.liquidity.totalBaseAmount); return <p className="mt-1 flex flex-wrap items-center gap-2 text-xl font-semibold tnum"><StateChip state={picture.liquidity.state} copy={copy} />{total ? `${total} ${picture.liquidity.baseCurrencyCode}` : copy.unavailable}</p>; })()}</div>
            {picture.liquidity.accounts.length === 0 ? <p className="p-5 text-sm text-text-3">{copy.noAccounts}</p> : <div className="divide-y divide-border-1">{picture.liquidity.accounts.map((account) => <div key={account.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"><span><span className="font-medium">{account.accountName}</span><span className="ms-2 text-xs text-text-3">{account.source} · {account.stale ? copy.stale : copy.fresh}</span></span><span className="flex items-center gap-2 text-sm tnum"><StateChip state={account.status === 'available' ? 'available' : 'unavailable'} copy={copy} />{account.status === 'available' && account.balanceAmount ? `${account.balanceAmount} ${account.currencyCode}` : copy.unavailable}</span></div>)}</div>}
          </Section>
          <Section title={copy.vat} lineage={picture.vatRecovery.lineage} copy={copy} locale={locale}>
            {!picture.vatRecovery.enabled ? <p className="p-5 text-sm text-text-3">{copy.hidden}</p> : <div className="divide-y divide-border-1">{picture.vatRecovery.stages.map((stage) => <div key={stage.status} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-5 py-3 text-sm"><span className="font-medium">{stage.status}</span><span className="text-text-3">{stage.itemCount} {copy.items}</span><span className="tnum">{totals(stage.nativeTotals)}</span></div>)}</div>}
          </Section>
          <Section title={copy.margin} lineage={picture.margin.lineage} copy={copy} locale={locale} action={<Link href="/app/reports/margin" className="text-sm text-accent hover:underline">{copy.marginReport}</Link>}>
            <div className="grid grid-cols-2 gap-4 p-5 sm:grid-cols-4"><div><p className="text-xs text-text-3">{copy.total}</p><p className="mt-1 text-xl font-semibold tnum">{picture.margin.ordersCount}</p></div><div><p className="text-xs text-text-3">{copy.planned}</p><p className="mt-1 text-xl font-semibold tnum">{pct(picture.margin.avgPlannedMarginPct)}</p></div><div><p className="text-xs text-text-3">{copy.expected}</p><p className="mt-1 text-xl font-semibold tnum">{pct(picture.margin.avgExpectedMarginPct)}</p></div><div><p className="text-xs text-text-3">{copy.actual}</p><p className="mt-1 text-xl font-semibold tnum">{pct(picture.margin.avgActualMarginPct)}</p></div></div>
          </Section>
        </div>

        <div className="grid gap-5 xl:grid-cols-2">
          <Section title={copy.interventions} lineage={picture.interventions.lineage} copy={copy} locale={locale}>
            <div className="divide-y divide-border-1">{picture.interventions.byCause.map((item) => <div key={item.cause} className="flex items-center justify-between px-5 py-3 text-sm"><span>{copy.causes[item.cause as keyof typeof copy.causes] ?? item.cause}</span><span className="font-semibold tnum">{item.count}</span></div>)}</div>
          </Section>
          <Section title={copy.measurement} lineage={picture.measurement.lineage} copy={copy} locale={locale}>
            <div className="divide-y divide-border-1">{picture.measurement.metrics.map((metric) => <div key={metric.code} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 px-5 py-3 text-sm"><span>{metricCodeLabel(metric.code, locale)}</span><StateChip state={metric.state} copy={copy} /><span className="font-medium tnum">{metric.value == null ? '—' : metric.unit === 'ratio' ? `${Math.round(metric.value * 100)}%` : metric.value.toLocaleString()}</span></div>)}</div>
          </Section>
        </div>
      </div>
    </main>
  );
}
