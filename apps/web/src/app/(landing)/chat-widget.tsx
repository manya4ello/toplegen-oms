'use client';

import { useState, useRef, useCallback, useEffect, useId } from 'react';
import { TurnstileWidget, useTurnstileConfig } from '@/components/turnstile-widget';
import type { LandingDict } from './landing-i18n';

const MAX_CHARS = 300;
const CHAR_THRESH = 100;

interface Props {
  t: LandingDict;
}

export function ChatWidget({ t }: Props) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<{ text: string; role: 'bot' | 'user' }[]>([]);
  const [input, setInput] = useState('');
  const [waiting, setWaiting] = useState(false);
  const [greeted, setGreeted] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const {
    enabled: captchaRequired,
    loading: captchaLoading,
    siteKey: captchaSiteKey,
  } = useTurnstileConfig();
  const msgsRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dialogId = useId();
  const titleId = useId();

  useEffect(() => { if (open) inputRef.current?.focus(); }, [open]);
  const handleClose = () => { setOpen(false); setCaptchaToken(null); launcherRef.current?.focus(); };

  const scrollBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (msgsRef.current) msgsRef.current.scrollTop = msgsRef.current.scrollHeight;
    });
  }, []);

  const handleOpen = () => {
    setOpen(true);
    if (!greeted) {
      setGreeted(true);
      setMessages([{ text: t.chatGreeting, role: 'bot' }]);
    }
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || waiting) return;
    if (captchaLoading || (captchaRequired && !captchaToken)) return;

    setMessages((prev) => [...prev, { text, role: 'user' }]);
    setInput('');
    setWaiting(true);
    scrollBottom();

    try {
      const r = await fetch('/api/proxy/landing/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: text,
          ...(captchaToken ? { captchaToken } : {}),
        }),
      });

      if (r.status === 429) {
        setMessages((prev) => [...prev, { text: t.chatTooMany, role: 'bot' }]);
      } else if (!r.ok) {
        setMessages((prev) => [...prev, { text: t.chatError, role: 'bot' }]);
      } else {
        const d = await r.json();
        const answer = d?.answer || d?.reply || d?.message || d?.text || t.chatError;
        setMessages((prev) => [...prev, { text: answer, role: 'bot' }]);
      }
    } catch {
      setMessages((prev) => [...prev, { text: t.chatError, role: 'bot' }]);
    } finally {
      setWaiting(false);
      scrollBottom();
    }
  };

  const remaining = MAX_CHARS - input.length;

  return (
    <>
      {/* FAB */}
      <button
        ref={launcherRef}
        onClick={() => (open ? handleClose() : handleOpen())}
        aria-label={open ? t.chatClose : t.chatOpen}
        aria-expanded={open}
        aria-controls={dialogId}
        className="fixed bottom-6 end-6 z-[60] flex h-14 w-14 items-center justify-center rounded-full bg-[#2f6bff] text-white shadow-sm transition hover:bg-[#2555cc] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2f6bff] motion-reduce:transition-none"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path
            d="M20 2H4C2.9 2 2 2.9 2 4V22L6 18H20C21.1 18 22 17.1 22 16V4C22 2.9 21.1 2 20 2Z"
            fill="#FFFFFF"
          />
        </svg>
      </button>

      {/* Panel */}
      {open && <div
        id={dialogId}
        role="dialog"
        aria-labelledby={titleId}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); handleClose(); } }}
        className="fixed bottom-[5.25rem] end-6 z-[60] flex w-[360px] max-h-[min(500px,calc(100dvh-6.25rem))] flex-col overflow-hidden rounded-lg border border-slate-300 bg-white text-slate-900 ldark:border-slate-700 ldark:bg-slate-950 ldark:text-slate-50 max-[420px]:w-[calc(100vw-2rem)] max-[420px]:end-4"
      >
        {/* Accent bar */}
        <div className="h-[3px] shrink-0 bg-[#2f6bff]" />

        {/* Header */}
        <div className="flex items-center justify-between gap-2 shrink-0 border-b border-slate-200 px-4 py-3 ldark:border-slate-800">
          <div className="min-w-0">
            <div id={titleId} className="text-[0.95rem] font-bold">{t.chatTitle}</div>
            <div className="text-xs text-slate-600 ldark:text-slate-300">{t.chatSubtitle}</div>
          </div>
          <button
            onClick={handleClose}
            aria-label={t.chatClose}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-slate-700 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f6bff] ldark:text-slate-200 ldark:hover:bg-slate-800"
          >
            &times;
          </button>
        </div>

        {/* Messages */}
        <div
          ref={msgsRef}
          role="log"
          aria-label={t.chatTitle}
          aria-live="polite"
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto bg-slate-50 p-3.5 ldark:bg-slate-900"
        >
          {messages.map((msg, i) => (
            <div
              key={i}
              className={`flex min-w-0 max-w-[88%] text-sm leading-[1.55] [overflow-wrap:anywhere] ${
                msg.role === 'bot' ? 'self-start' : 'self-end'
              }`}
            >
              <div
                className={`rounded-lg px-3.5 py-2.5 ${
                  msg.role === 'bot'
                    ? 'bg-white text-slate-900 ldark:bg-slate-800 ldark:text-slate-50'
                    : 'rounded-br-sm bg-[#2e68f5] font-medium text-white'
                }`}
              >
                {msg.text}
              </div>
            </div>
          ))}
          {waiting && (
            <div role="status" aria-label={t.chatWaiting} className="flex items-center gap-1 self-start rounded-lg bg-white px-3.5 py-2.5 ldark:bg-slate-800">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-1.5 w-1.5 animate-pulse rounded-full bg-slate-600 ldark:bg-slate-300 motion-reduce:animate-none"
                  style={{ animationDelay: `${i * 0.2}s` }}
                />
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-col gap-1 border-t border-slate-200 bg-white px-4 py-3 ldark:border-slate-700 ldark:bg-slate-950">
          {captchaSiteKey ? (
            <TurnstileWidget
              siteKey={captchaSiteKey}
              onVerify={(token) => setCaptchaToken(token)}
              onExpire={() => setCaptchaToken(null)}
            />
          ) : null}
          <div className="flex items-end gap-2">
            <textarea
              ref={inputRef}
              aria-label={t.chatPlaceholder}
              value={input}
              onChange={(e) => setInput(e.target.value.slice(0, MAX_CHARS))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder={t.chatPlaceholder}
              disabled={waiting}
              rows={1}
              className="min-w-0 flex-1 resize-none rounded-lg border border-slate-400 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2f6bff] ldark:border-slate-600 ldark:bg-slate-800 ldark:text-slate-50 ldark:placeholder:text-slate-300 max-h-24 min-h-11"
            />
            <button
              onClick={handleSend}
              aria-label={t.chatSend}
              disabled={waiting || captchaLoading || !input.trim() || (captchaRequired && !captchaToken)}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#2f6bff] hover:bg-[#2555cc] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2f6bff] disabled:cursor-not-allowed disabled:bg-slate-600 ldark:disabled:bg-slate-700"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path
                  d="M14.5 1.5L7 9M14.5 1.5L10 14.5L7 9M14.5 1.5L1.5 5.5L7 9"
                  stroke="#FFFFFF"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
          {remaining <= CHAR_THRESH && (
            <div
              className={`text-end text-xs ${
                remaining <= 20 ? 'text-amber-800 ldark:text-amber-300' : 'text-slate-600 ldark:text-slate-300'
              }`}
            >
              {remaining}/{MAX_CHARS}
            </div>
          )}
        </div>
      </div>}
    </>
  );
}
