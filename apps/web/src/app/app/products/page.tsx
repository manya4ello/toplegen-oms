import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { ProductListItem, ReferenceBootstrap } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { ProductUpsertForm } from './product-upsert-form';
import { StatusChips } from '@/components/status-chips';
import { SavedViews } from '@/components/saved-views';
import { getServerLocale } from '@/lib/server-locale';
import { RouteEmptyState } from '@/components/empty-state';
import { ProductsTable } from './products-table';
import {
  buildProductsListRequest,
  type ProductsListSearchParams,
} from './products-list-query';

export const metadata = { title: 'Products | Toplegen' };

interface ProductsResponse {
  items: ProductListItem[];
  total: number;
  limit: number;
  offset: number;
}

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<ProductsListSearchParams>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { t } = await getServerLocale();
  const p = t.pages.products;

  const STATUS_OPTIONS = [
    { value: 'active',   label: p.statusActive },
    { value: 'inactive', label: p.statusInactive },
  ];

  const { q, status, sort, page } = await searchParams;
  const { path } = buildProductsListRequest({ q, status, sort, page });

  let products: ProductsResponse;
  try {
    products = await apiFetch<ProductsResponse>(path, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const referenceData = await apiFetch<ReferenceBootstrap>('/reference-data/bootstrap', {
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => null);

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
            <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>{p.subtitle}</p>
          </div>
        </header>

        <SavedViews entityType="products" basePath="/app/products" />
        <StatusChips basePath="/app/products" q={q} current={status} options={STATUS_OPTIONS} />

        <div className="grid gap-5 lg:grid-cols-[1fr_300px]">
          <ProductsTable
            rows={products.items}
            total={products.total}
            limit={products.limit}
            offset={products.offset}
            searchValue={q}
            empty={<RouteEmptyState route="products" />}
            emptyFiltered={<span className="text-sm">{p.noProducts}</span>}
            labels={{
              statusHeader: t.common.status,
              totalLabel: t.common.total,
              searchPlaceholder: p.searchPlaceholder,
              table: p.table,
            }}
          />

          <aside>
            <ProductUpsertForm references={referenceData} labels={p.form} />
          </aside>
        </div>
      </section>
    </main>
  );
}
