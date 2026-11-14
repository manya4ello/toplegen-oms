/**
 * The rule that keeps a quotation's two statuses from contradicting each other
 * (FEAT-138).
 *
 * `SalesQuotation.status` is the work lifecycle — draft, pending approval,
 * approved, sent, accepted. `documentStatusLegal` is what happened to the
 * generated document — draft, issued, sent, accepted. They are different facts
 * and both belong on the record, but they are not independent: a document
 * cannot have reached the customer while the quotation is still a draft nobody
 * has approved. QT-2026-0004 was sitting in exactly that state, because the
 * legal status could be set by hand with nothing checking it against the
 * lifecycle.
 *
 * `issued` is deliberately allowed from any stage: generating a PDF of a draft
 * to read it over is ordinary work, not a mistake.
 *
 * The web mirrors this predicate in
 * `apps/web/src/app/app/quotations/[quotationId]/quotation-status-axes.ts` so a
 * conflict already in the data is shown rather than silently rendered. The two
 * are separate packages; keep them in step by hand.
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
  if (
    ALREADY_WITH_CUSTOMER.has(legalStatus) &&
    NOT_YET_WITH_CUSTOMER.has(lifecycleStatus)
  ) {
    return true;
  }
  return legalStatus === 'accepted' && LIFECYCLE_ENDED.has(lifecycleStatus);
}

/**
 * Why the transition was refused, in terms the operator can act on. Naming both
 * statuses matters: the person setting the legal status is usually not thinking
 * about the lifecycle one, which is how the two drifted apart to begin with.
 */
export function quotationStatusAxesConflictMessage(
  lifecycleStatus: string,
  legalStatus: string,
): string {
  return `Document status "${legalStatus}" contradicts quotation status "${lifecycleStatus}": a quotation that has not been approved and sent cannot have a document already with the customer. Advance the quotation first, or record a different document status.`;
}
