import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { ManualCaptureWorkspace } from './_components/manual-capture-workspace';

export const metadata = { title: 'Add request manually | Toplegen' };

export default async function ManualCapturePage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { t } = await getServerLocale();

  return (
    <main className="min-h-screen bg-canvas px-4 py-5 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Link href="/app/inbox" className="text-xs font-medium text-accent hover:underline">
          ← {t.pages.inbox.heading}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-text-1">
          {t.pages.inbox.manualCapture}
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-text-2">
          {t.pages.inbox.manualCaptureHelp}
        </p>
        <div className="mt-5">
          <ManualCaptureWorkspace />
        </div>
      </div>
    </main>
  );
}
