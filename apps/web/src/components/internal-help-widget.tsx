'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { getSafeHelpLinkHref } from '@/lib/help-link-policy';

// ---------------------------------------------------------------------------
// Minimal inline markdown renderer for AI responses
// ---------------------------------------------------------------------------

function renderMarkdown(text: string): React.ReactNode[] {
  const segments = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g);
  return segments.map((seg, i) => {
    if (seg.startsWith('**') && seg.endsWith('**')) {
      return <strong key={i}>{seg.slice(2, -2)}</strong>;
    }
    if (seg.startsWith('`') && seg.endsWith('`')) {
      return (
        <code key={i} className="rounded bg-slate-200 px-1 font-mono text-xs dark:bg-slate-700">
          {seg.slice(1, -1)}
        </code>
      );
    }
    const mdLink = seg.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (mdLink) {
      const [, label, destination] = mdLink;
      const href = getSafeHelpLinkHref(destination!);
      if (href === null) return label;
      if (href.startsWith('/')) {
        return (
          <Link key={i} href={href} className="underline underline-offset-2 hover:opacity-80">
            {label}
          </Link>
        );
      }
      return (
        <a key={i} href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:opacity-80">
          {label}
        </a>
      );
    }
    return seg;
  });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Message {
  role: 'user' | 'assistant';
  content: string;
  sources?: Array<{ title: string; subtitle: string }>;
  fallback?: boolean;
}

// ---------------------------------------------------------------------------
// Suggested ops questions shown before first message
// ---------------------------------------------------------------------------

const OPS_SUGGESTIONS = [
  'How to extend a tenant trial period?',
  'How to reset a locked-out user?',
  'What env vars are required for deployment?',
  'How to process a DSAR request?',
  'How does multi-language document generation work?',
  'How to configure Gmail OAuth for a tenant?',
];

// ---------------------------------------------------------------------------
// Sparkle icon path (AI assistant — visually distinct from the gear/settings icon)
// ---------------------------------------------------------------------------

