import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { ReferenceWorkspace } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { ReferenceEditor } from './reference-editor';

export default async function ReferenceDataPage() {
  const token = await getSessionToken();

  if (!token) {
    redirect('/login');
  }

  let workspace: ReferenceWorkspace;

  try {
    workspace = await apiFetch<ReferenceWorkspace>('/reference-data/workspace', {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    redirect('/app');
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-6xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Reference administration</p>
            <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">Settings and dictionaries</h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">Bounded CRUD for operational dictionaries that already drive product and company workspaces.</p>
          </div>
        </header>

        <section className="grid gap-6 md:grid-cols-5">
          <article className="rounded-lg border border-cyan-200 bg-cyan-50 p-6"><p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900">Currencies</p><p className="mt-3 text-3xl font-semibold text-cyan-950">{workspace.summary.currencies}</p></article>
          <article className="rounded-lg border border-emerald-200 bg-emerald-50 p-6"><p className="font-mono text-xs uppercase tracking-[0.22em] text-emerald-900">Units</p><p className="mt-3 text-3xl font-semibold text-emerald-950">{workspace.summary.unitsOfMeasure}</p></article>
          <article className="rounded-lg border border-amber-200 bg-amber-50 p-6"><p className="font-mono text-xs uppercase tracking-[0.22em] text-amber-900">Brands</p><p className="mt-3 text-3xl font-semibold text-amber-950">{workspace.summary.brands}</p></article>
          <article className="rounded-lg border border-border-1 bg-surface p-5"><p className="font-mono text-xs uppercase tracking-[0.16em] text-text-3">Manufacturers</p><p className="mt-2 text-2xl font-semibold text-text-1">{workspace.summary.manufacturers}</p></article>
          <article className="rounded-lg border border-rose-200 bg-rose-50 p-6"><p className="font-mono text-xs uppercase tracking-[0.22em] text-rose-900">Categories</p><p className="mt-3 text-3xl font-semibold text-rose-950">{workspace.summary.categories}</p></article>
        </section>

        <ReferenceEditor workspace={workspace} />

        <section className="grid gap-6 xl:grid-cols-2">
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Current values</p>
            <div className="mt-4 grid gap-3 text-sm text-slate-700">
              <p>Currencies: {workspace.bootstrap.currencies.map((item) => `${item.code} (${item.symbol})`).join(', ')}</p>
              <p>Units: {workspace.bootstrap.unitsOfMeasure.join(', ')}</p>
              <p>Brands: {workspace.bootstrap.brands.join(', ')}</p>
              <p>Manufacturers: {workspace.bootstrap.manufacturers.join(', ')}</p>
            </div>
          </article>
          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Category tree</p>
            <div className="mt-4 grid gap-3 text-sm text-slate-700">
              {workspace.bootstrap.categories.map((item) => <div key={item.id} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3"><p className="font-medium text-slate-950">{item.name}</p><p>{item.code}</p><p>Parent: {workspace.bootstrap.categories.find((candidate) => candidate.id === item.parentId)?.name ?? 'root'}</p></div>)}
            </div>
          </article>
        </section>
      </section>
    </main>
  );
}
