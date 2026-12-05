'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { MOVEMENT_TYPE_LABEL } from '@/lib/labels';
import type { Locale } from '@/lib/i18n';
import { warehouseReturnCopy } from '@/lib/warehouse-return-copy';
import type { InventoryMovementListItem } from '@/lib/domain';

interface Labels {
  totalLabel: string;
  qty: string;
  flow: string;
  at: string;
  serialNumber: string;
  batchNumber: string;
  searchPlaceholder: string;
  ledgerMovements: string;
}

interface Props {
  locale: Locale;
  rows: InventoryMovementListItem[];
  searchValue?: string;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function InventoryMovementsTable({
  rows,
  searchValue,
  empty,
  emptyFiltered,
  labels,
  locale,
}: Props) {
  const copy = warehouseReturnCopy[locale];
  const movementLabels = useMemo(() => ({
    ...MOVEMENT_TYPE_LABEL,
    quarantine_release: copy.release,
    quarantine_write_off: copy.write_off,
    quarantine_return_to_supplier: copy.return_to_supplier,
  }), [copy]);
  const columns: DataTableColumn<InventoryMovementListItem>[] = useMemo(
    () => [
      {
        id: 'movementNo',
        header: 'Movement',
        cell: (m) => <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{m.movementNo}</span>,
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'type',
        header: 'Type',
        cell: (m) => <StatusBadge value={m.movementType} labelMap={movementLabels} />,
        sortable: true,
        width: '180px',
      },
      {
        // Hidden until asked for, as the request itself put it: most movements
        // carry no identity at all, and an always-empty column is noise. The
        // search box finds a serial whether or not the column is shown.
        id: 'serialNumber',
        header: labels.serialNumber,
        cell: (m) => (
          <span style={{ color: m.serialNumber ? 'var(--text-1)' : 'var(--text-3)' }}>
            {m.serialNumber ?? '—'}
          </span>
        ),
        mono: true,
        hiddenByDefault: true,
        width: '160px',
      },
      {
        id: 'batchNumber',
        header: labels.batchNumber,
        cell: (m) => (
          <span style={{ color: m.batchNumber ? 'var(--text-1)' : 'var(--text-3)' }}>
            {m.batchNumber ?? '—'}
          </span>
        ),
        mono: true,
        hiddenByDefault: true,
        width: '160px',
      },
      {
        id: 'product',
        header: 'Product',
        cell: (m) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{m.productName}</span>
            {m.referenceLabel && (
              <span style={{ color: 'var(--text-3)' }}> · {m.referenceLabel}</span>
            )}
          </div>
        ),
        sortable: true,
        minWidth: '240px',
      },
      {
        id: 'qty',
        header: labels.qty,
        cell: (m) => (
          <span className="tabular-nums font-medium" style={{ color: 'var(--text-1)' }}>
            {m.quantity} <span style={{ color: 'var(--text-3)' }}>{m.uom}</span>
          </span>
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '120px',
      },
      {
        id: 'flow',
        header: labels.flow,
        cell: (m) => (
          <span className="truncate" style={{ color: 'var(--text-3)' }}>
            {(m.fromBucket ?? '—')} → {(m.toBucket ?? '—')}
          </span>
        ),
        width: '180px',
      },
      {
        id: 'at',
        header: labels.at,
        cell: (m) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {new Date(m.effectiveAt).toLocaleString('en-GB')}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '160px',
      },
    ],
    [labels.qty, labels.flow, labels.at, labels.serialNumber, labels.batchNumber, movementLabels],
  );

  return (
    <DataTable<InventoryMovementListItem>
      id="inventory-movements"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(m) => m.id}
      rowHref={(m) => `/app/inventory-movements/${m.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
