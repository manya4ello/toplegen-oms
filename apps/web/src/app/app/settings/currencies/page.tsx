import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { CurrencyRatesWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { CurrencyRatesEditor } from './currency-rates-editor';

export default async function CurrencyRatesPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  let workspace: CurrencyRatesWorkspace;

  try {
    workspace = await apiFetch<CurrencyRatesWorkspace>('/currencies/rates', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/app');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 dark:border-white/10 dark:bg-slate-900/80 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Currency rates</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">Exchange rates</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-text-2">
              Base currency: <strong>{workspace.baseCurrency}</strong>. Historical rates are preserved for correct repricing of past transactions.
            </p>
          </div>
        </header>

        <CurrencyRatesEditor workspace={workspace} />
      </section>
    </main>
  );
}
