/**
 * Whether the receipt import can be started, and if not, why (FEAT-133).
 *
 * The control used to be hidden outright whenever the purchase order was not in
 * a receivable status. An operator looking at a draft or an already-received PO
 * therefore saw nothing at all and reasonably concluded the feature did not
 * exist — that is exactly what an acceptance pass reported on 2026-09-06, about
 * a feature that had been shipped and working since 2026-08-27. A control that
 * disappears without a word teaches the wrong thing about the product.
 *
 * So a permitted operator now always sees the control; when the status forbids
 * receiving, it is shown disabled and says which status is in the way. Missing
 * permission stays hidden — that is not a state the operator can act on, and
 * naming a capability someone does not have is noise, not help.
 */

/**
 * Mirrors `RECEIVABLE_STATUSES` in
 * `apps/api/src/procurement/purchase-order-receipt-import.service.ts`. The
 * server rejects anything else, so a mismatch here would offer an action that
 * fails on submit. There is no shared package between the two apps; the spec
 * beside this file pins the list so a one-sided change is visible.
 */
export const RECEIVABLE_PO_STATUSES = [
  'sent',
  'confirmed',
  'confirmed_by_supplier',
  'partial_ready',
  'in_transit',
  'partially_received',
] as const;

export type ReceiptImportAvailability =
  | { kind: 'available' }
  | { kind: 'blocked_by_status'; status: string }
  | { kind: 'hidden' };

export function receiptImportAvailability(
  canImportReceipt: boolean,
  status: string | null | undefined,
): ReceiptImportAvailability {
  if (!canImportReceipt) return { kind: 'hidden' };
  const current = (status ?? '').trim();
  if ((RECEIVABLE_PO_STATUSES as readonly string[]).includes(current)) {
    return { kind: 'available' };
  }
  return { kind: 'blocked_by_status', status: current };
}
