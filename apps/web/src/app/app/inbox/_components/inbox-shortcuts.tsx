'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';

interface Props {
  threadIds: string[];
  currentThreadId: string | null;
  /** preserve search params other than `thread=` when navigating */
  baseQueryString: string;
}

/**
 * Wires INBOX_VIEW per-page shortcuts (brief §3.5 table):
 *   j / k     — next / previous thread in the visible list
 *   Enter     — open the highlighted thread (no-op when nothing selected)
 *   e         — archive (only when a thread is open)
 *   r         — focus reply composer
 *   n         — toggle to internal note + focus
 *   l         — focus the link-to-entity action (scrollIntoView)
 *   u         — back to list (clear ?thread=)
 *
 * Note: ⌘Enter / ⌘⇧Enter for "Send" / "Send + Resolve" live inside the
 * Composer textarea so they fire only when the user is typing.
 */
export function InboxShortcuts({ threadIds, currentThreadId, baseQueryString }: Props) {
  const router = useRouter();

  const navigate = useCallback(
    (threadId: string | null) => {
      const sp = new URLSearchParams(baseQueryString);
      if (threadId) sp.set('thread', threadId);
      else sp.delete('thread');
      const qs = sp.toString();
      router.push(qs ? `/app/inbox?${qs}` : '/app/inbox', { scroll: false });
    },
    [baseQueryString, router],
  );

  const map = useMemo(() => {
    function move(delta: 1 | -1) {
      if (threadIds.length === 0) return;
      if (!currentThreadId) {
        navigate(threadIds[delta === 1 ? 0 : threadIds.length - 1] ?? null);
        return;
      }
      const idx = threadIds.indexOf(currentThreadId);
      if (idx === -1) {
        navigate(threadIds[0] ?? null);
        return;
      }
      const next = Math.max(0, Math.min(threadIds.length - 1, idx + delta));
      if (next !== idx) navigate(threadIds[next] ?? null);
    }

    function clickById(id: string) {
      const el = document.getElementById(id);
      if (el instanceof HTMLElement) el.click();
    }

    function focusById(id: string) {
      const el = document.getElementById(id);
      if (el instanceof HTMLElement) el.focus();
    }

    return {
      j: () => move(1),
      k: () => move(-1),
      u: () => navigate(null),
      Escape: () => {
        if (currentThreadId) navigate(null);
      },
      e: () => {
        if (!currentThreadId) return;
        clickById('inbox-archive-btn');
      },
      r: () => {
        if (!currentThreadId) return;
        clickById('inbox-mode-reply');
        // give React time to apply the mode switch before focusing
        setTimeout(() => focusById('inbox-composer-textarea'), 0);
      },
      n: () => {
        if (!currentThreadId) return;
        clickById('inbox-mode-note');
        setTimeout(() => focusById('inbox-composer-textarea'), 0);
      },
      l: () => {
        if (!currentThreadId) return;
        const el = document.getElementById('inbox-side-rail-link-section');
        if (el instanceof HTMLElement) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          const trigger = el.querySelector<HTMLButtonElement>('button');
          trigger?.focus();
        }
      },
    };
  }, [threadIds, currentThreadId, navigate]);

  useKeyboardShortcuts(map);
  return null;
}
