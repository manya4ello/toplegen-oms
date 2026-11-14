import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { PriceListImportRecord } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { SupplierFilter } from './SupplierFilter';
import { PriceListsTable } from './price-lists-table';

export const metadata = { title: 'Price Lists | Toplegen' };

export default async function PriceListsPage({
  searchParams,
}: {
  searchParams: Promise<{ supplier?: string; q?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t } = await getServerLocale();
  const p = t.pages.priceLists;

  const { supplier, q } = await searchParams;
  let imports: PriceListImportRecord[] = [];

  if (supplier) {
    try {
      imports = await apiFetch<PriceListImportRecord[]>(
        `/price-lists/history/${encodeURIComponent(supplier)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch {
      imports = [];
    }
  }

  const needle = q?.trim().toLowerCase();
  if (needle) {
    imports = imports.filter(
      (i) =>
        i.fileName.toLowerCase().includes(needle) ||
        (i.supplierName?.toLowerCase().includes(needle) ?? false),
    );
  }

  const emptyText = supplier ? p.noImportsForSupplier : p.enterSupplierId;

  return (
    <main className="min-h-screen px-6 py-6" style={{ background: 'var(--bg-canvas)', color: 'var(--text-1)' }}>
      <section className="mx-auto flex max-w-[1400px] flex-col gap-5">
        <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em]" style={{ color: 'var(--text-3)' }}>
              {p.eyebrow}
            </p>
            <h1 className="mt-1 text-3xl font-semibold tracking-tight" style={{ color: 'var(--text-1)' }}>
              {p.heading}
            </h1>
            <p className="mt-1 max-w-2xl text-sm" style={{ color: 'var(--text-3)' }}>{p.subtitle}</p>
          </div>
          <Link
            href="/app/price-lists/upload"
            className="inline-flex h-8 items-center rounded-md px-3 text-[12.5px] font-medium text-white"
            style={{ background: 'var(--accent)' }}
          >
            {p.uploadButton}
          </Link>
        </header>

        <section
          className="rounded-lg p-5"
          style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
        >
          <SupplierFilter currentSupplierId={supplier} currentQuery={q} />
        </section>

        <PriceListsTable
          rows={imports}
          searchValue={q}
          empty={<span className="text-sm">{emptyText}</span>}
          emptyFiltered={<span className="text-sm">{emptyText}</span>}
          labels={{
            totalLabel: t.common.total,
            colDate: p.colDate,
            colFile: p.colFile,
            colSupplier: p.colSupplier,
            colTotal: p.colTotal,
            colMatched: p.colMatched,
            colUnmatched: p.colUnmatched,
            colErrors: p.colErrors,
            colStatus: p.colStatus,
            reviewUnmatched: p.reviewUnmatched,
          }}
        />
      </section>
    </main>
  );
}
