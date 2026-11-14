/**
 * How tall a note field should be for the note in it.
 *
 * Kept apart from the component so the arithmetic can be checked without a
 * browser: the repo's component tests render to static markup and never run
 * layout, so a height computed inside an effect would go untested entirely.
 */

export interface AutoGrowInput {
  /** What the browser says the content needs. */
  scrollHeight: number;
  lineHeight: number;
  minRows: number;
  maxRows: number;
}

export interface AutoGrowResult {
  height: number;
  overflowY: 'auto' | 'hidden';
}

export function autoGrowHeight({
  scrollHeight,
  lineHeight,
  minRows,
  maxRows,
}: AutoGrowInput): AutoGrowResult {
  // A line height the browser could not resolve would otherwise collapse the
  // box to nothing, which is worse than the two-line box being replaced.
  const line = lineHeight > 0 ? lineHeight : 20;
  const floor = line * Math.max(minRows, 1);
  const ceiling = line * Math.max(maxRows, minRows, 1);
  const wanted = Math.max(scrollHeight, floor);

  return {
    height: Math.min(wanted, ceiling),
    // Scroll only once the ceiling is actually reached; a box that scrolls
    // while it still has room is the defect this replaces.
    overflowY: wanted > ceiling ? 'auto' : 'hidden',
  };
}
