import { redirect } from 'next/navigation';
import { Error403 } from '@/components/error-page';
import { apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { IntakeControlWorkspace } from './_components/intake-control-workspace';

export const metadata = { title: 'Intake control | Toplegen' };

export default async function IntakeControlPage({
  searchParams,
}: {
  searchParams: Promise<{ capture?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const me = await apiFetch<{ user: { permissions: string[] } }>('/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!me.user.permissions.includes('tasks.oversee')) {
    return <Error403 permission="tasks.oversee" />;
  }
  const { t } = await getServerLocale();
  const { capture } = await searchParams;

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