// Single path: 4-pointed star sparkle used as the AI trigger
const SPARKLE_PATH =
  'M12 3l1.5 5.5L19 10l-5.5 1.5L12 17l-1.5-5.5L5 10l5.5-1.5L12 3zM5 3l.75 2.25L8 6l-2.25.75L5 9l-.75-2.25L2 6l2.25-.75L5 3zM19 14l.75 2.25L22 17l-2.25.75L19 20l-.75-2.25L16 17l2.25-.75L19 14z';

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function InternalHelpWidget() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Focus input when panel opens
  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  }, [open]);

  // Scroll to latest message
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const ask = useCallback(
    async (question: string) => {
      if (!question.trim() || loading) return;

      setMessages((prev) => [...prev, { role: 'user', content: question }]);
      setInput('');
      setLoading(true);

      try {
        const res = await fetch('/api/internal-proxy/internal-auth/help/ask', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ question, lang: 'en', context: 'internal' }),
        });
        const data = (await res.json()) as {
          answer: string;
          sources?: Array<{ title: string; subtitle: string }>;
          fallback?: boolean;
        };
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: data.answer,
            sources: data.sources,
            fallback: data.fallback,
          },
        ]);
      } catch {
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: 'Could not get a response. Check your connection and try again.',
            fallback: true,
          },
        ]);
      } finally {
        setLoading(false);
      }
    },
    [loading],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void ask(input);
  };

  return (
    <>
      {/* ------------------------------------------------------------------ */}
      {/* Trigger button — wrench/gear icon                                   */}
      {/* ------------------------------------------------------------------ */}
      <button
        onClick={() => setOpen((v) => !v)}
        aria-label="Ops Assistant"
        title="Ops Assistant"
        className="relative flex shrink-0 items-center justify-center rounded-full p-2 text-amber-500 transition hover:bg-amber-50 hover:text-amber-700 dark:hover:bg-amber-900/20 dark:hover:text-amber-300"
      >
        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
          <path d={SPARKLE_PATH} />
        </svg>
      </button>

      {/* ------------------------------------------------------------------ */}
      {/* Floating panel                                                        */}
      {/* ------------------------------------------------------------------ */}
      {open && (
        <div className="fixed top-16 end-4 z-[100] flex w-[420px] max-w-[calc(100vw-2rem)] flex-col rounded-lg border border-slate-200 bg-white shadow-[0_24px_80px_rgba(15,23,42,0.15)] dark:border-slate-800 dark:bg-slate-950">
          {/* Header */}
          <div className="flex items-center justify-between rounded-t-[28px] border-b border-slate-100 px-5 py-4 dark:border-slate-800">
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Ops Assistant</p>
              <p className="text-xs text-slate-400">Ask operations questions — answers from the internal manual</p>
            </div>
            <div className="flex items-center gap-1">
              {/* Manual link */}
              <Link
                href="/internal/help/manual"
                onClick={() => setOpen(false)}
                title="Open Internal Manual"
                className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-300"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"
                  />
                </svg>
              </Link>
              {/* Close */}
              <button
                onClick={() => setOpen(false)}
                className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex max-h-[calc(100vh-14rem)] min-h-[200px] flex-col gap-3 overflow-y-auto px-4 py-4">
            {messages.length === 0 && (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-slate-400">Frequently asked:</p>
                {OPS_SUGGESTIONS.map((q) => (
                  <button
                    key={q}
                    onClick={() => void ask(q)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-start text-xs text-slate-700 transition hover:border-slate-950 hover:bg-white dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {q}
                  </button>
                ))}
                <Link
                  href="/internal/help/manual"
                  onClick={() => setOpen(false)}
                  className="mt-1 flex items-center gap-1 text-xs text-slate-400 underline underline-offset-2 hover:text-slate-700 dark:hover:text-slate-300"
                >
                  <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                  </svg>
                  Open full operations manual →
                </Link>
              </div>
            )}

            {messages.map((msg, i) => (
              <div
                key={i}
                className={[
                  'flex flex-col gap-1',
                  msg.role === 'user' ? 'items-end' : 'items-start',
                ].join(' ')}
              >
                <div
                  className={[
                    'max-w-[90%] rounded-lg px-3.5 py-2.5 text-sm',
                    msg.role === 'user'
                      ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                      : msg.fallback
                      ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
                      : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200',
                  ].join(' ')}
                >
                  {msg.role === 'assistant'
                    ? renderMarkdown(msg.content)
                    : msg.content}
                </div>

                {/* Source badges */}
                {msg.sources && msg.sources.length > 0 && (
                  <div className="flex flex-wrap gap-1 px-1">
                    {msg.sources.map((src, j) => (
                      <span
                        key={j}
                        title={src.subtitle}
                        className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
                      >
                        {src.title}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}

            {/* Loading indicator */}
            {loading && (
              <div className="flex items-start">
                <div className="flex gap-1 rounded-lg bg-slate-100 px-4 py-3 dark:bg-slate-800">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-slate-400"
                      style={{ animationDelay: `${i * 0.15}s` }}
                    />
                  ))}
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>

          {/* Input */}
          <div className="border-t border-slate-100 px-4 py-3 dark:border-slate-800">
            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask an ops question..."
                disabled={loading}
                className="flex-1 rounded-full border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 outline-none transition focus:border-amber-500 focus:bg-white disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-amber-500"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-600 text-white transition hover:bg-amber-500 disabled:opacity-40"
              >
                {loading ? (
                  <span className="flex gap-0.5">
                    {[0, 1, 2].map((i) => (
                      <span
                        key={i}
                        className="inline-block h-1 w-1 animate-pulse rounded-full bg-white"
                        style={{ animationDelay: `${i * 0.15}s` }}
                      />
                    ))}
                  </span>
                ) : (
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 12L3.269 3.126A59.768 59.768 0 0121.485 12 59.77 59.77 0 013.269 20.876L5.999 12zm0 0h7.5" />
                  </svg>
                )}
              </button>
            </form>

            {/* Clear conversation */}
            {messages.length > 0 && (
              <button
                onClick={() => setMessages([])}
                className="mt-2 w-full text-center text-[10px] text-slate-400 transition hover:text-slate-600 dark:hover:text-slate-300"
              >
                Clear conversation
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
