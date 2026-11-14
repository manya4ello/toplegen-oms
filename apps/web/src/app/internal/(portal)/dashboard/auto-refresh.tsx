'use client';

// FEAT-091 — invisible client wrapper that runs router.refresh() every 30s
// while the dashboard is mounted. Re-runs the server component, which re-fetches
// /admin/dashboard/triage. No visible UI; mounts once at the top of the page.
//
// Skips refresh when the document is hidden (browser tab in background) so we
// don't burn API calls while nobody is looking.

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

interface Props {
  intervalMs?: number;
}

export function AutoRefresh({ intervalMs = 30_000 }: Props) {
  const router = useRouter();

  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      router.refresh();
    }, intervalMs);
    return () => clearInterval(id);
  }, [router, intervalMs]);

  return null;
}
