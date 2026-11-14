'use client';

import { useState } from 'react';
import {
  LineItemEditor,
  type LineItemColumn,
  type LineItemRow,
} from '@/components/line-item-editor';
import type { ClaimItemRecord } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';

/**
 * Read-only LineItemEditor proof-of-concept for Claim items (FEAT-080).
 *
 * Migration #4 of the brief's 6 line-bearing document types. Closes the
 * loop on the "one editor / six column-schemas" promise — Claim items
 * have a leaner schema than Quotation/Order/PO since the financial
 * waterfall lives at the claim level (claimAmount on the parent), not
 * per-item.
 */

type ClaimItemRow = LineItemRow & {
  data: {
    lineNo: number;
    productName: string;
    quantity: number;
    uomCode: string;
    unitPrice: string | null;
    currencyCode: string | null;
    notes: string | null;
  };
};

function toRow(item: ClaimItemRecord): ClaimItemRow {
  return {
    id: item.id,
    type: 'product',
    readOnly: true,
    data: {
      lineNo: item.lineNo,
      productName: item.productName,
      quantity: item.quantity,
      uomCode: item.uomCode,
      unitPrice: item.unitPrice,
      currencyCode: item.currencyCode,
      notes: item.notes,
    },
  };
}

// No goods cost nothing (owner decision 2026-11-08), so an empty or zero price
// means nobody entered it.
function isMissingPrice(price: string | null): boolean {
  return price === null || price.trim() === '' || scaledDecimal(price.trim(), 6) === 0n;
}

const columns = (noPrice: string): LineItemColumn<ClaimItemRow>[] => [
  {
    id: 'productName',
    header: 'Product',
    kind: 'text',
    minWidth: 260,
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
    id: 'uomCode',
    header: 'UoM',
    kind: 'text',
    width: 60,
    accessor: (r) => r.data.uomCode,
  },
  {
    id: 'unitPrice',
    header: 'Unit price',
    kind: 'text',
    width: 120,
    align: 'end',
    accessor: (r) => {
      const price = r.data.unitPrice;
      const currency = r.data.currencyCode;
      if (isMissingPrice(price)) return noPrice;
      return currency ? `${currency} ${price}` : price;
    },
  },
  {
    id: 'notes',
    header: 'Notes',
    kind: 'text',
    minWidth: 240,
    accessor: (r) => r.data.notes,
  },
];

const SCALE = 10n ** 10n; // ClaimItem: unitPrice(18,6) × quantity(18,4).

function scaledDecimal(value: string, places: number): bigint | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match || (match[3]?.length ?? 0) > places) return null;
  const digits = `${match[2]}${(match[3] ?? '').padEnd(places, '0')}`;
  return (match[1] === '-' ? -1n : 1n) * BigInt(digits);
}

function formatSubtotal(value: bigint): string {
  const absolute = value < 0n ? -value : value;
  const whole = absolute / SCALE;
  const fraction = (absolute % SCALE).toString().padStart(10, '0').replace(/0+$/, '');
  return `${value < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

const TOTAL_COPY = {
  ru: {
    items: 'Позиций', total: 'Итого по позициям', unavailable: 'Итог недоступен: валюты позиций различаются или не указаны',
    noPrice: 'цена не указана', noPrices: 'цены не указаны',
    missing: (missing: number, all: number) => `без цены ${missing} из ${all}: итог неполный`,
  },
  en: {
    items: 'Items', total: 'Claimed items total', unavailable: 'No single-currency total: item currencies differ or are missing',
    noPrice: 'price not entered', noPrices: 'prices not entered',
    missing: (missing: number, all: number) => `${missing} of ${all} without a price: total is incomplete`,
  },
  he: {
    items: 'פריטים', total: 'סך פריטי התביעה', unavailable: 'אין סכום במטבע אחד: מטבעות הפריטים שונים או חסרים',
    noPrice: 'לא הוזן מחיר', noPrices: 'לא הוזנו מחירים',
    missing: (missing: number, all: number) => `${missing} מתוך ${all} ללא מחיר: הסכום חלקי`,
  },
} as const;

export function ClaimItemsGrid({ items, currencyCode, locale }: {
  items: ClaimItemRecord[];
  currencyCode: string | null;
  locale: Locale;
}) {
  const [rows, setRows] = useState<ClaimItemRow[]>(() => items.map(toRow));
  const copy = TOTAL_COPY[locale];

  return (
    <LineItemEditor<ClaimItemRow>
      rows={rows}
      columns={columns(copy.noPrice)}
      onChange={setRows}
      readOnly
      renderTotals={(rs) => {
        // Only item prices contribute here. The parent claimAmount is distinct.
        let total = 0n;
        let unavailable = !currencyCode;
        let missing = 0;
        for (const row of rs) {
          if (isMissingPrice(row.data.unitPrice)) {
            missing += 1;
            continue;
          }
          const price = scaledDecimal(row.data.unitPrice!.trim(), 6);
          const quantity = scaledDecimal(String(row.data.quantity), 4);
          if (price === null || quantity === null || row.data.currencyCode !== currencyCode) {
            unavailable = true;
            break;
          }
          total += price * quantity;
        }
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-2)]">
            <span>{copy.items}: {rs.length}</span>
            <span className="font-semibold tabular-nums text-[var(--text-1)]">
              {copy.total}: {rs.length > 0 && missing === rs.length
                ? copy.noPrices
                : unavailable ? copy.unavailable : `${currencyCode} ${formatSubtotal(total)}`}
            </span>
            {missing > 0 && missing < rs.length ? (
              <span role="alert" className="w-full text-amber-700 dark:text-amber-300">
                {copy.missing(missing, rs.length)}
              </span>
            ) : null}
          </div>
        );
      }}
    />
  );
}
