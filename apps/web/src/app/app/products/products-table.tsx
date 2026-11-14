'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { Pill, type Tone } from '@/components/pill';
import type { ProductListItem } from '@/lib/domain';

const LIFECYCLE_TONE: Record<ProductListItem['lifecycleStatus'], Tone> = {
  verified:     'success',
  active:       'info',
  candidate:    'attention',
  discontinued: 'neutral',
};

interface Labels {
  statusHeader: string;
  totalLabel: string;
  searchPlaceholder: string;
  table: {
    product: string;
    lifecycle: string;
    code: string;
    category: string;
    suppliers: string;
    verified: string;
    active: string;
    inactive: string;
    candidate: string;
    discontinued: string;
  };
}

interface Props {
  rows: ProductListItem[];
  total: number;
  limit: number;
  offset: number;
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function ProductsTable({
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
  const columns: DataTableColumn<ProductListItem>[] = useMemo(
    () => [
      {
        id: 'name',
        header: labels.table.product,
        cell: (pr) => (
          <div className="min-w-0 truncate">
            <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{pr.defaultName}</span>
            {pr.brand && <span style={{ color: 'var(--text-3)' }}> · {pr.brand}</span>}
          </div>
        ),
        sortable: true,
        minWidth: '260px',
      },
      {
        id: 'lifecycle',
        header: labels.table.lifecycle,
        cell: (pr) => (
          <Pill tone={LIFECYCLE_TONE[pr.lifecycleStatus]} size="sm">
            {labels.table[pr.lifecycleStatus]}
          </Pill>
        ),
        sortable: true,
        width: '130px',
      },
      {
        id: 'active',
        header: labels.statusHeader,
        cell: (pr) => (
          <StatusBadge
            value={pr.isActive ? 'active' : 'inactive'}
            labelMap={{ active: labels.table.active, inactive: labels.table.inactive }}
          />
        ),
        sortable: true,
        width: '120px',
      },
      {
        id: 'code',
        header: labels.table.code,
        cell: (pr) => (
          <span className="truncate" style={{ color: 'var(--text-3)' }}>
            {pr.internalCode}
            {pr.manufacturerPartNumber && <span> · {pr.manufacturerPartNumber}</span>}
          </span>
        ),
        mono: true,
        sortable: true,
        minWidth: '200px',
      },
      {
        id: 'category',
        header: labels.table.category,
        cell: (pr) => <span style={{ color: 'var(--text-2)' }}>{pr.category || '—'}</span>,
        sortable: true,
        width: '160px',
      },
      {
        id: 'suppliers',
        header: labels.table.suppliers,
        cell: (pr) => (
          <span className="tabular-nums" style={{ color: 'var(--text-2)' }}>
            {pr.supplierLinksCount}
          </span>
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '100px',
      },
    ],
    [labels],
  );

  return (
    <DataTable<ProductListItem>
      id="products"
      rows={rows}
      total={total}
      limit={limit}
      offset={offset}
      columns={columns}
      rowKey={(pr) => pr.id}
      rowHref={(pr) => `/app/products/${pr.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
