'use client';

// FEAT-093 — center pane: ticket thread + sticky composer.
// The composer toggles between "Reply to customer" (default — sent
// to the tenant) and "Internal note" (visible only to staff, purple bg).

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Avatar } from '@/components/avatar';
import type { TicketDetail, TicketMessage } from './ticket-types';

interface Props {
  ticket: TicketDetail;
}

export function TicketThread({ ticket }: Props) {
  const router = useRouter();
  const [reply, setReply] = useState('');
  const [isInternal, setIsInternal] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Mark as read when the thread is mounted/changed.
  useEffect(() => {
    void fetch(`/api/internal-proxy/admin/tickets/${ticket.id}/read`, {
      method: 'POST',
    }).catch(() => undefined);
  }, [ticket.id]);

  // Scroll thread to bottom on initial render and when new messages arrive.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [ticket.messages.length]);

  async function handleSend() {
    const body = reply.trim();
    if (!body) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tickets/${ticket.id}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body, isInternal }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        setError(data.message ?? 'Failed to send');
        return;
      }
      setReply('');
      router.refresh();
    } catch {
      setError('Network error');
    } finally {
      setSending(false);
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSend();
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Description / opening message — separate so it's always at the top
          even on long threads (matches Inbox pattern from FEAT-078). */}
      {ticket.description && (
        <div
          className="px-6 py-4 text-[13px]"
          style={{ background: 'var(--bg-surface-2)', borderBottom: '1px solid var(--border-1)' }}
        >
          <div className="mb-1 text-[10.5px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.07em' }}>
            Original request
          </div>
          <p style={{ color: 'var(--text-1)', whiteSpace: 'pre-wrap' }}>
            {ticket.description}
          </p>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {ticket.messages.length === 0 ? (
          <div className="py-10 text-center text-[12.5px]" style={{ color: 'var(--text-3)' }}>
            No messages yet.
          </div>
        ) : (
          <ul className="space-y-3">
            {ticket.messages.map((m) => (
              <Message key={m.id} message={m} />
            ))}
          </ul>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <div
        className="shrink-0 border-t px-4 py-3"
        style={{
          borderColor: 'var(--border-1)',
          background: isInternal ? 'var(--tone-purple-bg)' : 'var(--bg-surface)',
        }}
      >
        {isInternal && (
          <div
            className="mb-2 text-[11px] font-medium"
            style={{ color: 'var(--tone-purple-fg)' }}
          >
            Internal note — visible to Toplegen team only.
          </div>
        )}
        <textarea
          ref={composerRef}
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={3}
          placeholder={isInternal ? 'Add a note for your team…' : 'Reply to customer…'}
          className="w-full resize-none rounded-md p-2.5 text-[13px] outline-none"
          style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            color: 'var(--text-1)',
          }}
        />
        <div className="mt-2 flex items-center justify-between gap-3">
          {/* Toggle */}
          <div
            className="inline-flex items-center rounded-full p-0.5"
            style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}
            role="radiogroup"
            aria-label="Composer mode"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!isInternal}
              onClick={() => setIsInternal(false)}
              className="rounded-full px-3 py-1 text-[11px] font-medium transition"
              style={{
                background: !isInternal ? 'var(--bg-surface)' : 'transparent',
                color: !isInternal ? 'var(--text-1)' : 'var(--text-3)',
                boxShadow: !isInternal ? 'var(--shadow-1)' : undefined,
              }}
            >
              Reply to customer
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isInternal}
              onClick={() => setIsInternal(true)}
              className="rounded-full px-3 py-1 text-[11px] font-medium transition"
              style={{
                background: isInternal ? 'var(--tone-purple-bg)' : 'transparent',
                color: isInternal ? 'var(--tone-purple-fg)' : 'var(--text-3)',
                boxShadow: isInternal ? 'var(--shadow-1)' : undefined,
              }}
            >
              Internal note
            </button>
          </div>

          <div className="flex items-center gap-2">
            {error && (
              <span className="text-[11.5px]" style={{ color: 'var(--tone-critical-fg)' }}>
                {error}
              </span>
            )}
            <span className="text-[10.5px]" style={{ color: 'var(--text-4)' }}>
              ⌘↵ to send
            </span>
            <button
              type="button"
              onClick={handleSend}
              disabled={sending || !reply.trim()}
              className="h-8 rounded-full px-4 text-[12px] font-semibold transition disabled:opacity-50"
              style={{
                background: isInternal ? 'var(--tone-purple-fg)' : 'var(--accent)',
                color: '#fff',
              }}
            >
              {sending ? 'Sending…' : isInternal ? 'Add note' : 'Send reply'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Message({ message }: { message: TicketMessage }) {
  const isStaff = message.authorRole === 'staff';
  const bg = message.isInternal
    ? 'var(--tone-purple-bg)'
    : isStaff
      ? 'var(--accent-tint)'
      : 'var(--bg-surface)';
  const border = message.isInternal
    ? 'var(--tone-purple-bd)'
    : 'var(--border-1)';

  return (
    <li>
      <div className="flex items-start gap-2.5">
        <Avatar name={message.authorName} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[11.5px]">
            <span className="font-semibold" style={{ color: 'var(--text-1)' }}>
              {message.authorName}
            </span>
            <span
              className="inline-flex h-4 items-center rounded px-1 text-[9px] font-bold uppercase"
              style={
                isStaff
                  ? { background: 'var(--accent-tint)', color: 'var(--accent)' }
                  : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }
              }
            >
              {isStaff ? 'staff' : 'tenant'}
            </span>
            {message.isInternal && (
              <span
                className="inline-flex h-4 items-center rounded px-1 text-[9px] font-bold uppercase"
                style={{ background: 'var(--tone-purple-bg)', color: 'var(--tone-purple-fg)' }}
              >
                Internal note
              </span>
            )}
            <span style={{ color: 'var(--text-4)' }}>
              {new Date(message.createdAt).toLocaleString('en-GB', {
                day: '2-digit',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          </div>
          <div
            className="mt-1 rounded-md p-3 text-[13px]"
            style={{
              background: bg,
              border: `1px solid ${border}`,
              color: 'var(--text-1)',
              whiteSpace: 'pre-wrap',
            }}
          >
            {message.body}
          </div>
        </div>
      </div>
    </li>
  );
}
