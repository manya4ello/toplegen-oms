/**
 * Reconciling the two status axes a quotation carries (FEAT-138).
 *
 * `quotation.status` is the work lifecycle — draft, pending approval, approved,
 * sent, accepted. `documentLegalStatus.documentStatusLegal` is what happened to
 * the generated document — draft, issued (a PDF exists), sent (it was emailed),
 * accepted. They are genuinely different facts, and the screen used to show
 * them as two peer badges, which is how QT-2026-0004 came to read `Draft` and
 * `Sent` at the same time without anything flagging it.
 *
 * They are not independent, though: a document cannot have been sent to the
 * customer while the quotation itself is still a draft awaiting approval. When
 * that happens the data is wrong, and the operator is the only one who can fix
 * it — so we say so out loud instead of rendering the contradiction quietly.
 *
 * `issued` is deliberately not a conflict: generating a PDF of a draft to read
 * it over is normal work, not a mistake.
 */

/** Lifecycle stages that mean the quotation has not left the building yet. */
const NOT_YET_WITH_CUSTOMER = new Set(['draft', 'pending_approval']);

/** Legal statuses that assert the customer has the document in hand. */
const ALREADY_WITH_CUSTOMER = new Set(['sent', 'accepted']);

/** Lifecycle stages where nothing can legitimately be accepted any more. */
const LIFECYCLE_ENDED = new Set(['rejected', 'expired']);

export function quotationStatusAxesConflict(
  lifecycleStatus: string,
  legalStatus: string,
): boolean {
  if (ALREADY_WITH_CUSTOMER.has(legalStatus)) {
    if (NOT_YET_WITH_CUSTOMER.has(lifecycleStatus)) return true;
  }
  if (legalStatus === 'accepted' && LIFECYCLE_ENDED.has(lifecycleStatus)) {
    return true;
  }
  return false;
}
