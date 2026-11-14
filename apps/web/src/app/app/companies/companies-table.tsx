'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { COMPANY_ROLE_LABEL } from '@/lib/labels';
import type { CompanyListItem } from '@/lib/domain';

interface Labels {
  statusHeader: string;
  totalLabel: string;
  manager: string;
  searchPlaceholder: string;
}

interface Props {
  rows: CompanyListItem[];
  total: number;
  limit: number;
  offset: number;
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function CompaniesTable({
  rows,
  total,
  limit,
  offset,
  searchValue,
  primaryAction,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  const columns: DataTableColumn<CompanyListItem>[] = useMemo(
    () => [
      {
        id: 'displayName',
        header: 'Company',
        cell: (c) => (
          <div className="flex items-center gap-2 min-w-0">
            {/* BUG-196: truncated with no way to read the rest, so similarly
                named counterparties were indistinguishable in the list. */}
            <span className="font-semibold truncate" title={c.displayName} style={{ color: 'var(--text-1)' }}>{c.displayName}</span>
            {c.roles.map((role) => (
              <span
                key={role}
                className="font-mono text-[10px] uppercase tracking-wide rounded px-1.5 py-0.5"
                style={{ background: 'var(--bg-active)', color: 'var(--text-2)' }}
              >
                {COMPANY_ROLE_LABEL[role] ?? role}
              </span>
            ))}
          </div>
        ),
        sortable: true,
        minWidth: '260px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (c) => <StatusBadge value={c.isActive ? 'active' : 'inactive'} />,
        sortable: true,
        width: '120px',
      },
      {
        id: 'location',
        header: 'Location',
        cell: (c) => (
          <span
            className="truncate"
            title={[c.city, c.countryCode].filter(Boolean).join(' · ') || undefined}
            style={{ color: 'var(--text-3)' }}
          >
            {[c.city, c.countryCode].filter(Boolean).join(' · ') || '—'}
          </span>
        ),
        sortable: true,
        minWidth: '180px',
      },
      {
        id: 'manager',
        header: labels.manager,
        cell: (c) => <span style={{ color: 'var(--text-2)' }}>{c.manager || '—'}</span>,
        sortable: true,
        width: '160px',
      },
      {
        id: 'taxId',
        header: 'Tax ID',
        cell: (c) => <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>{c.taxId || '—'}</span>,
        mono: true,
        sortable: true,
        width: '140px',
      },
    ],
    [labels.statusHeader, labels.manager],
  );

  return (
    <DataTable<CompanyListItem>
      id="companies"
      rows={rows}
      total={total}
      limit={limit}
      offset={offset}
      columns={columns}
      rowKey={(c) => c.id}
      rowHref={(c) => `/app/companies/${c.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
