'use client';

import { useState } from 'react';
import {
  LineItemEditor,
  TotalsWaterfall,
  type LineItemColumn,
  type LineItemRow,
} from '@/components/line-item-editor';
import type { PurchaseOrderWorkspace } from '@/lib/domain';

/**
 * Read-only LineItemEditor proof-of-concept for Purchase Order lines (FEAT-080).
 *
 * PO lines carry cost data (unitCost, freight/customs/broker/other,
 * landedCostPerUnit) which is gated by `pricing.cost.read` per FEAT-069 —
 * scrubbed values arrive as null. Cells fall back to em-dash for null
 * via the editor's default formatter. An unavailable line total also makes
 * the aggregate unavailable; it must not be presented as a monetary zero.
 */

type PoLine = Omit<PurchaseOrderWorkspace['lines'][number], 'lineTotal'> & {
  lineTotal?: string | null;
};

type PoLineRow = LineItemRow & {
  data: {
    requestedText: string;
    productName: string | null;
    quantity: number;
    uom: string;
    unitCost: string | null;
    lineTotal: string | null | undefined;
    landedCostPerUnit: string | null;
    moq: number | null;
    moqWarning: string | null;
    isSubstitution: boolean;
  };
};

function toRow(line: PoLine): PoLineRow {
  return {
    id: line.id,
    type: 'product',
    readOnly: true,
    validation: line.moqWarning
      ? { tier: 'warning', message: line.moqWarning }
      : line.isSubstitution
      ? { tier: 'approval', message: `Substitution: ${line.alternativeProductName ?? ''}` }
      : undefined,
    data: {
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: line.quantity,
      uom: line.uom,
      unitCost: line.unitCost,
      lineTotal: line.lineTotal,
      landedCostPerUnit: line.landedCostPerUnit,
      moq: line.moq,
      moqWarning: line.moqWarning,
      isSubstitution: line.isSubstitution,
    },
  };
}

const COLUMNS: LineItemColumn<PoLineRow>[] = [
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
    id: 'unitCost',
    header: 'Unit cost',
    kind: 'text',
    width: 130,
    align: 'end',
    accessor: (r) => r.data.unitCost,
  },
  {
    id: 'landedCostPerUnit',
    header: 'Landed/unit',
    kind: 'text',
    width: 130,
    align: 'end',
    accessor: (r) => r.data.landedCostPerUnit,
  },
  {
    id: 'lineTotal',
    header: 'Line total',
    kind: 'text',
    width: 130,
    align: 'end',
    accessor: (r) => r.data.lineTotal,
  },
  {
    id: 'moq',
    header: 'MOQ',
    kind: 'number',
    width: 70,
    accessor: (r) => r.data.moq,
  },
];

function parseMoney(input: string | null | undefined): { currency: string; amount: number } | null {
  if (typeof input !== 'string') return null;
  const match = /^([A-Z]{3})\s+(-?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?)$/.exec(input.trim());
  if (!match) return null;
  const amount = Number(match[2]!.replace(/,/g, ''));
  return Number.isFinite(amount) ? { currency: match[1]!, amount } : null;
}

export function PurchaseOrderLinesGrid({ lines }: { lines: PoLine[] }) {
  const [rows, setRows] = useState<PoLineRow[]>(() => lines.map(toRow));

  return (
    <LineItemEditor<PoLineRow>
      rows={rows}
      columns={COLUMNS}
      onChange={setRows}
      readOnly
      renderTotals={(rs) => {
        let currency = '';
        let total = 0;
        let hasCompleteTotal = rs.length > 0;
        for (const row of rs) {
          const money = parseMoney(row.data.lineTotal);
          if (!money || (currency && currency !== money.currency)) {
            hasCompleteTotal = false;
            break;
          }
          currency = money.currency;
          total += money.amount;
        }
        const subCount = rs.filter((r) => r.data.isSubstitution).length;
        const moqCount = rs.filter((r) => r.data.moqWarning).length;
        const flags: string[] = [];
        if (subCount > 0) flags.push(`${subCount} substitution${subCount === 1 ? '' : 's'}`);
        if (moqCount > 0) flags.push(`${moqCount} MOQ warning${moqCount === 1 ? '' : 's'}`);
        const leadingNote = flags.length > 0
          ? `${rs.length} line${rs.length === 1 ? '' : 's'} · ${flags.join(' · ')}`
          : `${rs.length} line${rs.length === 1 ? '' : 's'}`;
        if (!hasCompleteTotal || !Number.isFinite(total)) {
          return (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, fontSize: 12 }}>
              <span style={{ color: 'var(--text-3)' }}>{leadingNote}</span>
              <span style={{ fontWeight: 600, color: 'var(--text-1)' }}>
                Total = <strong>—</strong>
              </span>
            </div>
          );
        }
        return (
          <TotalsWaterfall
            currency={currency}
            subtotal={total}
            total={total}
            leadingNote={leadingNote}
          />
        );
      }}
    />
  );
}
