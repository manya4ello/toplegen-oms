'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '@/components/providers';
import { identityCopy } from '../app/settings/users/identity-copy';

export default function ConfirmEmailPage() {
  const { locale } = useLocale(); const copy = identityCopy[locale];
  const token = useRef(''); const initialized = useRef(false); const inFlight = useRef(false);
  const [state, setState] = useState<'loading' | 'ready' | 'busy' | 'done' | 'invalid' | 'unknown'>('loading');
  const [ack, setAck] = useState(false);
  useEffect(() => {
    if (initialized.current) return; initialized.current = true;
    token.current = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
    window.history.replaceState(null, '', window.location.pathname);
    setState(/^[a-f0-9]{64}$/.test(token.current) ? 'ready' : 'invalid');
  }, []);
  async function confirm() {
    if (!ack || inFlight.current || !['ready', 'unknown'].includes(state)) return;
    inFlight.current = true; setState('busy'); setAck(false);
    try {
      const response = await fetch('/api/auth/identity/confirm-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token.current, confirmed: true }), signal: AbortSignal.timeout(35000) });
      const body = await response.json();
      if (response.ok && body.status === 'confirmed') { token.current = ''; setState('done'); }
      else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) { token.current = ''; setState('invalid'); }
      else setState('unknown');
    } catch { setState('unknown'); } finally { inFlight.current = false; }
  }
  return <main lang={locale} dir={locale === 'he' ? 'rtl' : 'ltr'} className="flex min-h-dvh items-center justify-center bg-surface px-4 py-8 text-text-1">
    <section aria-labelledby="identity-confirm-heading" className="grid w-full max-w-md gap-4 rounded-md border border-border-1 p-5">
      <h1 id="identity-confirm-heading" className="text-2xl font-semibold">{copy.confirmTitle}</h1>
      <p className="text-sm text-text-2">{copy.confirmHint}</p>
      <p role="status">{state === 'done' ? copy.confirmed : state === 'invalid' ? copy.invalid : state === 'unknown' ? copy.confirmUnknown : ['loading', 'busy'].includes(state) ? copy.loading : ''}</p>
      {['ready', 'unknown'].includes(state) && <><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />{copy.ack}</label><button type="button" disabled={!ack} onClick={confirm} className="min-h-11 rounded-md border border-border-1 px-4 font-medium hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 disabled:opacity-50">{state === 'unknown' ? copy.retry : copy.submit}</button></>}
      <Link href="/login" className="inline-flex min-h-11 items-center underline focus-visible:outline focus-visible:outline-2">{copy.back}</Link>
    </section>
  </main>;
}
