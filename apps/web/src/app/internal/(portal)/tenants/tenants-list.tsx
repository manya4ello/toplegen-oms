'use client';

// FEAT-092 — DataTable wrapper for the internal Tenants list. Renders
// preset-view tabs, filter chips, and the table. Search is URL-driven.

import { useState } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { TenantStatusPill, TenantPlanPill, TrialAging } from './tenant-pills';
import { TenantPresetViews, TenantFilterChips } from './tenant-filter-chips';

interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  plan: string;
  status: string;
  onboardingCompleted: boolean;
  isTestTenant: boolean;
  frozenAt: string | null;
  trialEndsAt: string | null;
  createdAt: string;
}

interface Props {
  tenants: TenantRecord[];
  totalCount: number;
  filteredCount: number;
  searchValue?: string;
  hasError: boolean;
}

export function TenantsList({ tenants, totalCount, filteredCount, searchValue, hasError }: Props) {
  // Stable timestamp for trial-aging calculations across re-renders.
  const [now] = useState(() => Date.now());

  const columns: DataTableColumn<TenantRecord>[] = [
    {
      id: 'tenant',
      header: 'Tenant',
      cell: (t) => (
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[11px] font-bold"
            style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
            aria-hidden
          >
            {initials(t.name)}
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
              {t.name}
            </div>
            <div className="font-mono text-[11px]" style={{ color: 'var(--text-3)' }}>
              {t.slug || t.id.slice(0, 8)}
            </div>
          </div>
        </div>
      ),
      minWidth: '220px',
    },
    {
      id: 'country',
      header: 'Country',
      cell: (t) => (
        <span className="text-xs" style={{ color: 'var(--text-2)' }}>
          {t.country}
          <span className="ms-1 font-mono" style={{ color: 'var(--text-4)' }}>
            {t.defaultLocale.toUpperCase()} · {t.defaultCurrency}
          </span>
        </span>
      ),
      width: '160px',
    },
    {
      id: 'status',
      header: 'Status',
      cell: (t) => <TenantStatusPill status={t.status} frozen={!!t.frozenAt} />,
      width: '120px',
    },
    {
      id: 'plan',
      header: 'Plan',
      cell: (t) => <TenantPlanPill plan={t.plan} />,
      width: '100px',
    },
    {
      id: 'onboarding',
      header: 'Onboarding',
      cell: (t) => (
        <span
          className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
          style={
            t.onboardingCompleted
              ? { background: 'var(--tone-success-bg)', color: 'var(--tone-success-fg)' }
              : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }
          }
        >
          {t.onboardingCompleted ? 'Done' : 'Pending'}
        </span>
      ),
      width: '110px',
    },
    {
      id: 'trial',
      header: 'Trial ends',
      cell: (t) => <TrialAging trialEndsAt={t.trialEndsAt} now={now} />,
      width: '120px',
      hiddenByDefault: false,
    },
    {
      id: 'created',
      header: 'Created',
      cell: (t) => (
        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
          {new Date(t.createdAt).toLocaleDateString('en-GB')}
        </span>
      ),
      align: 'end',
      width: '110px',
    },
  ];

  return (
    <main
      className="min-h-full px-7 py-6"
      style={{ background: 'var(--bg-canvas)' }}
    >
      <header className="mb-5 flex items-end justify-between gap-4">
        <div>
          <p
            className="mb-1 font-mono text-[10px] uppercase"
            style={{ color: 'var(--text-3)', letterSpacing: '0.22em' }}
          >
            Toplegen HQ · Customers
          </p>
          <h1 className="text-[22px] font-semibold" style={{ letterSpacing: '-0.02em' }}>
            Tenants
          </h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
            {totalCount} tenant{totalCount === 1 ? '' : 's'} registered on the platform.
          </p>
        </div>
      </header>

      <div className="mb-3">
        <TenantPresetViews />
      </div>

      <div className="mb-4">
        <TenantFilterChips totalCount={filteredCount} />
      </div>

      {hasError ? (
        <div
          className="rounded-lg p-5 text-sm"
          style={{
            background: 'var(--tone-critical-bg)',
            border: '1px solid var(--tone-critical-bd)',
            color: 'var(--tone-critical-fg)',
          }}
        >
          Could not load tenants. Check API connectivity.
        </div>
      ) : (
        <DataTable<TenantRecord>
          id="internal-tenants"
          rows={tenants}
          total={tenants.length}
          limit={tenants.length || 1}
          offset={0}
          columns={columns}
          rowKey={(t) => t.id}
          rowHref={(t) => `/internal/tenants/${t.id}`}
          searchPlaceholder="Search by name, slug, country…"
          searchValue={searchValue}
          empty={<span className="text-sm">No tenants on the platform yet.</span>}
          emptyFiltered={<span className="text-sm">No tenants match the current filters.</span>}
        />
      )}
    </main>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}
