/**
 * How the picture-readiness percentage is arrived at (BUG-190 follow-up).
 *
 * The figure was reported as an unexplained number: "78%" with nothing behind
 * it. A ratio was added later, but 7/9 beside a list headed "needs attention"
 * still does not reconcile, because that list mixes two different things. Only
 * an `unavailable` section lowers the percentage. A section that is available
 * but stale appears in the attention list and yet counts in full — so a reader
 * counting the attention entries gets a different answer from the one on screen.
 *
 * This puts the arithmetic in one place: every section, whether it counted, and
 * why not when it did not. The server's rule is
 * `availableSections = sections.filter(state !== 'unavailable').length`
 * (`apps/api/src/reports/management-picture.service.ts:506`), so the breakdown
 * is derived from the same condition rather than restated — and the spec pins
 * that the derived count equals the number the card prints.
 */

export type ReadinessSectionState = 'available' | 'partial' | 'unavailable';

export interface ReadinessBreakdownInput {
  code: string;
  label: string;
  state: ReadinessSectionState;
  stale: boolean;
}

export interface ReadinessBreakdownRow extends ReadinessBreakdownInput {
  /** Whether this section contributes to the percentage. */
  counted: boolean;
  /**
   * Why a section does not count, or why a flagged one still does. Null when
   * the section is simply available and current.
   */
  note: 'not_counted' | 'stale_but_counted' | null;
}

export interface ReadinessBreakdown {
  rows: ReadinessBreakdownRow[];
  counted: number;
  total: number;
}

export function readinessBreakdown(
  sections: ReadinessBreakdownInput[],
): ReadinessBreakdown {
  const rows = sections.map((section) => {
    const counted = section.state !== 'unavailable';
    return {
      ...section,
      counted,
      note: !counted
        ? ('not_counted' as const)
        : section.stale
          ? ('stale_but_counted' as const)
          : null,
    };
  });

  return {
    rows,
    counted: rows.filter((row) => row.counted).length,
    total: rows.length,
  };
}
