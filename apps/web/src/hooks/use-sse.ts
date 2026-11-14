'use client';

import { useEffect, useRef } from 'react';

interface SseCallbacks {
  onAlertsCount?: (count: number) => void;
  onInboxNew?: (count: number, threadId?: string) => void;
}

const FALLBACK_POLL_INTERVAL = 60_000;

export function useSSE({ onAlertsCount, onInboxNew }: SseCallbacks) {
  const callbacksRef = useRef({ onAlertsCount, onInboxNew });
  callbacksRef.current = { onAlertsCount, onInboxNew };

  const fallbackRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    function startFallbackPolling() {
      if (fallbackRef.current) return;

      fallbackRef.current = setInterval(async () => {
        try {
          const res = await fetch('/api/proxy/alerts/count', { cache: 'no-store' });
          if (res.ok) {
            const data = (await res.json()) as { count: number };
            callbacksRef.current.onAlertsCount?.(data.count);
          }
        } catch {
          // ignore polling errors
        }
      }, FALLBACK_POLL_INTERVAL);
    }

    function stopFallbackPolling() {
      if (fallbackRef.current) {
        clearInterval(fallbackRef.current);
        fallbackRef.current = null;
      }
    }

    if (typeof EventSource === 'undefined') {
      startFallbackPolling();
      return () => stopFallbackPolling();
    }

    const es = new EventSource('/api/events/stream');

    es.addEventListener('alerts_count', (e: MessageEvent) => {
      stopFallbackPolling();
      try {
        const data = JSON.parse(e.data as string) as { count: number };
        callbacksRef.current.onAlertsCount?.(data.count);
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('inbox_new', (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data as string) as { count: number; threadId?: string };
        callbacksRef.current.onInboxNew?.(data.count, data.threadId);
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('ping', () => {
      // keepalive — no-op
    });

    es.onerror = () => {
      es.close();
      startFallbackPolling();
    };

    return () => {
      es.close();
      stopFallbackPolling();
    };
  }, []);
}
