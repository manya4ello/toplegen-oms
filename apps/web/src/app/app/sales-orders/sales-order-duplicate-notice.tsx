import Link from 'next/link';
import type { Dict } from '@/lib/i18n';
import type { SalesOrderSourceDuplicate } from './create-sales-order-model';

/**
 * What the operator sees when the customer document they are entering already
 * has an order (BUG-205).
 *
 * It names the existing order and links to it. There is deliberately no
 * "create anyway" control: the owner's decision is to show what was found and
 * refuse the second order, so the only ways forward are opening the existing
 * order or correcting the reference in the form behind this panel.
 *
 * Kept apart from the form so it can be rendered on its own — this file's spec
 * checks the three locales without standing up the whole dialog.
 */
export function SalesOrderDuplicateNotice({
  copy,
  duplicate,
  sourceFileName,
}: {
  copy: Dict['pages']['salesOrders']['createOrder']['duplicate'];
  duplicate: SalesOrderSourceDuplicate;
  sourceFileName?: string;
}) {
  return (
    <div
      role="alert"
      className="rounded-input border border-tone-warning-bd bg-tone-warning-bg px-3 py-2.5 text-sm leading-5 text-tone-warning-fg"
    >
      <p className="font-medium">{copy.heading}</p>
      <p className="mt-1">
        {copy.description.replace('{orderNo}', duplicate.orderNo)}
      </p>
      {sourceFileName && (
        <p className="mt-1 break-words">{copy.sourceFileNotice.replace('{file}', () => sourceFileName)}</p>
      )}
      <Link
        href={`/app/sales-orders/${duplicate.salesOrderId}`}
        className="mt-2 inline-flex h-8 items-center justify-center rounded-input border border-tone-warning-bd bg-surface px-3 text-xs font-medium text-text-1 transition hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
      >
        {copy.openOrder.replace('{orderNo}', duplicate.orderNo)}
      </Link>
    </div>
  );
}
