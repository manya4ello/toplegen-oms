'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

interface Message {
  id: string;
  authorName: string;
  authorRole: string;
  body: string;
  createdAt: string;
}

export function TicketThread({ ticketId, messages }: { ticketId: string; messages: Message[] }) {
  const router = useRouter();
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);

  async function handleSend() {
    if (!reply.trim()) return;
    setSending(true);
    await fetch(`/api/proxy/support/tickets/${ticketId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ body: reply.trim() }),
    });
    setReply('');
    setSending(false);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {messages.map((m) => (
        <div key={m.id} className={`rounded-lg px-5 py-4 ${
          m.authorRole === 'staff'
            ? 'border border-indigo-100 bg-indigo-50'
            : 'border border-slate-200 bg-white'
        }`}>
          <div className="flex items-center gap-2 text-xs">
            <span className="font-medium text-slate-700">{m.authorName}</span>
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
              m.authorRole === 'staff' ? 'bg-indigo-200 text-indigo-800' : 'bg-surface-2 text-text-2'
            }`}>{m.authorRole}</span>
            <span className="text-slate-400">{new Date(m.createdAt).toLocaleString('en-GB')}</span>
          </div>
          <p className="mt-2 text-sm text-slate-700 whitespace-pre-wrap">{m.body}</p>
        </div>
      ))}

      <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
        <textarea
          value={reply}
          onChange={(e) => setReply(e.target.value)}
          rows={3}
          placeholder="Write a reply…"
          className="w-full rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm resize-none outline-none focus:border-slate-400"
        />
        <div className="mt-2 flex justify-end">
          <button onClick={handleSend} disabled={sending || !reply.trim()}
            className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
            {sending ? 'Sending…' : 'Send reply'}
          </button>
        </div>
      </div>
    </div>
  );
}
