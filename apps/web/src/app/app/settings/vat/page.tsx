import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { VatRulesWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { VatManager } from './vat-manager';

export const metadata = { title: 'VAT Configuration | Toplegen' };

export default async function VatSettingsPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  const { t } = await getServerLocale();
  const v = t.settings.vat;

  let workspace: VatRulesWorkspace | null = null;
  let fetchError = false;

  try {
    workspace = await apiFetch<VatRulesWorkspace>('/vat-rules', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    fetchError = true;
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{v.eyebrow}</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">{v.heading}</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-text-2">{v.description}</p>
          </div>
        </header>

        {fetchError || !workspace ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-8 text-center dark:border-amber-800 dark:bg-amber-950/30">
            <p className="text-sm font-medium text-amber-800 dark:text-amber-300">{v.loadError}</p>
            <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{v.loadErrorHint}</p>
          </div>
        ) : (
          <VatManager workspace={workspace} labels={v} />
        )}
      </section>
    </main>
  );
}
