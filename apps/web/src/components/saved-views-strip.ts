/**
 * What the saved-views strip is allowed to show.
 *
 * The strip is a tab bar, and a tab bar needs something to switch between. On a
 * list with no saved views it still rendered its first tab — a chip labelled
 * "All" — directly above the Companies role filter, whose first chip is also
 * "All". Two identical controls, one above the other, doing different things:
 * the top one clears every filter, the bottom one clears the role. The reader
 * cannot tell them apart, and the top one is the one that looks inert, because
 * on an unfiltered list it links to the page already open.
 *
 * BUG-196 removed the case where nothing at all was filtered. It did not remove
 * the case where something is: filter the list and the lone chip comes back,
 * still stacked, still called "All". Nor the moment before the saved views have
 * loaded, when the same lone chip renders on every single page load.
 *
 * So the rule is the one the widget's own shape implies: the default tab exists
 * only when there is a saved view to switch away from. The save affordance is
 * independent — it depends on there being something worth saving, not on any
 * view existing yet.
 */

export interface SavedViewsStripInput {
  /** Saved views are still being fetched. */
  loading: boolean;
  /** How many saved views this list has. */
  viewCount: number;
  /** The current filters/sort match no saved view. */
  hasUnsavedFilters: boolean;
}

export interface SavedViewsStrip {
  /** Whether the strip has any content at all. */
  render: boolean;
  /** The "unfiltered" tab — only meaningful beside other tabs. */
  showDefaultTab: boolean;
  showSaveButton: boolean;
}

export function savedViewsStrip(input: SavedViewsStripInput): SavedViewsStrip {
  const showDefaultTab = !input.loading && input.viewCount > 0;
  const showSaveButton = input.hasUnsavedFilters;
  return {
    render: showDefaultTab || showSaveButton,
    showDefaultTab,
    showSaveButton,
  };
}
