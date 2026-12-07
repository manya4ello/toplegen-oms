import { redirect } from 'next/navigation';
import { Error403 } from '@/components/error-page';
import { apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { MatchPreview } from './_components/match-preview';
import { IntakeControlWorkspace } from './_components/intake-control-workspace';

export const metadata = { title: 'Intake control | Toplegen' };

export default async function IntakeControlPage({
  searchParams,
}: {
  searchParams: Promise<{ capture?: string; from?:string; to?:string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const me = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!me.user.permissions.includes('tasks.oversee')) {
    return <Error403 permission="tasks.oversee" />;
  }
  const { t, locale } = await getServerLocale();
  const { capture, from, to } = await searchParams;
  const labels = locale === 'ru'
    ? ['Сопоставление писем', 'С', 'По', 'Показать', 'Закрыто автоматически', 'Расхождения', 'Снято вручную', 'Сохранённые совпадения без закрытия', 'Данные недоступны', 'Даты включительно (UTC)']
    : locale === 'he'
      ? ['התאמת הודעות', 'מתאריך', 'עד', 'הצגה', 'נסגרו אוטומטית', 'פערים', 'בוטלו ידנית', 'התאמות שנשמרו ללא סגירה', 'אין נתונים זמינים', 'תאריכים כולל הקצוות (UTC)']
      : ['Email matching', 'From', 'To', 'Show', 'Auto-closed', 'Differences', 'Manually revoked', 'Stored matches without closure', 'Data unavailable', 'Inclusive dates (UTC)'];
  const parameters = new URLSearchParams();
  if (from) parameters.set('from', from);
  if (to) parameters.set('to', to);
  const canReadInbox = me.user.permissions.includes('inbox.read');
  const match = canReadInbox
    ? await apiFetch<{ handled: number; differences: number; revoked: number; preview: number; from: string; to: string }>(
        '/inbox/threads/work-match/summary?' + parameters,
        { headers: { Authorization: `Bearer ${token}` } },
      ).catch(() => null)
    : null;

  return (
    <main className="min-h-screen bg-canvas px-4 py-5 sm:px-6">
      <div className="mx-auto max-w-[1600px]">
        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-text-3">
          {t.nav.items.reports}
        </p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-text-1">
          {t.pages.inbox.captureControl}
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-text-2">
          {t.pages.inbox.baselineHelp}
        </p>
        {canReadInbox && (
          <section className="mt-5 rounded-input border border-border-1 bg-surface p-4">
            <h2 className="font-semibold">{labels[0]}</h2>
            <form className="my-2">
              <fieldset>
                <legend className="text-sm text-text-2">{labels[9]}</legend>
                <div className="flex flex-wrap items-end gap-3">
                  <label>{labels[1]} <input type="date" name="from" defaultValue={from ?? match?.from.slice(0, 10)} /></label>
                  <label>{labels[2]} <input type="date" name="to" defaultValue={to ?? match?.to.slice(0, 10)} /></label>
                  <button type="submit" className="underline">{labels[3]}</button>
                </div>
              </fieldset>
            </form>
            {match ? (
              <>
                <dl className="flex flex-wrap gap-4">
                  {[match.handled, match.differences, match.revoked, match.preview].map((count, index) => (
                    <div key={labels[4 + index]}><dt>{labels[4 + index]}</dt><dd>{count}</dd></div>
                  ))}
                </dl>
                <MatchPreview key={match.from + match.to} locale={locale} from={match.from.slice(0, 10)} to={match.to.slice(0, 10)} />
              </>
            ) : <p>{labels[8]}</p>}
          </section>
        )}
        <div className="mt-5">
          <IntakeControlWorkspace
            initialCaptureId={capture}
            canCleanup={me.user.permissions.includes('inbox.write')}
          />
        </div>
      </div>
    </main>
  );
}
