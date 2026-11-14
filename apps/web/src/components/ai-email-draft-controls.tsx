'use client';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from './providers';
import { AI_DRAFT_COPY } from './ai-email-draft-copy';
import { parseDraftResult, type DraftSource, type DraftResult } from './ai-email-draft-model';

const FIELD = 'w-full min-w-0 rounded-input border border-border-2 bg-surface px-2 py-2 text-sm text-text-1 focus-visible:outline-accent';
export function AiEmailDraftControls({ source, recipient, senderIdentityId, subject, body, disabled = false, onApply }: {
  source: DraftSource; recipient: string; senderIdentityId: string; subject: string; body: string; disabled?: boolean;
  onApply: (subject: string, body: string) => void;
}) {
  const { locale } = useLocale(); const c = AI_DRAFT_COPY[locale];
  const [lang, setLang] = useState(''); const [intent, setIntent] = useState('reply');
  const [tone, setTone] = useState('neutral'); const [persona, setPersona] = useState(source.entityType === 'claim' ? 'claims' : source.entityType === 'supplier_inquiry' ? 'procurement' : 'sales');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  const [result, setResult] = useState<{ value: DraftResult; version: number } | null>(null);
  const lock = useRef(false); const alive = useRef(true);
  const identity = JSON.stringify({ source, recipient, senderIdentityId, subject, body, lang, intent, tone, persona, disabled });
  const observed = useRef({ identity, version: 0 });
  if (observed.current.identity !== identity) observed.current = { identity, version: observed.current.version + 1 };
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  async function generate() {
    if (lock.current || disabled || !lang || !recipient.trim() || !senderIdentityId) return;
    lock.current = true; setBusy(true); setMessage(''); setResult(null);
    const version = observed.current.version;
    try {
      const response = await fetch('/api/communication/ai-email-draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...source, recipient: recipient.trim(), senderIdentityId, lang, intent, tone, persona }), signal: AbortSignal.timeout(40000) });
      const payload: unknown = await response.json();
      if (!alive.current) return;
      if (!response.ok) {
        const code = payload && typeof payload === 'object' && 'code' in payload ? payload.code : '';
        setMessage(response.status === 401 || response.status === 403 ? c.denied : response.status === 409 ? c.conflict : code === 'AI_DRAFT_PROVIDER_AUTH_FAILED' || code === 'AI_DRAFT_PROVIDER_UNAVAILABLE' ? c.auth : code === 'AI_DRAFT_RATE_LIMITED' ? c.rate : code === 'AI_DRAFT_INVALID_OUTPUT' ? c.malformed : c.unknown);
        return;
      }
      const value = parseDraftResult(payload, source);
      if (!value) { setMessage(c.unknown); return; }
      setResult({ value, version });
      if (observed.current.version !== version) setMessage(c.stale);
    } catch { if (alive.current) setMessage(c.unknown); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  const canApply = result && !disabled && !busy && result.version === observed.current.version;
  return <section className="min-w-0 space-y-3 border-t border-border-1 pt-3" aria-label={c.title}>
    <p className="text-sm font-medium text-text-1">{c.title}</p><p className="text-xs text-text-2">{c.limits}</p>
    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
      <label className="min-w-0 text-sm">{c.language}<select className={FIELD} value={lang} onChange={e => setLang(e.target.value)}><option value="">{c.choose}</option><option value="ru">Русский</option><option value="en">English</option><option value="he">עברית</option></select></label>
      <label className="min-w-0 text-sm">{c.intent}<select className={FIELD} value={intent} onChange={e => setIntent(e.target.value)}>{(['reply','request_information','follow_up','send_document'] as const).map(v => <option key={v} value={v}>{c[v]}</option>)}</select></label>
      <label className="min-w-0 text-sm">{c.tone}<select className={FIELD} value={tone} onChange={e => setTone(e.target.value)}>{(['neutral','friendly','formal'] as const).map(v => <option key={v} value={v}>{c[v]}</option>)}</select></label>
      <label className="min-w-0 text-sm">{c.persona}<select className={FIELD} value={persona} onChange={e => setPersona(e.target.value)}>{(['sales','procurement','claims'] as const).map(v => <option key={v} value={v}>{c[v]}</option>)}</select></label>
    </div>
    <button type="button" className="rounded-input border border-border-2 px-3 py-2 text-sm disabled:opacity-50" disabled={busy || disabled || !lang || !recipient.trim() || !senderIdentityId} onClick={generate}>{busy ? c.busy : c.generate}</button>
    {message ? <p role="alert" className="text-sm text-tone-attention-fg">{message} <a className="underline" href="/app/inbox">{c.inbox}</a></p> : null}
    {result ? <div className="min-w-0 space-y-2" aria-live="polite">
      <p className="text-sm">{c.saved} <a className="underline" href={`/app/inbox?thread=${encodeURIComponent(result.value.threadId)}`}>{c.inbox}</a></p>
      <p className="break-words text-sm font-medium" dir="auto">{result.value.subject}</p><p className="whitespace-pre-wrap break-words text-sm" dir="auto">{result.value.body}</p>
      {result.value.contextTruncated ? <p className="text-sm text-tone-attention-fg">{c.truncated}</p> : null}
      <p className="text-xs text-text-2">{result.value.estimatedCostUsd === null ? c.unknownCost : `${c.cost}: ${result.value.estimatedCostUsd}`}</p>
      {!canApply ? <p className="text-sm text-text-2">{c.stale}</p> : null}
      <button type="button" className="rounded-input bg-accent px-3 py-2 text-sm text-white disabled:opacity-50" disabled={!canApply} onClick={() => { if (canApply && result.version === observed.current.version) { onApply(result.value.subject, result.value.body); setResult(null); } }}>{c.apply}</button>
    </div> : null}
  </section>;
}
