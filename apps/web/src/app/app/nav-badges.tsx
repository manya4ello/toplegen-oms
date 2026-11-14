'use client';

import { useEffect, useState, useCallback } from 'react';

interface BadgeCounts {
  inbox: number;
  alerts: number;
  rfqs: number;
  tasks: number;
  support: number;
  claims: number;
}

const EMPTY: BadgeCounts = { inbox: 0, alerts: 0, rfqs: 0, tasks: 0, support: 0, claims: 0 };
const POLL_INTERVAL = 45_000; // 45 seconds

// Map nav href → badge key
const BADGE_MAP: Record<string, keyof BadgeCounts> = {
  '/app/inbox': 'inbox',
  '/app/alerts': 'alerts',
  '/app/rfqs': 'rfqs',
  '/app/my-work': 'tasks',
  '/app/support': 'support',
  '/app/claims': 'claims',
};

export function useNavBadges() {
  const [badges, setBadges] = useState<BadgeCounts>(EMPTY);

  const fetchBadges = useCallback(async () => {
    try {
      const res = await fetch('/api/proxy/navigation/badges', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json() as BadgeCounts;
        setBadges(data);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    void fetchBadges();
    const interval = setInterval(() => void fetchBadges(), POLL_INTERVAL);
    return () => clearInterval(interval);
  }, [fetchBadges]);

  return { badges, getBadge: (href: string) => {
    const key = BADGE_MAP[href];
    return key ? badges[key] : 0;
  }};
}

export function NavBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  const display = count > 99 ? '99+' : String(count);

  return (
    <span className="ms-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold tabular-nums text-white">
      {display}
    </span>
  );
}
