import { savedViewsStrip } from './saved-views-strip';

describe('the saved-views strip stops duplicating the filter below it', () => {
  it('shows nothing on a plain list with no saved views', () => {
    expect(
      savedViewsStrip({ loading: false, viewCount: 0, hasUnsavedFilters: false }),
    ).toEqual({ render: false, showDefaultTab: false, showSaveButton: false });
  });

  it('shows nothing while the views are still loading', () => {
    // Otherwise the lone "All" chip flashes above the role filter on every
    // single page load, which is the very thing being reported.
    expect(
      savedViewsStrip({ loading: true, viewCount: 0, hasUnsavedFilters: false }).render,
    ).toBe(false);
    expect(
      savedViewsStrip({ loading: true, viewCount: 3, hasUnsavedFilters: false }).showDefaultTab,
    ).toBe(false);
  });

  it('offers to save a filtered list without putting a second All above it', () => {
    // This is the case BUG-196 left behind: filter the list, and the strip
    // came back as one chip called "All", stacked over the role filter's "All".
    const strip = savedViewsStrip({
      loading: false,
      viewCount: 0,
      hasUnsavedFilters: true,
    });

    expect(strip).toEqual({
      render: true,
      showDefaultTab: false,
      showSaveButton: true,
    });
  });

  it('shows the default tab once there is a saved view to switch away from', () => {
    expect(
      savedViewsStrip({ loading: false, viewCount: 1, hasUnsavedFilters: false }),
    ).toEqual({ render: true, showDefaultTab: true, showSaveButton: false });
  });

  it('shows both when a saved list has been filtered further', () => {
    expect(
      savedViewsStrip({ loading: false, viewCount: 2, hasUnsavedFilters: true }),
    ).toEqual({ render: true, showDefaultTab: true, showSaveButton: true });
  });
});
