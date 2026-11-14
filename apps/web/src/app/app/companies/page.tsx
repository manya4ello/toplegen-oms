import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { CompanyListItem } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { SavedViews } from '@/components/saved-views';
import { getServerLocale } from '@/lib/server-locale';
import { RouteEmptyState } from '@/components/empty-state';
import { CompaniesTable } from './companies-table';
import {
  buildCompaniesListRequest,
  normalizeCompaniesListSearch,
  type CompaniesListRawSearchParams,
} from './companies-list-query';

export const metadata = { title: 'Companies | Toplegen' };

interface CompaniesResponse {
  items: CompanyListItem[];
  total: number;
  limit: number;
  offset: number;
}

export default async function CompaniesPage({
  searchParams,
}: {
  searchParams: Promise<CompaniesListRawSearchParams>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const normalizedSearch = normalizeCompaniesListSearch(await searchParams);
  if (normalizedSearch.canonicalHref) {
    redirect(normalizedSearch.canonicalHref);
  }

  const { t } = await getServerLocale();
  const p = t.pages.companies;

  const { q, role, sort, page } = normalizedSearch.params;
  const activeRole = role === 'customer' || role === 'supplier' ? role : undefined;
  const { path } = buildCompaniesListRequest({ q, role: activeRole, sort, page });

  const roleHref = (nextRole?: 'customer' | 'supplier') => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (nextRole) params.set('role', nextRole);
    if (sort) params.set('sort', sort);
    const query = params.toString();
    return query ? `/app/companies?${query}` : '/app/companies';
  };

  let companies: CompaniesResponse;
  try {
    companies = await apiFetch<CompaniesResponse>(path, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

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

        <SavedViews entityType="companies" basePath="/app/companies" />

        <nav className="flex flex-wrap gap-2" aria-label={p.roleFilter}>
          {([
            [undefined, p.allRoles],
            ['customer', p.customers],
            ['supplier', p.suppliers],
          ] as const).map(([value, label]) => {
            const selected = activeRole === value;
            return (
              <Link
                key={value ?? 'all'}
                href={roleHref(value)}
                aria-current={selected ? 'page' : undefined}
                className="inline-flex h-9 items-center rounded-input border px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                style={{
                  borderColor: selected ? 'var(--accent-border)' : 'var(--border-1)',
                  background: selected ? 'var(--accent-tint)' : 'var(--bg-surface)',
                  color: selected ? 'var(--accent)' : 'var(--text-2)',
                }}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        {/* BUG-196: the permanently mounted create panel duplicated the wizard
            and was clipped off the right edge, so creating a company from the
            browse page was unreliable. The wizard is the single create path;
            the form component still backs editing on the company detail page. */}
        <div className="grid gap-5">
          <CompaniesTable
            rows={companies.items}
            total={companies.total}
            limit={companies.limit}
            offset={companies.offset}
            searchValue={q}
            primaryAction={
              <Link
                href="/app/companies/new"
                className="inline-flex h-8 items-center rounded-md px-3 text-[12.5px] font-medium text-white"
                style={{ background: 'var(--accent)' }}
              >
                + New client wizard
              </Link>
            }
            empty={<RouteEmptyState route="companies" />}
            emptyFiltered={<span className="text-sm">{p.noCompanies}</span>}
            labels={{
              statusHeader: t.common.status,
              totalLabel: t.common.total,
              manager: p.manager,
              searchPlaceholder: p.searchPlaceholder,
            }}
          />

        </div>
      </section>
    </main>
  );
}
