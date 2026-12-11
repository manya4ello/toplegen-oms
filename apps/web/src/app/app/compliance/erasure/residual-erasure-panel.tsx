'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale } from '@/components/providers';
import { SourceRecordPicker } from '@/components/source-record-picker';
import { Button } from '@/components/button';
import { familyLabels, fieldLabels, reasonLabels, residualCopy, adapterLabels, modernFamilies, extraCopy, effectLabels, fileStoreLabels } from './residual-erasure-copy';

type Mode = 'data' | 'files';
type Kind = keyof typeof adapterLabels;
type Field = { field: string; value: string | null; sourceDigest: string };
type Range = { start: number; end: number };
type Choice = { mode: 'none' | 'whole' | 'spans'; spans: Range[] };
type FieldSelection = { field: string; sourceDigest: string; wholeField?: true; spans?: Range[] };
type Target = { family?: string; id?: string; portalUserId?: string; membershipId?: string; contactId?: string; subjectConfirmed: true; notEvidence?: true; effect?: string; sourceDigest?: string; privateCaches?: Array<{ id: string; sourceDigest: string; notEvidence: true }>; fields?: FieldSelection[] };
type Selection = { kind?: string; idempotencyKey: string; targets?: Target[]; files?: Array<{ store: string; id: string; subjectConfirmed: true; notEvidence: true }> };
type Effects = Record<string, unknown> | string[];
type Operation = { operationId: string; state: string; previewDigest: string; expiresAt: string; results: Array<{ id?: string; portalUserId?: string; membershipId?: string; family?: string; store?: string; fields?: string[]; effect?: string; effects?: Effects; state?: string; outcome?: string; reason?: string }>; changes?: Array<{ id: string; fields: Array<{ field: string; maskedValue: string | null }> }> };
type Review = { fields?: Field[]; reason?: string | null; sourceDigest?: string; privateCaches?: Array<{ id: string; sourceDigest: string; reason: string | null }> };
type Pointer = { actorId: string; jobId: string; mode: Mode; selection: Selection; operationId?: string; confirmAttempted?: boolean };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const inputClass = 'w-full min-w-0 rounded-[var(--r-3)] border border-[var(--border-2)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]';
const buttonStyle = { whiteSpace: 'normal', height: 'auto', minHeight: 'var(--row-compact)', maxWidth: '100%' } as const;
export function codePointRange(value: string, start: number, end: number): Range { return { start: Array.from(value.slice(0, start)).length, end: Array.from(value.slice(0, end)).length }; }
export function appendRange(existing: Range[], range: Range): Range[] {
  if (range.end <= range.start || existing.some(item => range.start < item.end && range.end > item.start)) return existing;
  return [...existing, range].sort((a, b) => a.start - b.start);
}
export function blocksResidualReview(kind: Kind, reason?: string | null): boolean {
  return Boolean(reason) && !(kind === 'portal_subject/v1' && reason === 'shared_global_identity_preserved');
}
function reviewBody(target: Target, kind?: string) {
  return kind === 'portal_subject/v1' ? { kind, portalUserId: target.portalUserId, membershipId: target.membershipId }
    : { ...(kind ? { kind } : {}), family: target.family, id: target.id, ...(kind === 'current_text/v1' ? { subjectConfirmed: true } : {}), ...(target.contactId ? { contactId: target.contactId } : {}) };
}
function maskedField(value: string | null, field: FieldSelection, target: Target, kind?: string) {
  if (!field.wholeField) {
    const chars = Array.from(value ?? '');
    for (const span of [...(field.spans ?? [])].reverse()) chars.splice(span.start, span.end - span.start, '[Erased]');
    return chars.join('');
  }
  // Mirror the closed adapters' nullable fields, only after matching the source digest.
  const nullable = kind === 'staff_contact/v1' || kind === 'messenger_subject/v1' ? true
    : target.family === 'support_ticket_messages' ? false
    : target.family === 'support_tickets' ? ['description', 'assignedToName'].includes(field.field)
    : target.family === 'tasks' ? !['title', 'nextAction', 'waitingReason', 'waitingPartyName'].includes(field.field)
    : !['title', 'createdBy', 'bodyText', 'question', 'answer'].includes(field.field);
  return nullable ? null : '[Erased]';
}
export function ResidualErasurePanel({ jobId, actorId, initialTarget }: { jobId: string; actorId: string; initialTarget?: { kind: string; family: string; id: string; membershipId?: string } }) {
  const { locale } = useLocale(), lang = locale === 'ru' || locale === 'he' ? locale : 'en', t = residualCopy[lang], x = extraCopy[lang], li = lang === 'en' ? 0 : lang === 'ru' ? 1 : 2;
  const [open, setOpen] = useState(false), [mode, setMode] = useState<Mode>('data'), [kind, setKind] = useState<Kind>('legacy');
  const [family, setFamily] = useState('crm_activities'), [store, setStore] = useState('crm_activity_attachments'), [effect, setEffect] = useState('field-redaction');
  const [id, setId] = useState(''), [contactId, setContactId] = useState(''), [membershipId, setMembershipId] = useState('');
  const [pickedName, setPickedName] = useState<{ value: string; label: string } | null>(null);
  const [candidateIds, setCandidateIds] = useState<string[] | null>(null), [cursor, setCursor] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState<Review | null>(null), [choices, setChoices] = useState<Record<string, Choice>>({}), [cacheIds, setCacheIds] = useState<string[]>([]);
  const [highlight, setHighlight] = useState<Record<string, Range>>({});
  const [subject, setSubject] = useState(false), [evidence, setEvidence] = useState(false), [ack, setAck] = useState(false);
  const [operation, setOperation] = useState<Operation | null>(null), [pointer, setPointer] = useState<Pointer | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [unknown, setUnknown] = useState(false), [denied, setDenied] = useState(false);
  const generation = useRef(0), busyRef = useRef(false);
  const storageKey = `pii-residual:${actorId}:${jobId}${initialTarget ? `:retention:${initialTarget.family}:${initialTarget.id}:${initialTarget.membershipId ?? ''}` : ''}`, base = `/api/compliance/erasure/${jobId}/residual`;
  const fields = reviewed?.fields ?? [], reason = reviewed?.reason;
  const blockedReview = blocksResidualReview(kind, reason);
  const label = (name: string) => fieldLabels[name]?.[li] ?? name;
  const reasonLabel = (value: string) => reasonLabels[value]?.[li] ?? `${t.protected} (${value})`;
  const resultLabels: Record<string, string> = { selected: t.selected, preserved: t.preserved, erased: t.erased, deleted: t.deleted, metadata_deleted: x.metadataDeleted, pending: t.pending, preview: t.previewState, completed_with_exceptions: t.done, files_pending: t.filesPending };
  const resultLabel = (value: string) => resultLabels[value] ?? t.protected;
  function clearReview() { generation.current++; setReviewed(null); setChoices({}); setCacheIds([]); setHighlight({}); setSubject(false); setEvidence(false); setAck(false); }
  function clearForm() { clearReview(); setPickedName(null); setId(''); setContactId(''); setMembershipId(''); setCandidateIds(null); setCursor(null); }
  const save = (value: Pointer) => { sessionStorage.setItem(storageKey, JSON.stringify(value)); setPointer(value); };
  async function request<T>(route: string, body?: unknown, current = generation.current): Promise<T> {
    const response = await fetch(`${base}/${route}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', credentials: 'include', signal: AbortSignal.timeout(40000) });
    if (current !== generation.current) throw new Error(t.conflict);
    if (!response.ok) {
      if ([401, 403, 404].includes(response.status)) { setDenied(true); clearReview(); setOperation(null); setCandidateIds(null); throw new Error(t.denied); }
      throw Object.assign(new Error(response.status === 409 || response.status === 400 ? t.conflict : t.failed), { status: response.status });
    }
    const result = await response.json() as T;
    if (current !== generation.current) throw new Error(t.conflict);
    return result;
  }
  async function action(work: () => Promise<void>) {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : t.failed); }
    finally { busyRef.current = false; setBusy(false); }
  }
  const receiptPath = (p: Pointer) => `${p.mode === 'files' ? 'files/' : ''}operations/${p.operationId}`;
  async function refresh(p = pointer) {
    if (!p?.operationId) return;
    const result = await request<Operation>(receiptPath(p)); setOperation(result); setAck(false); setUnknown(false);
    if (result.state === 'completed_with_exceptions') { sessionStorage.removeItem(storageKey); setPointer(p); }
  }
  useEffect(() => {
    generation.current++; setId(''); setContactId(''); setMembershipId(''); setChoices({}); setHighlight({}); setSubject(false); setEvidence(false); setAck(false); setReviewed(null); setCacheIds([]);
    setKind('legacy'); setEffect('field-redaction'); setFamily('crm_activities'); setMode('data'); setStore('crm_activity_attachments');
    setCandidateIds(null); setCursor(null); setError(null); setOperation(null); setPointer(null); setOpen(false); setDenied(false); setUnknown(false);
    if (initialTarget && uuid.test(initialTarget.id)) {
      setId(initialTarget.id); setOpen(true);
      if (initialTarget.kind === 'portal_subject/v1' && initialTarget.membershipId && uuid.test(initialTarget.membershipId)) setMembershipId(initialTarget.membershipId);
      if (initialTarget.kind === 'local_files/v2') { setMode('files'); setStore(initialTarget.family); }
      else if (initialTarget.kind in adapterLabels) { setKind(initialTarget.kind as Kind); setFamily(initialTarget.family); }
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Pointer | null;
      if (saved?.actorId === actorId && saved.jobId === jobId && ['data', 'files'].includes(saved.mode) && saved.selection?.idempotencyKey) { setPointer(saved); setMode(saved.mode); setUnknown(Boolean(saved.confirmAttempted)); }
    } catch { /* No destructive request can start unless save succeeds. */ }
    return () => { generation.current++; };
  }, [storageKey, actorId, jobId, initialTarget]);
  async function loadCandidates(next = false) {
    const after = next ? cursor : null;
    clearForm(); const current = generation.current;
    try {
      const route = mode === 'files' ? `files/candidates/${store}` : `candidates/${family}`;
      const data = await request<{ items: Array<{ id: string }>; nextCursor: string | null }>(`${route}${after ? `?cursor=${after}` : ''}`, undefined, current);
      setCandidateIds(data.items.map(item => item.id)); setCursor(data.nextCursor);
    } catch (error) {
      if (current !== generation.current && !(error instanceof Error && error.message === t.denied)) return;
      setCursor(null); throw new Error(error instanceof Error && error.message === t.denied ? t.denied : t.pageFailed);
    }
  }
  async function review() {
    const assertion = subject; clearReview(); setSubject(assertion);
    const result = await request<Review>('review', reviewBody({ family, id, portalUserId: id, membershipId, subjectConfirmed: true, ...(family === 'sales_rfqs' && contactId ? { contactId } : {}) }, kind === 'legacy' ? undefined : kind));
    setReviewed(result);
  }
  function selection(): Selection {
    if (!uuid.test(id) || !subject || !evidence) throw new Error(t.invalid);
    const idempotencyKey = crypto.randomUUID();
    if (mode === 'files') return { kind: 'local_files/v2', idempotencyKey, files: [{ store: store === 'draft_attachments' ? 'attachments' : store, id, subjectConfirmed: true, notEvidence: true }] };
    if (kind === 'portal_subject/v1') {
      if (!reviewed?.sourceDigest || !uuid.test(membershipId)) throw new Error(t.invalid);
      return { kind, idempotencyKey, targets: [{ portalUserId: id, membershipId, subjectConfirmed: true, sourceDigest: reviewed.sourceDigest }] };
    }
    const selected = fields.flatMap(field => {
      const choice = choices[field.field];
      if (!choice || choice.mode === 'none' || (choice.mode === 'spans' && !choice.spans.length)) return [];
      return [{ field: field.field, sourceDigest: field.sourceDigest, ...(choice.mode === 'whole' ? { wholeField: true as const } : { spans: choice.spans }) }];
    });
    const target: Target = { family, id, subjectConfirmed: true, notEvidence: true, fields: selected, ...(family === 'sales_rfqs' && contactId ? { contactId } : {}) };
    if (kind !== 'legacy') target.effect = family === 'user_saved_views' ? 'private-view-deletion' : effect;
    if (kind === 'messenger_subject/v1' || target.effect === 'identity-erasure' || target.effect === 'private-view-deletion') {
      if (!reviewed?.sourceDigest) throw new Error(t.invalid);
      target.sourceDigest = reviewed.sourceDigest;
      if (target.effect !== 'field-redaction') target.fields = [];
      if (kind === 'messenger_subject/v1') delete target.notEvidence;
      if (kind === 'staff_contact/v1') target.privateCaches = (reviewed.privateCaches ?? []).filter(c => cacheIds.includes(c.id)).map(c => ({ id: c.id, sourceDigest: c.sourceDigest, notEvidence: true }));
    }
    if (target.effect !== 'identity-erasure' && target.effect !== 'private-view-deletion' && !selected.length) throw new Error(t.invalid);
    return { ...(kind === 'legacy' ? {} : { kind }), idempotencyKey, targets: [target] };
  }
  async function preview(recover?: Pointer) {
    const p = recover ?? { actorId, jobId, mode, selection: selection() };
    try { save(p); } catch { throw new Error(t.storage); }
    const result = await request<Operation>(`${p.mode === 'files' ? 'files/' : ''}preview`, p.selection);
    save({ ...p, operationId: result.operationId }); setMode(p.mode); setOperation(result); setAck(false); setUnknown(false); setReviewed(null); setChoices({}); setHighlight({});
    if (!result.changes && p.selection.targets?.some(target => target.fields?.length)) await restoreMaskedPreview({ ...p, operationId: result.operationId }, result);
  }
  async function confirm() {
    if (!pointer || !operation || !ack || unknown || denied) return;
    const p = { ...pointer, confirmAttempted: true }; save(p); setUnknown(true); setAck(false);
    try {
      const result = await request<Operation>(`${receiptPath(p)}/confirm`, { previewDigest: operation.previewDigest });
      setOperation(result); setUnknown(false); setAck(false);
      if (result.state === 'completed_with_exceptions') sessionStorage.removeItem(storageKey);
    } catch (error) {
      if ([400, 409].includes((error as { status?: number }).status ?? 0)) { save({ ...p, confirmAttempted: false }); setUnknown(false); }
      throw error;
    } finally { setReviewed(null); }
  }
  async function restoreMaskedPreview(p = pointer, op = operation) {
    if (!p?.selection.targets || !op || op.state !== 'preview') return;
    const changes: NonNullable<Operation['changes']> = [];
    for (const target of p.selection.targets) {
      if (!target.fields?.length) continue;
      const result = await request<Review>('review', reviewBody(target, p.selection.kind));
      if (result.reason) throw new Error(t.conflict);
      changes.push({ id: target.id!, fields: target.fields.map(selected => {
        const field = result.fields?.find(item => item.field === selected.field);
        if (!field || field.sourceDigest !== selected.sourceDigest) throw new Error(t.conflict);
        return { field: selected.field, maskedValue: maskedField(field.value, selected, target, p.selection.kind) };
      }) });
    }
    setOperation({ ...op, changes }); setAck(false);
  }
  function reset() {
    if (unknown || (pointer?.confirmAttempted && operation?.state !== 'completed_with_exceptions')) return;
    sessionStorage.removeItem(storageKey); setPointer(null); setOperation(null); clearForm(); setError(null);
  }
  const locked = busy || denied || !!operation || !!pointer;
  const requiresMasked = pointer?.selection.targets?.some(target => (target.fields?.length ?? 0) > 0);
  const canConfirm = operation?.state === 'preview' && (mode === 'files' || !requiresMasked || !!operation.changes) && !denied && !unknown;
  const reviewInvalid = !uuid.test(id) || (kind === 'legacy' && family === 'sales_rfqs' && !uuid.test(contactId)) || (kind !== 'legacy' && !subject) || (kind === 'portal_subject/v1' && !uuid.test(membershipId));
  return <section data-erasure-job={jobId} className="mt-4 min-w-0 border-t border-[var(--border-1)] pt-4 text-[var(--text-1)]" dir={lang === 'he' ? 'rtl' : 'ltr'} aria-label={t.title}>
    <Button style={buttonStyle} type="button" disabled={busy} aria-expanded={open} onClick={() => { if (open) { clearReview(); setOperation(null); } setOpen(!open); }}>{open ? t.close : t.open}</Button>
    {open && <div className="mt-4 grid min-w-0 grid-cols-1 gap-4 break-words">
      <h3 className="text-base font-semibold">{t.title}</h3><p className="max-w-prose text-sm text-[var(--text-2)]">{t.intro}</p>
      {error && <p role="alert" className="text-sm">{error}</p>}{busy && <p role="status" className="text-sm">{t.busy}</p>}{unknown && <p role="status" className="text-sm">{t.unknown}</p>}
      <p className="max-w-prose text-sm text-[var(--text-2)]">{x.coverage}</p>
      {pointer && !operation && <Button style={buttonStyle} type="button" disabled={busy || denied} onClick={() => void action(() => pointer.operationId ? refresh() : preview(pointer))}>{pointer.operationId ? t.refresh : t.restore}</Button>}
      {pointer && !operation && !pointer.confirmAttempted && <Button style={buttonStyle} type="button" disabled={busy} onClick={reset}>{t.reset}</Button>}
      {!operation && !pointer && !denied && <>
        <div className="flex flex-wrap gap-2">{(['data', 'files'] as const).map(value => <Button key={value} style={buttonStyle} type="button" disabled={locked} aria-pressed={mode === value} onClick={() => { setMode(value); clearForm(); }}>{value === 'data' ? t.data : t.files}</Button>)}</div>
        <label className="grid gap-1 text-sm">{mode === 'data' ? t.family : t.fileStore}<select className={inputClass} disabled={locked} value={mode === 'data' ? family : store} onChange={event => { if (mode === 'data') { setFamily(event.target.value); setEffect(kind === 'messenger_subject/v1' || kind === 'portal_subject/v1' ? 'identity-erasure' : 'field-redaction'); } else setStore(event.target.value); clearForm(); }}>
          {Object.entries(mode === 'files' ? fileStoreLabels : kind === 'legacy' ? familyLabels : modernFamilies[kind]).map(([value, names]) => <option key={value} value={value}>{names[li]}</option>)}
        </select></label>
        {mode === 'data' && <label className="grid gap-1 text-sm">{x.adapter}<select className={inputClass} value={kind} disabled={locked} onChange={event => { const next = event.target.value as Kind; setKind(next); setFamily(next === 'legacy' ? 'crm_activities' : Object.keys(modernFamilies[next])[0]!); setEffect(next === 'portal_subject/v1' || next === 'messenger_subject/v1' ? 'identity-erasure' : 'field-redaction'); clearForm(); }}>{Object.entries(adapterLabels).map(([value, names]) => <option key={value} value={value}>{names[li]}</option>)}</select></label>}
        {(mode === 'files' || kind === 'legacy') && <div className="flex flex-wrap gap-2"><Button style={buttonStyle} type="button" disabled={locked} onClick={() => void action(() => loadCandidates())}>{t.candidates}</Button>{cursor && <Button style={buttonStyle} type="button" disabled={locked} onClick={() => void action(() => loadCandidates(true))}>{t.more}</Button>}</div>}
        {candidateIds && <div className="grid min-w-0 gap-1">{!candidateIds.length && <p className="text-sm">{t.empty}</p>}{candidateIds.map(candidate => <button key={candidate} type="button" disabled={locked} className="break-all text-start text-sm underline focus-visible:outline-2 focus-visible:outline-[var(--accent)]" onClick={() => { clearReview(); setId(candidate); setContactId(''); setMembershipId(''); }}><bdi>{candidate}</bdi></button>)}<p className="text-sm text-[var(--text-2)]">{t.unassessed}</p></div>}
        {mode === 'data' && (kind === 'staff_contact/v1' || kind === 'portal_subject/v1') && <SourceRecordPicker
          key={family} inputId={`erasure-${jobId}-subject`} label={modernFamilies[kind][family]?.[li] ?? t.subject}
          locale={lang} disabled={locked} endpoint={`${base}/subject-options/${family}`} value={id} selectedOption={pickedName?.value === id ? pickedName : { value: id, label: id }}
          onChange={(value, label, key) => { clearReview(); setPickedName({ value, label }); setId(value); setMembershipId(kind === 'portal_subject/v1' ? key || '' : ''); }} />}
        {mode === 'data' && family === 'sales_rfqs' && uuid.test(id) && <SourceRecordPicker
          key={id} inputId={`erasure-${jobId}-contact`} label={modernFamilies['staff_contact/v1'].crm_contacts![li]!}
          locale={lang} disabled={locked} endpoint={`${base}/subject-options/crm_contacts?rfqId=${encodeURIComponent(id)}`}
          value={contactId} onChange={value => { clearReview(); setContactId(value); }} />}
        <label className="grid gap-1 text-sm">{t.id}<input className={inputClass} dir="ltr" value={id} disabled={locked} autoComplete="off" onChange={event => { setId(event.target.value.trim()); setContactId(''); setMembershipId(''); setPickedName(null); clearReview(); }} /></label>
        {mode === 'data' && family === 'sales_rfqs' && <label className="grid gap-1 text-sm">{t.contact}<input className={inputClass} dir="ltr" autoComplete="off" value={contactId} disabled={locked} onChange={event => { setContactId(event.target.value.trim()); clearReview(); }} /></label>}
        {mode === 'data' && kind === 'portal_subject/v1' && <label className="grid gap-1 text-sm">{x.membership}<input className={inputClass} dir="ltr" value={membershipId} disabled={locked} autoComplete="off" onChange={event => { setMembershipId(event.target.value.trim()); clearReview(); }} /></label>}
        {mode === 'data' && kind !== 'legacy' && <>
          <p className="text-sm">{x.explicit}</p>
          {(family === 'auth_users' || family === 'crm_company_channels') && <label className="grid gap-1 text-sm">{x.effect}<select className={inputClass} disabled={locked} value={effect} onChange={event => { setEffect(event.target.value); clearReview(); }}><option value="field-redaction">{x.fieldEffect}</option><option value="identity-erasure">{x.identityEffect}</option></select></label>}
          <p className="text-sm">{family === 'user_saved_views' ? x.privateView : effect === 'field-redaction' ? x.fieldHint : x.identityHint}</p>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={subject} disabled={locked} onChange={event => { clearReview(); setSubject(event.target.checked); }} />{t.subject}</label>
        </>}
        {mode === 'data' ? <Button style={buttonStyle} type="button" disabled={locked || reviewInvalid} onClick={() => void action(review)}>{t.review}</Button> : <p className="text-sm">{t.fileHint}</p>}
        {reason && <p role="status" className="text-sm">{blockedReview && t.protected} <span>{t.reason}: {reasonLabel(reason)}</span></p>}
        {(effect === 'field-redaction' || kind === 'legacy' ? fields : []).map(field => <fieldset key={field.field} className="grid min-w-0 gap-2 border-t border-[var(--border-1)] pt-3" disabled={locked}>
          <legend className="text-sm font-medium">{label(field.field)}</legend>
          <textarea readOnly dir="auto" className={`${inputClass} min-h-24`} aria-label={`${label(field.field)} — ${t.review}`} value={field.value ?? ''} onSelect={event => { const el = event.currentTarget; setHighlight(current => ({ ...current, [field.field]: codePointRange(el.value, el.selectionStart, el.selectionEnd) })); }} />
          <select className={inputClass} aria-label={`${label(field.field)} — ${t.selection}`} value={choices[field.field]?.mode ?? 'none'} onChange={event => setChoices(current => ({ ...current, [field.field]: { mode: event.target.value as Choice['mode'], spans: [] } }))}>
            <option value="none">{t.none}</option><option value="whole">{t.whole}</option>{!field.field.endsWith('Name') && !field.field.endsWith('Login') && !['position', 'positionTitle'].includes(field.field) && <option value="spans">{t.spans}</option>}
          </select>
          {choices[field.field]?.mode === 'spans' && <div className="flex flex-wrap items-center gap-2"><Button style={buttonStyle} type="button" disabled={!highlight[field.field] || highlight[field.field]!.end <= highlight[field.field]!.start} onClick={() => setChoices(current => ({ ...current, [field.field]: { mode: 'spans', spans: appendRange(current[field.field]?.spans ?? [], highlight[field.field]!) } }))}>{t.mark}</Button><Button style={buttonStyle} type="button" onClick={() => setChoices(current => ({ ...current, [field.field]: { mode: 'spans', spans: [] } }))}>{t.clear}</Button><span className="text-sm">{t.selection}: {choices[field.field]!.spans.map(range => `${range.start}–${range.end}`).join(', ') || '—'}</span></div>}
        </fieldset>)}
        {!!fields.length && <Button style={buttonStyle} type="button" disabled={busy} onClick={clearReview}>{t.hide}</Button>}
        {kind === 'staff_contact/v1' && effect === 'identity-erasure' && reviewed?.privateCaches?.map(cache => <label key={cache.id} className="flex items-start gap-2 break-all text-sm"><input type="checkbox" disabled={locked || !!cache.reason} checked={cacheIds.includes(cache.id)} onChange={event => setCacheIds(current => event.target.checked ? [...current, cache.id] : current.filter(id => id !== cache.id))} /><span>{x.privateCache}: <bdi>{cache.id}</bdi>{cache.reason && ` — ${reasonLabel(cache.reason)}`}</span></label>)}
        {(mode === 'files' || reviewed) && !blockedReview && <>
          {(mode === 'files' || kind === 'legacy') && <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={subject} disabled={locked} onChange={event => setSubject(event.target.checked)} />{t.subject}</label>}
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={evidence} disabled={locked} onChange={event => setEvidence(event.target.checked)} />{t.evidence}</label>
          <Button style={buttonStyle} type="button" disabled={locked || !subject || !evidence || !uuid.test(id)} onClick={() => void action(() => preview())}>{t.preview}</Button>
        </>}
      </>}
      {operation && !denied && <div className="grid min-w-0 gap-3" aria-live="polite">
        <h4 className="font-medium">{t.result}: {resultLabel(operation.state)}</h4>
        <p className="break-all text-sm">{t.operationId}: <bdi>{operation.operationId}</bdi></p>
        <p className="text-sm">{t.expires}: <bdi>{new Date(operation.expiresAt).toLocaleString(lang)}</bdi></p>
        <ul className="grid gap-2 text-sm">{operation.results.map((result, index) => <li key={index} className="break-all"><bdi>{result.id ?? result.portalUserId}</bdi>{result.membershipId && <span> / <bdi>{result.membershipId}</bdi></span>} — {resultLabel(result.state ?? result.outcome ?? '')}{result.fields?.length ? ` (${result.fields.map(label).join(', ')})` : ''}{result.reason && <p>{t.reason}: {reasonLabel(result.reason)}</p>}{result.effects && <EffectList effects={result.effects} li={li} />}{result.family === 'user_saved_views' && <p>{x.privateView}</p>}</li>)}</ul>
        {operation.changes?.map(change => change.fields.map(field => <div key={`${change.id}:${field.field}`} className="min-w-0"><p className="text-sm font-medium">{label(field.field)} — {t.masked}</p><pre dir="auto" className="whitespace-pre-wrap break-words text-sm">{field.maskedValue ?? '—'}</pre></div>))}
        {operation.state === 'preview' && !canConfirm && <p className="text-sm">{t.stale}</p>}
        {operation.state === 'preview' && requiresMasked && !operation.changes && <Button style={buttonStyle} type="button" disabled={busy || denied} onClick={() => void action(restoreMaskedPreview)}>{t.review}</Button>}
        <p className="text-sm text-[var(--text-2)]">{t.protected} {t.unassessed}</p>
        {operation.state === 'files_pending' && <p className="text-sm text-[var(--text-2)]">{t.pendingHelp}</p>}
        {canConfirm && <><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} disabled={busy} onChange={event => setAck(event.target.checked)} />{t.finalAck}</label><Button style={buttonStyle} type="button" destructive disabled={busy || !ack || denied} onClick={() => void action(confirm)}>{t.confirm}</Button></>}
        <div className="flex flex-wrap gap-2"><Button style={buttonStyle} type="button" disabled={busy || denied} onClick={() => void action(() => refresh())}>{t.refresh}</Button>
          {operation.state === 'files_pending' && <Button style={buttonStyle} type="button" disabled={busy || denied || unknown} onClick={() => void action(async () => { setUnknown(true); const result = await request<Operation>(`operations/${operation.operationId}/retry-files`, {}); setOperation(result); setUnknown(false); })}>{t.retry}</Button>}
          {!unknown && (!pointer?.confirmAttempted || operation.state === 'completed_with_exceptions') && <Button style={buttonStyle} type="button" disabled={busy} onClick={reset}>{t.reset}</Button>}
        </div>
      </div>}
    </div>}
  </section>;
}
function EffectList({ effects, li }: { effects: Effects; li: number }) {
  const name = (key: string) => effectLabels[key]?.[li] ?? fieldLabels[key]?.[li] ?? key;
  const render = (value: unknown): ReactNode => {
    if (typeof value === 'boolean') return (value ? ['Yes', 'Да', 'כן'] : ['No — preserved', 'Нет — сохранено', 'לא — נשמר'])[li];
    if (Array.isArray(value)) return value.map((item, index) => <span key={index}>{index > 0 && ', '}{render(item)}</span>);
    if (value && typeof value === 'object') {
      const cache = value as { id: string; outcome: string; reason?: string };
      return <span className="block break-all"><bdi>{cache.id}</bdi> — {name(cache.outcome)}{cache.reason && ` (${reasonLabels[cache.reason]?.[li] ?? cache.reason})`}</span>;
    }
    return <bdi>{name(String(value))}</bdi>;
  };
  return <ul className="ms-4 list-disc break-words">{Object.entries(effects).map(([key, value]) => <li key={key}>{Array.isArray(effects) ? name(String(value)) : <>{name(key)}: {render(value)}</>}</li>)}</ul>;
}
