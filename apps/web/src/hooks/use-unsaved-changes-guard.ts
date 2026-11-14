import { useEffect } from 'react';

/**
 * Warns the user before leaving the page when there are unsaved changes.
 * Covers browser close, refresh, and back/forward navigation.
 *
 * Note: Next.js App Router does not expose a hook for intercepting soft
 * (client-side) navigation. This guard only triggers for hard navigations
 * (close tab, refresh, URL bar). For soft navigation, forms should
 * auto-save or provide explicit cancel/save buttons.
 */
export function useUnsavedChangesGuard(isDirty: boolean) {
  useEffect(() => {
    if (!isDirty) return;

    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };

    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [isDirty]);
}
