/**
 * Ordering the reasons a quotation cannot be sent (FEAT-138).
 *
 * The API returns every blocker it knows about, and QT-2026-0004 hit four at
 * once: no recipient, no PDF, revision not approved, status still draft. Four
 * simultaneous reasons read as "this is broken" rather than as "do this next",
 * so the panel listed a wall of blame with no first step.
 *
 * They are not four independent problems, though — they sit in an order. There
 * is no point generating a PDF of a revision that is about to change in
 * approval, and no point approving anything while a send is still in flight.
 * So we name the first one as the next action and keep the rest visible but
 * subordinate: still honest about the whole picture, but with a place to start.
 *
 * Anything the API adds later that this list does not know sorts to the end
 * rather than disappearing.
 */

export interface DeliveryBlocker {
  code: string;
  message: string;
}

/** First to clear at the top. */
const BLOCKER_ORDER = [
  // In-flight or unresolved sends freeze everything else — resolve them first.
  'DELIVERY_IN_PROGRESS',
  'DELIVERY_OUTCOME_UNKNOWN',
  // Then the quotation has to be allowed to leave at all…
  'QUOTATION_QUANTITY_REQUIRED',
  'QUOTATION_PRICE_REQUIRED',
  'QUOTATION_NOT_SENDABLE',
  'CURRENT_REVISION_APPROVAL_REQUIRED',
  // …then the artifact the customer receives…
  'CURRENT_REVISION_PDF_REQUIRED',
  // …then who it goes to and who it comes from.
  'CUSTOMER_COMPANY_REQUIRED',
  'RECIPIENT_NOT_AVAILABLE',
  'SENDER_IDENTITY_NOT_AVAILABLE',
];

export function orderDeliveryBlockers<T extends DeliveryBlocker>(
  blockers: readonly T[],
): { primary: T | null; remaining: T[] } {
  const rank = (blocker: T) => {
    const index = BLOCKER_ORDER.indexOf(blocker.code);
    return index < 0 ? BLOCKER_ORDER.length : index;
  };
  // Stable within a rank so unknown codes keep the API's own order.
  const sorted = blockers
    .map((blocker, index) => ({ blocker, index }))
    .sort((a, b) => rank(a.blocker) - rank(b.blocker) || a.index - b.index)
    .map((entry) => entry.blocker);

  return { primary: sorted[0] ?? null, remaining: sorted.slice(1) };
}
