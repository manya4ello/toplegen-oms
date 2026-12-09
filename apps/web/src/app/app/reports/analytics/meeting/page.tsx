import { redirect } from 'next/navigation';
import { Button } from '@/components/button';
import { ApiError, apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { meetingCopy } from './meeting-copy';
import {
  drillParams, meetingDisplays, meetingFilters, meetingPageSize, meetingPath, meetingPeriods, reportParams,
  type Drilldown, type MeetingReport, type MeetingRows,
} from './meeting-model';
import { MeetingReportView, SourceRows } from './meeting-view';

export const metadata = { title: 'Meeting report | Toplegen' };

const endpoint = '/reports/meeting';
const control = 'min-h-9 rounded-input border border-border-2 bg-surface px-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const link = 'text-accent underline underline-offset-2 focus-visible:outline focus-visible:outline-2';

export default async function MeetingPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const [{ locale }, search] = await Promise.all([getServerLocale(), searchParams]);
  const copy = meetingCopy[locale];
  const filters = meetingFilters(search);
  const query = reportParams(filters);
  const read = <T,>(path: string, params: URLSearchParams) => apiFetch<T>(`${endpoint}${path}?${params}`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });

  let report: MeetingReport | null = null;
  let rows: MeetingRows | null = null;
  let error = filters.invalidDate ? copy.invalid : '';
  let denied = false;
  if (!filters.invalidDate) {
    try {
      report = await read<MeetingReport>('', query);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) redirect('/login');
      denied = cause instanceof ApiError && cause.status === 403;
      error = denied ? copy.denied : copy.failure;
    }
  }

  const effective = report ? reportParams(report) : query;
  if (report && filters.drilldown) {
    const params = drillParams(effective, filters.drilldown);
    params.set('limit', String(meetingPageSize));
    try {
      rows = await read<MeetingRows>('/rows', params);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) redirect('/login');
    }
  }
  const screenQuery = new URLSearchParams(effective);
  if (filters.display !== 'both') screenQuery.set('currency', filters.display);
  const context = {
    copy,
    locale,
    display: filters.display,
    drillHref: (drill: Drilldown) => `${meetingPath}?${drillParams(screenQuery, drill)}#meeting-source-rows`,
  };

  return (
    <main lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'} className="mx-auto max-w-7xl space-y-6 p-4 text-text-1 sm:p-6">
      <header className="space-y-2">
        <a className={`text-sm ${link}`} href="/app/reports">{copy.analytics}</a>
        <h1 className="text-2xl font-semibold">{copy.title}</h1>
      </header>
      {!denied && <form action={meetingPath} className="flex flex-wrap items-end gap-x-4 gap-y-3 border-y border-border-1 py-3">
        <label className="grid gap-1 text-sm">
          {copy.period}
          <select name="period" defaultValue={filters.period} className={control}>
            {meetingPeriods.map(period => <option key={period} value={period}>{copy.periods[period]}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          {copy.anchor}
          <input type="date" name="anchor" defaultValue={report?.anchor ?? filters.anchor} className={control} />
        </label>
        <label className="grid gap-1 text-sm">
          {copy.currency}
          <select name="currency" defaultValue={filters.display} className={control}>
            {meetingDisplays.map(display => <option key={display} value={display}>{copy.displays[display]}</option>)}
          </select>
        </label>
        <label className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" name="includeUat" value="true" defaultChecked={filters.includeUat} /> {copy.uat}
        </label>
        <div className="flex min-h-9 flex-wrap items-center gap-4">
          <Button type="submit" variant="primary-contrast">{copy.show}</Button>
          {report && <a className={`text-sm ${link}`} href={`/api/proxy/reports/meeting/excel?${effective}`}>{copy.excel}</a>}
        </div>
      </form>}
      {error && <div role="alert" className="space-y-3 rounded-input border border-border-2 p-3">
        <p>{error}</p>
        {!denied && !filters.invalidDate && <a className={link} href={`${meetingPath}?${screenQuery}`}>{copy.retry}</a>}
      </div>}
      {report && <MeetingReportView data={report} context={context} />}
      {report && filters.drilldown && <SourceRows data={rows} drill={filters.drilldown} context={context} />}
    </main>
  );
}
