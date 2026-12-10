'use client';

import { requestQuantityCopy } from '@/lib/request-quantity';
import { useMemo, useState } from 'react';
import type { RfqLine } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { CreateProductInline } from './create-product-inline';
import {
  sortRfqLines,
  type RfqLineSortDirection,
  type RfqLineSortKey,
} from './rfq-lines-table-model';

interface RfqLineCopy {
  lineNo: string;
  request: string;
  product: string;
  quantity: string;
  targetPrice: string;
  requestedDelivery: string;
  notInCatalog: string;
}

interface RfqLinesTableProps {
  lines: RfqLine[];
  locale: Locale;
  copy: RfqLineCopy;
}

const localeCodes: Record<Locale, string> = {
  ru: 'ru-RU',
  en: 'en-GB',
  he: 'he-IL',
};

type SortableColumn = {
  key: RfqLineSortKey;
  label: string;
  alignment: 'start' | 'end';
};

export function RfqLinesTable({ lines, locale, copy }: RfqLinesTableProps) {
  const [sort, setSort] = useState<{
    key: RfqLineSortKey;
    direction: RfqLineSortDirection;
  } | null>(null);

  const columns: SortableColumn[] = [
    { key: 'request', label: copy.request, alignment: 'start' },
    { key: 'product', label: copy.product, alignment: 'start' },
    { key: 'quantity', label: copy.quantity, alignment: 'end' },
    { key: 'targetPrice', label: copy.targetPrice, alignment: 'end' },
    { key: 'requestedDelivery', label: copy.requestedDelivery, alignment: 'start' },
  ];

  const visibleLines = useMemo(
    () => sort ? sortRfqLines(lines, sort.key, sort.direction, localeCodes[locale]) : lines,
    [lines, locale, sort],
  );
  const sourceLineNumber = useMemo(
    () => new Map(lines.map((line, index) => [line.id, index + 1])),
    [lines],
  );

  function changeSort(key: RfqLineSortKey) {
    setSort((current) => ({
      key,
      direction:
        current?.key === key && current.direction === 'ascending'
          ? 'descending'
          : 'ascending',
    }));
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[48rem] border-collapse text-start text-[13px]">
        <thead
          className="text-[11px] font-semibold uppercase tracking-[0.025em]"
          style={{ background: 'var(--bg-surface-2)', color: 'var(--text-2)' }}
        >
          <tr>
            <th
              scope="col"
              className="w-10 border-b px-3 py-2 text-start"
              style={{ borderColor: 'var(--border-1)' }}
            >
              {copy.lineNo}
            </th>
            {columns.map((column) => {
              const active = sort?.key === column.key;
              const ariaSort = active ? sort.direction : 'none';
              const direction = active ? sort.direction : null;
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={ariaSort}
                  className={`border-b px-3 py-2 ${column.alignment === 'end' ? 'text-end' : 'text-start'}`}
                  style={{ borderColor: 'var(--border-1)' }}
                >
                  <button
                    type="button"
                    onClick={() => changeSort(column.key)}
                    className="inline-flex min-h-6 items-center gap-1 rounded-sm text-inherit hover:text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <span>{column.label}</span>
                    <span
                      aria-hidden="true"
                      className="text-[12px] leading-none"
                      style={{ color: active ? 'var(--accent)' : 'var(--text-4)' }}
                    >
                      {direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}
                    </span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {visibleLines.map((line) => (
            <tr
              key={line.id}
              className="border-b last:border-b-0 align-top"
              style={{ borderColor: 'var(--border-1)' }}
            >
              <td className="tnum px-3 py-2.5" style={{ color: 'var(--text-3)' }}>
                {sourceLineNumber.get(line.id)}
              </td>
              <td className="px-3 py-2.5 font-medium" style={{ color: 'var(--text-1)' }}>
                {line.requestedText}
              </td>
              <td className="px-3 py-2.5" style={{ color: 'var(--text-2)' }}>
                {line.productName ?? (
                  <span className="flex flex-col items-start gap-1">
                    <span style={{ color: 'var(--text-3)' }}>{copy.notInCatalog}</span>
                    <CreateProductInline />
                  </span>
                )}
              </td>
              <td className="tnum whitespace-nowrap px-3 py-2.5 text-end" style={{ color: 'var(--text-1)' }}>
                {line.quantity === null ? requestQuantityCopy[locale].unknown : `${line.quantity} ${line.uom}`}
              </td>
              <td className="tnum px-3 py-2.5 text-end" style={{ color: 'var(--text-2)' }}>
                {line.targetPrice ?? '—'}
              </td>
              <td className="tnum px-3 py-2.5" style={{ color: 'var(--text-2)' }}>
                {line.requestedDueDate
                  ? new Date(line.requestedDueDate).toLocaleDateString(localeCodes[locale], {
                      timeZone: 'UTC',
                    })
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
