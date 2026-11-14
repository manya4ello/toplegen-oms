'use client';

// BUG-106 — see quotations-table.tsx for the pattern.
// Price list import history. Actions column hosts client components
// (ArchiveButton, Link to unmatched review).

import { useMemo, type ReactNode } from 'react';
import Link from 'next/link';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { PRICE_LIST_IMPORT_STATUS_LABEL } from '@/lib/labels';
import type { PriceListImportRecord } from '@/lib/domain';
import { ArchiveButton } from './ArchiveButton';
import { canArchivePriceListImport } from './upload/price-list-import-progress';

interface Labels {
  totalLabel: string;
  colDate: string;
  colFile: string;
  colSupplier: string;
  colTotal: string;
  colMatched: string;
  colUnmatched: string;
  colErrors: string;
  colStatus: string;
  reviewUnmatched: string;
}

interface Props {
  rows: PriceListImportRecord[];
  searchValue?: string;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function PriceListsTable({
  rows,
  searchValue,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  const columns: DataTableColumn<PriceListImportRecord>[] = useMemo(
    () => [
      {
        id: 'date',
        header: labels.colDate,
        cell: (i) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {new Date(i.importedAt).toLocaleDateString('en-GB')}
          </span>
        ),
        width: '110px',
      },
      {
        id: 'file',
        header: labels.colFile,
        cell: (i) => (
          <span className="truncate font-medium" style={{ color: 'var(--text-1)' }} title={i.fileName}>
            {i.fileName}
          </span>
        ),
        minWidth: '220px',
      },
      {
        id: 'supplier',
        header: labels.colSupplier,
        cell: (i) => <span style={{ color: 'var(--text-2)' }}>{i.supplierName}</span>,
        minWidth: '160px',
      },
      {
        id: 'total',
        header: labels.colTotal,
        cell: (i) => <span className="tabular-nums" style={{ color: 'var(--text-1)' }}>{i.totalRows}</span>,
        align: 'end',
        mono: true,
        width: '90px',
      },
      {
        id: 'matched',
        header: labels.colMatched,
        cell: (i) => <span className="tabular-nums" style={{ color: 'var(--tone-success-fg)' }}>{i.matchedRows}</span>,
        align: 'end',
        mono: true,
        width: '110px',
      },
      {
        id: 'unmatched',
        header: labels.colUnmatched,
        cell: (i) => <span className="tabular-nums" style={{ color: 'var(--tone-attention-fg)' }}>{i.unmatchedRows}</span>,
        align: 'end',
        mono: true,
        width: '120px',
      },
      {
        id: 'errors',
        header: labels.colErrors,
        cell: (i) => <span className="tabular-nums" style={{ color: 'var(--tone-critical-fg)' }}>{i.errorRows}</span>,
        align: 'end',
        mono: true,
        width: '90px',
      },
      {
        id: 'status',
        header: labels.colStatus,
        cell: (i) => <StatusBadge value={i.status} labelMap={PRICE_LIST_IMPORT_STATUS_LABEL} />,
        width: '140px',
      },
      {
        id: 'actions',
        header: '',
        cell: (i) => (
          <div className="flex items-center gap-2">
            {i.unmatchedRows > 0 && (
              <Link
                href={`/app/price-lists/unmatched/${i.id}`}
                className="text-[11.5px] font-medium hover:underline whitespace-nowrap"
                style={{ color: 'var(--accent)' }}
              >
                {labels.reviewUnmatched}
              </Link>
            )}
            {canArchivePriceListImport(i) && (
              <ArchiveButton importId={i.id} />
            )}
          </div>
        ),
        width: '200px',
      },
    ],
    [
      labels.colDate,
      labels.colFile,
      labels.colSupplier,
      labels.colTotal,
      labels.colMatched,
      labels.colUnmatched,
      labels.colErrors,
      labels.colStatus,
      labels.reviewUnmatched,
    ],
  );

  return (
    <DataTable<PriceListImportRecord>
      id="price-lists"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(i) => i.id}
      searchPlaceholder="Search…"
      searchValue={searchValue}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
