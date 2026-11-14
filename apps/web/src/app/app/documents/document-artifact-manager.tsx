'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import { artifactText } from '@/lib/i18n';
import type { DocumentArtifactKind as Kind, DocumentArtifactState as State, DocumentArtifactPrepared as Prepared, DocumentArtifactRequest as Mutation } from '@/lib/domain';

type Candidate = { id: string; fileName: string; fileSize: number };
export type ArtifactPending = { kind: Kind; id: string; action: 'confirm' | 'unpublish'; body: Mutation; knownRejection?: number };
type Pending = ArtifactPending;
/** A current GET with the same revision cannot prove that an in-flight POST rolled back. */
export function canFinishArtifactRecovery(pending: ArtifactPending, current: State | null, recovered: boolean): boolean {
  if (!recovered || !current) return false;
  if (current.operationId === pending.body.operationId || current.revision > pending.body.expectedRevision) return true;
  return [400, 401, 403, 404, 409, 422].includes(pending.knownRejection ?? 0);
}
type Identity = { id: string; tenantId: string; permissions: string[] };
const base = '/api/proxy/documents/artifacts';
const control = 'w-full min-w-0 rounded-md border border-[var(--border-1)] bg-[var(--bg-surface)] p-2 text-sm text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]';
async function request<T>(url: string, body?: unknown): Promise<T> {
  // Never use apiFetch here: its transport retries can repeat a mutation.
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', signal: AbortSignal.timeout(30000), ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error(String(response.status));
  return response.json() as Promise<T>;
}
export function DocumentArtifactManager() {
  const { locale } = useLocale(); const t = artifactText[locale];
  const [kind, setKind] = useState<Kind>('fiscal_document');
  const [allowed, setAllowed] = useState<Kind[]>([]);
  const [items, setItems] = useState<State[]>([]); const [next, setNext] = useState<string | null>(null);
  const [current, setCurrent] = useState<State | null>(null); const [files, setFiles] = useState<Candidate[]>([]); const [fileNext, setFileNext] = useState<string | null>(null);
  const [fileId, setFileId] = useState(''); const [prepared, setPrepared] = useState<Prepared | null>(null); const [removing, setRemoving] = useState(false);
  const [consent, setConsent] = useState(false); const [pending, setPending] = useState<Pending | null>(null); const [recovered, setRecovered] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<keyof typeof t | null>(null);
  const generation = useRef(0); const lock = useRef(false); const identityKey = useRef<string | null>(null); const mounted = useRef(true);
  const reviewRef = useRef<HTMLDivElement>(null);
  const url = (k: Kind, id: string) => `${base}/${k}/${encodeURIComponent(id)}`;
  function clearDetails() { setCurrent(null); setFiles([]); setFileNext(null); setPrepared(null); setRemoving(false); setConsent(false); setFileId(''); }
  function failure(e: unknown) {
    const status = e instanceof Error ? e.message : '';
    if (['401', '403', '404', 'identity'].includes(status)) { clearDetails(); setItems([]); setError('denied'); }
    else { setPrepared(null); setRemoving(false); setConsent(false); setError(status === '409' ? 'stale' : status === 'storage' ? 'storage' : 'failed'); }
  }
  async function identify() {
    const { user } = await request<{ user: Identity }>('/api/proxy/auth/me');
    if (!user?.id || !user.tenantId) throw new Error('identity');
    const key = `document-artifact:${user.tenantId}:${user.id}`;
    if (identityKey.current && identityKey.current !== key) throw new Error('identity');
    identityKey.current = key;
    const permissions = user.permissions ?? [];
    const kinds: Kind[] = [];
    if (permissions.includes('balances.write')) kinds.push('fiscal_document');
    if (permissions.includes('sales_order.read') && permissions.includes('sales_order.manage')) kinds.push('linked_document');
    return kinds;
  }
  async function run(work: (version: number) => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null); const version = ++generation.current;
    try { await work(version); } catch (e) { if (mounted.current && generation.current === version) failure(e); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  async function list(k: Kind, after?: string) {
    const result = await request<{ items: State[]; nextCursor: string | null }>(`${base}/${k}${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    if (!mounted.current) return;
    setKind(k); setItems(result.items); setNext(result.nextCursor); clearDetails();
  }
  async function lookup(saved: Pending) {
    setRecovered(false);
    await identify();
    const state = await request<State>(`${url(saved.kind, saved.id)}?operationId=${encodeURIComponent(saved.body.operationId)}`);
    if (!mounted.current) return;
    setCurrent(state); setKind(saved.kind); setRecovered(true); setConsent(false);
  }
  useEffect(() => {
    mounted.current = true;
    void run(async () => {
      const kinds = await identify(); if (!mounted.current) return; setAllowed(kinds);
      if (!kinds.length) throw new Error('403');
      const raw = sessionStorage.getItem(identityKey.current!);
      if (raw) {
        const saved = JSON.parse(raw) as Pending;
        if (!['fiscal_document', 'linked_document'].includes(saved.kind) || !saved.id || !saved.body?.operationId || !['confirm', 'unpublish'].includes(saved.action)) throw new Error('storage');
        setPending(saved); await lookup(saved);
      } else await list(kinds[0]!);
    });
    return () => { mounted.current = false; generation.current++; };
    // Restore only under the current authenticated tenant and employee.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function select(id: string) {
    clearDetails();
    if (!id) return;
    await run(async version => {
      await identify();
      const [state, candidates] = await Promise.all([request<State>(url(kind, id)), request<{ items: Candidate[]; nextCursor: string | null }>(`${url(kind, id)}/candidates`)]);
      if (mounted.current && generation.current === version) { setCurrent(state); setFiles(candidates.items); setFileNext(candidates.nextCursor); }
    });
  }
  async function post(saved: Pending) {
    saved = { ...saved, knownRejection: undefined };
    // Persist the exact UUID and request BEFORE the only write attempt.
    try { sessionStorage.setItem(identityKey.current!, JSON.stringify(saved)); } catch { setError('storage'); return; }
    setPending(saved); setRecovered(false); setConsent(false);
    try {
      const state = await request<State>(`${url(saved.kind, saved.id)}/${saved.action}`, saved.body);
      if (mounted.current) { setCurrent(state); setRecovered(true); setPrepared(null); setRemoving(false); }
    } catch (e) {
      // A failed transport does not establish whether the mutation committed.
      setError('unknown');
      const status = e instanceof Error ? Number(e.message) : NaN;
      if ([400, 401, 403, 404, 409, 422].includes(status)) {
        saved = { ...saved, knownRejection: status };
        try { sessionStorage.setItem(identityKey.current!, JSON.stringify(saved)); } catch { /* Preserve the conservative persisted unknown state. */ }
        setPending(saved);
      }
      try { await lookup(saved); } catch (readError) { failure(readError); }
      if (e instanceof Error && e.message === '409') setError('stale');
    }
  }
  async function confirm() {
    if (!current || !consent) return;
    await run(async () => {
      await identify();
      const body: Mutation = { ...(removing ? { expectedRevision: current.revision, sourceUpdatedAt: current.source.updatedAt, sourceFingerprint: current.source.fingerprint } : prepared!.confirmation), operationId: crypto.randomUUID(), confirmed: true };
      await post({ kind, id: current.source.id, action: removing ? 'unpublish' : 'confirm', body });
    });
  }
  const stateLabel = current?.state === 'check_on_download' ? t.available : current?.state === 'unavailable' ? t.unavailable : t.unpublished;
  const sameOperation = !!pending && current?.operationId === pending.body.operationId;
  const canFinish = !!pending && canFinishArtifactRecovery(pending, current, recovered);
  const appliedCurrent = sameOperation && (pending?.action === 'unpublish' ? current?.attachmentId === null : current?.state === 'check_on_download' && current?.attachmentId === pending?.body.attachmentId);
  return <section aria-labelledby="artifact-title" dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-w-0 rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] p-4 text-[var(--text-1)]">
    <h2 id="artifact-title" className="text-lg font-semibold">{t.title}</h2>
    <p className="mt-2 max-w-prose text-sm text-[var(--text-2)]">{t.intro}</p>
    {error && <p role="alert" className="mt-3 text-sm">{t[error]}</p>}
    {busy && <p role="status" className="mt-2 text-sm">{t.busy}</p>}
    {!pending && <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">{t.choose}<select className={control} aria-label={t.choose} value={kind} disabled={busy || !allowed.length} onChange={e => { const selectedKind = e.target.value as Kind; void run(async () => { await identify(); await list(selectedKind); }); }}>{allowed.map(k => <option key={k} value={k}>{k === 'fiscal_document' ? t.fiscal : t.linked}</option>)}</select></label>
      <label className="grid gap-1 text-sm">{t.choose}<select className={control} data-testid="artifact-source" value={current?.source.id ?? ''} disabled={busy} onChange={e => void select(e.target.value)}><option value="">—</option>{items.map(item => <option key={item.source.id} value={item.source.id}>{item.source.documentNo} · {item.source.companyName} · {item.source.title}</option>)}</select></label>
      {!items.length && !busy && <p className="text-sm">{t.empty}</p>}
      <div className="flex flex-wrap gap-2"><Button disabled={busy || !allowed.length} onClick={() => void run(async () => { await identify(); await list(kind); })}>{t.refresh}</Button>{next && <Button disabled={busy} onClick={() => void run(async () => { await identify(); await list(kind, next); })}>{t.more}</Button>}</div>
    </div>}
    {current && <div className="mt-4 grid min-w-0 gap-3 text-sm" data-testid="artifact-detail">
      <dl className="grid min-w-0 gap-1 break-words">
        <dt className="font-semibold">{current.source.documentNo} · {current.source.title}</dt><dd>{current.source.documentType}</dd>
        <dt>{t.recipient}</dt><dd>{current.source.companyName} <span className="break-all">({current.source.companyId})</span></dd>
        {current.source.provider && <><dt>{t.reference}</dt><dd>{current.source.provider} · {current.source.externalId}</dd></>}
        {current.source.totalAmount !== null && <dd>{current.source.totalAmount} {current.source.currencyCode}</dd>}
        <dt>{t.current}</dt><dd>{stateLabel} · {t.revision} {current.revision}{current.attachmentId && <> · <span className="break-all">{files.find(file => file.id === current.attachmentId)?.fileName} {current.attachmentId}</span></>}</dd>
      </dl>
      <Link className="break-all underline focus-visible:outline-2" href={`/app/${current.source.parentType === 'company' ? 'companies' : 'sales-orders'}/${current.source.parentId}${current.source.parentType === 'company' ? '?tab=files' : ''}`}>{t.parent} · {current.source.parentId}</Link>
      {!pending && <>
        <label className="grid gap-1">{t.file}<select className={control} data-testid="artifact-file" value={fileId} disabled={busy} onChange={e => { setFileId(e.target.value); setPrepared(null); setRemoving(false); setConsent(false); }}><option value="">—</option>{files.map(file => <option key={file.id} value={file.id}>{file.fileName} · {file.fileSize} B · {file.id}</option>)}</select></label>
        {!files.length && <p>{t.noFiles}</p>}
        {fileNext && <Button disabled={busy} onClick={() => void run(async () => { const result = await request<{ items: Candidate[]; nextCursor: string | null }>(`${url(kind, current.source.id)}/candidates?after=${encodeURIComponent(fileNext)}`); setFiles(old => [...old, ...result.items]); setFileNext(result.nextCursor); })}>{t.more}</Button>}
        <div className="flex flex-wrap gap-2"><Button disabled={busy || !fileId} onClick={() => void run(async () => { await identify(); const result = await request<Prepared>(`${url(kind, current.source.id)}/prepare`, { attachmentId: fileId }); setCurrent(result); setPrepared(result); setRemoving(false); setConsent(false); setTimeout(() => reviewRef.current?.focus(), 0); })}>{t.prepare}</Button>
        {current.attachmentId && <Button disabled={busy} onClick={() => void run(async () => { await identify(); const fresh = await request<State>(url(kind, current.source.id)); setCurrent(fresh); setPrepared(null); setRemoving(true); setConsent(false); setTimeout(() => reviewRef.current?.focus(), 0); })}>{t.reviewUnpublish}</Button>}</div>
        {(prepared || removing) && <div ref={reviewRef} tabIndex={-1} className="grid gap-3 border-t border-[var(--border-1)] pt-3 focus-visible:outline-2" data-testid="artifact-review">
          <p className="font-semibold">{removing ? t.remove : `${prepared!.file.fileName} · ${prepared!.file.size} B`}</p><p>{t.provenance}</p>
          <label className="flex items-start gap-2"><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} />{t.consent}</label>
          <div className="flex flex-wrap gap-2"><Button variant="primary" destructive={removing} disabled={busy || !consent} onClick={() => void confirm()}>{removing ? t.unpublish : current.attachmentId ? t.replace : t.publish}</Button><Button disabled={busy} onClick={() => { setPrepared(null); setRemoving(false); setConsent(false); }}>{t.cancel}</Button></div>
        </div>}
      </>}
    </div>}
    {pending && <div className="mt-4 grid gap-3 text-sm" role="status"><p>{recovered && appliedCurrent ? t.applied : canFinish ? t.superseded : t.unknown}</p><div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => void run(async () => lookup(pending))}>{t.recover}</Button>
      {recovered && current && !sameOperation && current.revision === pending.body.expectedRevision && current.source.fingerprint === pending.body.sourceFingerprint && current.source.updatedAt === pending.body.sourceUpdatedAt && <Button disabled={busy} onClick={() => void run(async () => { await identify(); await post(pending); })}>{t.retry}</Button>}
      <Button disabled={busy || !canFinish} onClick={() => void run(async () => { if (!canFinish) return; sessionStorage.removeItem(identityKey.current!); setPending(null); setRecovered(false); setPrepared(null); setRemoving(false); await list(kind); })}>{t.discard}</Button>
    </div></div>}
  </section>;
}






