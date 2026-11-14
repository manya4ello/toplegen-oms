'use client';

import { useState } from 'react';
import {
  LineItemEditor,
  TotalsWaterfall,
  type LineItemColumn,
  type LineItemRow,
} from '@/components/line-item-editor';
import type { SalesOrderLine } from '@/lib/domain';

/**
 * Read-only LineItemEditor proof-of-concept for Sales Order lines (FEAT-080).
 *
 * Same approach as the Quotation grid — read-only Excel view alongside
 * the existing card list. Adds fulfillment columns (reserved / procured /
 * shipped / delivered / open) so the brief's §3.3 columns-vary-per-doc
 * promise is exercised on a second contract.
 */

type SalesOrderLineRow = LineItemRow & {
  data: {
    requestedText: string;
    productName: string | null;
    quantity: number;
    uom: string;
    unitPrice: string;
    lineTotal: string;
    reservedQty: number;
    procuredQty: number;
    shippedQty: number;
    deliveredQty: number;
    openQty: number;
    backOrderQty: number;
  };
};

function toRow(line: SalesOrderLine): SalesOrderLineRow {
  return {
    id: line.id,
    type: 'product',
    readOnly: true,
    data: {
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: line.quantity,
      uom: line.uom,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      reservedQty: line.reservedQty,
      procuredQty: line.procuredQty,
      shippedQty: line.shippedQty,
      deliveredQty: line.deliveredQty,
      openQty: line.openQty,
      backOrderQty: line.backOrderQty,
    },
  };
}

const COLUMNS: LineItemColumn<SalesOrderLineRow>[] = [
  {
    id: 'requestedText',
    header: 'Item',
    kind: 'text',
    minWidth: 240,
    accessor: (r) => r.data.requestedText,
  },
  {
    id: 'productName',
    header: 'Product',
    kind: 'text',
    minWidth: 180,
    accessor: (r) => r.data.productName,
  },
  {
    id: 'quantity',
    header: 'Qty',
    kind: 'number',
    width: 70,
    accessor: (r) => r.data.quantity,
  },
  {
    id: 'uom',
    header: 'UoM',
    kind: 'text',
    width: 60,
    accessor: (r) => r.data.uom,
  },
  {
    id: 'unitPrice',
    header: 'Unit price',
    kind: 'text',
    width: 130,
    align: 'end',
    accessor: (r) => r.data.unitPrice,
  },
  {
    id: 'lineTotal',
    header: 'Total',
    kind: 'text',
    width: 130,
    align: 'end',
    accessor: (r) => r.data.lineTotal,
  },
  {
    id: 'reservedQty',
    header: 'Reserved',
    kind: 'number',
    width: 80,
    accessor: (r) => r.data.reservedQty,
  },
  {
    id: 'procuredQty',
    header: 'Procured',
    kind: 'number',
    width: 80,
    accessor: (r) => r.data.procuredQty,
  },
  {
    id: 'shippedQty',
    header: 'Shipped',
    kind: 'number',
    width: 80,
    accessor: (r) => r.data.shippedQty,
  },
  {
    id: 'deliveredQty',
    header: 'Delivered',
    kind: 'number',
    width: 80,
    accessor: (r) => r.data.deliveredQty,
  },
  {
    id: 'openQty',
    header: 'Open',
    kind: 'number',
    width: 70,
    accessor: (r) => r.data.openQty,
  },
];

function parseMoney(input: string): { currency: string; amount: number } {
  const match = /^([A-Z]{3})\s+([0-9.,-]+)$/.exec(input.trim());
  if (!match) return { currency: '', amount: 0 };
  const num = Number.parseFloat(match[2]!.replace(/,/g, ''));
  return { currency: match[1]!, amount: Number.isFinite(num) ? num : 0 };
}

export function SalesOrderLinesGrid({ lines }: { lines: SalesOrderLine[] }) {
  const [rows, setRows] = useState<SalesOrderLineRow[]>(() => lines.map(toRow));

  return (
    <LineItemEditor<SalesOrderLineRow>
      rows={rows}
      columns={COLUMNS}
      onChange={setRows}
      readOnly
      renderTotals={(rs) => {
        let currency = '';
        let total = 0;
        for (const row of rs) {
          const { currency: c, amount } = parseMoney(row.data.lineTotal);
          if (!currency && c) currency = c;
          total += amount;
        }
        const backOrderCount = rs.reduce((sum, r) => sum + (r.data.backOrderQty > 0 ? 1 : 0), 0);
        const leadingNote =
          backOrderCount > 0
            ? `${rs.length} line${rs.length === 1 ? '' : 's'} · ${backOrderCount} on back-order`
            : `${rs.length} line${rs.length === 1 ? '' : 's'}`;
        return (
          <TotalsWaterfall
            currency={currency || 'USD'}
            subtotal={total}
            total={total}
            leadingNote={leadingNote}
          />
        );
      }}
    />
  );
}
