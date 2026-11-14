'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { useLocale } from '@/components/providers';
import { intakeCopy } from '@/lib/external-intake-copy';
import { StatusBadge } from '@/components/status-badge';
import { PURCHASE_ORDER_STATUS_LABEL } from '@/lib/labels';
import type { PurchaseOrderListItem } from '@/lib/domain';

interface Labels {
  statusHeader: string;
  totalLabel: string;
  totalHeader: string;
  eta: string;
  owner: string;
  orderPrefix: string;
  searchPlaceholder: string;
}

interface Props {
  rows: PurchaseOrderListItem[];
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function PurchaseOrdersTable({
  rows,
  searchValue,
  primaryAction,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  const { locale } = useLocale();
  const columns: DataTableColumn<PurchaseOrderListItem>[] = useMemo(
    () => [
      {
        id: 'poNo',
        header: 'PO',
        cell: (po) => <span className="block min-w-0" style={{ color: 'var(--text-1)' }}><span className="block break-all font-semibold">{po.externalSource?.reference || po.poNo}</span>{po.externalSource?.reference && <span className="block text-xs" style={{ color: 'var(--text-2)' }}>{po.poNo}</span>}</span>,
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (po) => <StatusBadge value={po.status} labelMap={{ ...PURCHASE_ORDER_STATUS_LABEL, historical_executed: intakeCopy(locale)('archive') }} />,
        sortable: true,
        width: '160px',
      },
      {
        id: 'supplier',
        header: 'Supplier',
        cell: (po) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{po.supplierCompanyName}</span>
            {po.linkedOrderNo && (
              <span style={{ color: 'var(--text-3)' }}> · {labels.orderPrefix} {po.linkedOrderNo}</span>
            )}
          </div>
        ),
        sortable: true,
        minWidth: '240px',
      },
      {
        id: 'amount',
        header: labels.totalHeader,
        cell: (po) => (
          <span className="tabular-nums font-medium" style={{ color: 'var(--text-1)' }}>
            {po.totalAmount}
          </span>
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'eta',
        header: labels.eta,
        cell: (po) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {po.etaDate ? new Date(po.etaDate).toLocaleDateString('en-GB') : '—'}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '120px',
      },
      {
        id: 'owner',
        header: labels.owner,
        cell: (po) => <span style={{ color: 'var(--text-2)' }}>{po.responsibleUser}</span>,
        sortable: true,
        width: '160px',
      },
    ],
    [
      locale,
      labels.statusHeader,
      labels.totalHeader,
      labels.eta,
      labels.owner,
      labels.orderPrefix,
    ],
  );

  return (
    <DataTable<PurchaseOrderListItem>
      id="purchase-orders"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(po) => po.id}
      rowHref={(po) => `/app/purchase-orders/${po.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
