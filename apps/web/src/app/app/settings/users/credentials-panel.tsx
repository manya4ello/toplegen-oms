'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { credentialsCopy } from './credentials-copy';

interface PersonalToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
}

interface McpConnection {
  id: string;
  clientName: string;
  scope: string;
  refreshPolicy: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
}

interface CredentialsSummary {
  userId: string;
  personalTokens: PersonalToken[];
  mcpConnections: McpConnection[];
}

type Credential = { id: string; name: string; kind: 'personal-tokens' | 'mcp-connections' };
type Props = { userId: string; userName: string; onClose: () => void };

const button = 'min-h-11 rounded-md border border-border-2 bg-surface px-3 py-2 text-sm font-medium text-text-1 hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-50';
const revokeButton = `${button} border-tone-critical-bd text-tone-critical-fg hover:bg-tone-critical-bg`;

async function readJson<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body?.message === 'string' ? body.message : `HTTP ${response.status}`;
    throw new Error(message);
  }
  if (!body) throw new Error(`HTTP ${response.status}`);
  return body as T;
}

// A new employee always gets fresh state, even if a caller forgets the key.
export function CredentialsPanel(props: Props) {
  return <CredentialsPanelContent key={props.userId} {...props} />;
}

function CredentialsPanelContent({ userId, userName, onClose }: Props) {
  const { locale } = useLocale();
  const copy = credentialsCopy[locale];
  const headingId = useId();
  const [summary, setSummary] = useState<CredentialsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<Credential | null>(null);
  const [error, setError] = useState<{ kind: 'load' | 'revoke'; detail: string } | null>(null);
  const [notice, setNotice] = useState(false);
  const mounted = useRef(false);
  const lifetime = useRef(0);
  const lock = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const revokeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const base = `/api/proxy/users/${encodeURIComponent(userId)}/credentials`;

  async function load(currentLifetime = lifetime.current) {
    const result = await readJson<CredentialsSummary>(await fetch(base, { cache: 'no-store', signal: AbortSignal.timeout(20000) }));
    if (!mounted.current || lifetime.current !== currentLifetime) return;
    if (result.userId !== userId || !Array.isArray(result.personalTokens) || !Array.isArray(result.mcpConnections)) {
      throw new Error(copy.invalidResponse);
    }
    setSummary(result);
  }

  useEffect(() => {
    mounted.current = true;
    const currentLifetime = ++lifetime.current;
    lock.current = true;
    headingRef.current?.focus();
    void load(currentLifetime).catch((err: unknown) => {
      if (mounted.current && lifetime.current === currentLifetime) setError({ kind: 'load', detail: err instanceof Error ? err.message : '' });
    }).finally(() => {
      if (mounted.current && lifetime.current === currentLifetime) { setLoading(false); lock.current = false; }
    });
    return () => { mounted.current = false; lifetime.current++; };
  }, []); // Employee changes remount the content and discard every late response.

  useEffect(() => { if (candidate) cancelRef.current?.focus(); }, [candidate]);

  function cancelConfirmation() {
    setCandidate(null);
    // The initiating action stays mounted while its inline confirmation is open.
    revokeTriggerRef.current?.focus();
  }

  async function refresh() {
    if (lock.current) return;
    lock.current = true;
    setLoading(true);
    setSummary(null);
    setCandidate(null);
    setError(null);
    setNotice(false);
    try { await load(); }
    catch (err: unknown) {
      if (mounted.current) setError({ kind: 'load', detail: err instanceof Error ? err.message : '' });
    } finally {
      if (mounted.current) { setLoading(false); lock.current = false; }
    }
  }

  async function revoke() {
    if (lock.current || !candidate || !summary) return;
    const selected = candidate;
    lock.current = true;
    setRevoking(`${selected.kind}/${selected.id}`);
    setCandidate(null);
    setError(null);
    setNotice(false);
    try {
      const result = await readJson<{ ok: boolean }>(await fetch(`${base}/${selected.kind}/${encodeURIComponent(selected.id)}`, {
        method: 'DELETE', signal: AbortSignal.timeout(20000),
      }));
      if (!mounted.current) return;
      if (result.ok !== true) throw new Error(copy.revokeError);
      setNotice(true);
      setSummary(null);
      setLoading(true);
      try { await load(); }
      catch (err: unknown) {
        if (mounted.current) setError({ kind: 'load', detail: err instanceof Error ? err.message : '' });
      }
    } catch (err: unknown) {
      if (mounted.current) {
        setSummary(null);
        setError({ kind: 'revoke', detail: err instanceof Error ? err.message : '' });
      }
    } finally {
      if (mounted.current) {
        lock.current = false;
        setRevoking(null);
        setLoading(false);
        headingRef.current?.focus();
      }
    }
  }

  function formatDate(value: string) {
    return new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function dates(item: PersonalToken | McpConnection) {
    return <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs text-text-2 sm:grid-cols-2">
      <div><dt className="inline">{copy.created}: </dt><dd className="inline"><bdi>{formatDate(item.createdAt)}</bdi></dd></div>
      <div><dt className="inline">{copy.lastUsed}: </dt><dd className="inline">{item.lastUsedAt ? <bdi>{formatDate(item.lastUsedAt)}</bdi> : copy.neverUsed}</dd></div>
      <div><dt className="inline">{copy.expires}: </dt><dd className="inline"><bdi>{formatDate(item.expiresAt)}</bdi></dd></div>
      {'revokedAt' in item && item.revokedAt && <div><dt className="inline">{copy.revokedAt}: </dt><dd className="inline"><bdi>{formatDate(item.revokedAt)}</bdi></dd></div>}
    </dl>;
  }

  function action(item: Credential) {
    const selected = candidate?.id === item.id && candidate.kind === item.kind;
    return <div className="mt-3">
      <button type="button" className={revokeButton} disabled={loading || revoking !== null} aria-expanded={selected} onClick={event => {
        revokeTriggerRef.current = event.currentTarget;
        setCandidate(item);
        setNotice(false);
      }}>{revoking === `${item.kind}/${item.id}` ? copy.revoking : copy.revoke}</button>
      {selected && <div role="group" aria-label={copy.confirmTitle} className="mt-3 grid gap-3 border-t border-border-1 pt-3">
        <p className="max-w-prose text-sm text-text-1">{copy.confirm.replace(/\{credential\}|\{employee\}/g, placeholder => placeholder === '{credential}' ? item.name : userName)} <span>{copy.identifier}: <bdi className="break-all font-mono">{item.id}</bdi></span></p>
        <div className="flex flex-wrap gap-2">
          <button ref={cancelRef} type="button" className={button} onClick={cancelConfirmation}>{copy.cancel}</button>
          <button type="button" className={revokeButton} disabled={revoking !== null} onClick={() => void revoke()}>{copy.confirmRevoke}</button>
        </div>
      </div>}
    </div>;
  }

  return <section id={`credentials-${userId}`} aria-labelledby={headingId} aria-busy={loading || revoking !== null} dir={locale === 'he' ? 'rtl' : 'ltr'}
    className="mt-4 grid min-w-0 w-full gap-4 border-y border-border-1 py-4 [overflow-wrap:anywhere]"
    onKeyDown={event => { if (event.key === 'Escape' && candidate) { event.preventDefault(); cancelConfirmation(); } }}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 ref={headingRef} id={headingId} tabIndex={-1} className="w-fit rounded-sm font-semibold text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.title}</h3>
        <p className="mt-1 text-sm text-text-2">{copy.employee}: <bdi>{userName}</bdi></p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={button} disabled={loading || revoking !== null} onClick={() => void refresh()}>{copy.refresh}</button>
        <button type="button" className={button} onClick={onClose}>{copy.close}</button>
      </div>
    </div>
    {notice && <p role="status" className="text-sm text-text-1">{copy.revokedNotice}</p>}
    {error && <p role="alert" className="text-sm text-tone-critical-fg">{error.kind === 'load' ? copy.loadError : copy.revokeError} {error.detail}</p>}
    {loading && <div role="status" className="grid gap-2 text-sm text-text-2"><p>{copy.loading}</p><div aria-hidden="true" className="h-8 rounded-md bg-surface-2" /><div aria-hidden="true" className="h-8 rounded-md bg-surface-2" /></div>}
    {summary && <>
      <section aria-label={copy.personalTokens} className="min-w-0">
        <h4 className="text-sm font-semibold text-text-1">{copy.personalTokens} <span className="font-normal text-text-2">({summary.personalTokens.length})</span></h4>
        {summary.personalTokens.length === 0 ? <p className="mt-2 text-sm text-text-2">{copy.noTokens}</p> : <ul className="mt-2 divide-y divide-border-1">
          {summary.personalTokens.map(item => <li key={item.id} className="min-w-0 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><bdi className="text-sm font-medium text-text-1">{item.name}</bdi><span className="text-xs font-medium text-text-2">{item.revokedAt ? copy.revoked : new Date(item.expiresAt).getTime() <= Date.now() ? copy.expired : copy.active}</span></div>
            <p className="mt-1 text-xs text-text-2">{copy.prefix}: <bdi dir="ltr" className="font-mono">{item.prefix}…</bdi></p>
            <p className="mt-1 text-xs text-text-2">{copy.identifier}: <bdi dir="ltr" className="break-all font-mono">{item.id}</bdi></p>
            {dates(item)}
            {!item.revokedAt && action({ id: item.id, name: item.name, kind: 'personal-tokens' })}
          </li>)}
        </ul>}
      </section>
      <section aria-label={copy.connections} className="min-w-0 border-t border-border-1 pt-4">
        <h4 className="text-sm font-semibold text-text-1">{copy.connections} <span className="font-normal text-text-2">({summary.mcpConnections.length})</span></h4>
        {summary.mcpConnections.length === 0 ? <p className="mt-2 text-sm text-text-2">{copy.noConnections}</p> : <ul className="mt-2 divide-y divide-border-1">
          {summary.mcpConnections.map(item => <li key={item.id} className="min-w-0 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><bdi className="text-sm font-medium text-text-1">{item.clientName}</bdi><span className="text-xs font-medium text-text-2">{new Date(item.expiresAt).getTime() <= Date.now() ? copy.expired : copy.active}</span></div>
            <p className="mt-1 text-xs text-text-2">{copy.identifier}: <bdi dir="ltr" className="break-all font-mono">{item.id}</bdi></p>
            <p className="mt-1 text-xs text-text-2">{copy.scope}: <bdi>{item.scope}</bdi></p>
            <p className="mt-1 text-xs text-text-2">{copy.refreshPolicy}: {item.refreshPolicy === 'rotating_v2' ? copy.policyRotating : item.refreshPolicy === 'legacy_stable_v1' ? copy.policyLegacy : copy.policyUnknown}</p>
            {dates(item)}
            {action({ id: item.id, name: item.clientName, kind: 'mcp-connections' })}
          </li>)}
        </ul>}
      </section>
    </>}
  </section>;
}
