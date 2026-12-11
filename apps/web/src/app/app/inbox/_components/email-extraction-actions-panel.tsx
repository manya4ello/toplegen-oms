"use client";

import { DirectoryField, DeliveryTermsField, type ReferenceKind } from '@/components/directory-field';

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useLocale } from "@/components/providers";
import { extractionActionsCopy, extractionEffectLabels } from "@/lib/i18n";
import type { ReviewDocument, ReviewResponse } from "./email-extraction-review-model";

export const actionKinds = ['rfq.create', 'rfq.add', 'quotation.create', 'quotation.add', 'sales_order.create', 'sales_order.add', 'supplier_price.update', 'product.create', 'company.create'] as const;
type Kind = typeof actionKinds[number];
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type ObjectValue = { [key: string]: Json };
type Review = ReviewDocument & ReviewResponse;
type Fields = Record<string, string>;
type Option = { id: string; label: string; roles?: string[] };
type Result = { status: 'prepared' | 'applied' | 'expired' | 'withheld' | 'not_observed'; actionId?: string; preparedHash?: string; eligibility?: { eligible: boolean; reason: string | null }; prepared?: ObjectValue | null; receipt?: ObjectValue | null };
type Pending = { prepare: ObjectValue; confirm: ObjectValue | null; stage: 'prepare' | 'confirm'; basis: string; knownRejection?: 400 | 409 };
type Draft = { kind: Kind; selected: string[]; fields: Fields; proposalId: string; targetId: string };
const blank = (): Draft => ({ kind: 'rfq.create', selected: [], fields: {}, proposalId: '', targetId: '' });
const control = 'min-w-0 w-full rounded-input border border-border-2 bg-surface px-2 py-1.5 text-[12px] text-text-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60';
const button = 'rounded-input border border-border-2 bg-surface px-3 py-1.5 text-[12px] text-text-1 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60';
const effectLabel = (key: string, locale: 'en' | 'ru' | 'he') => extractionEffectLabels[key]?.[locale === 'en' ? 0 : locale === 'ru' ? 1 : 2];
const object = (value: Json | undefined): ObjectValue => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const string = (value: Json | undefined) => typeof value === 'string' ? value : '';
const basis = (review: Review) => [review.reviewId, review.generation, review.revision, review.sourceHash, review.originalSnapshotHash].join(':');
export function canPrepareAgain(result: Result | null, pending: Pending | null): boolean {
  return result?.status === 'applied' || result?.status === 'expired' ||
    (result?.status === 'prepared' && result.eligibility?.eligible === false) ||
    (result?.status === 'not_observed' && (pending?.knownRejection === 400 || pending?.knownRejection === 409));
}
export function canUseAction(kind: Kind, permissions: readonly string[]): boolean {
  const extra = kind.startsWith('rfq.') ? ['rfq.read', 'rfq.write', 'companies.read'] : kind.startsWith('quotation.') ? ['quotation.read', 'quotation.manage', 'companies.read'] : kind.startsWith('sales_order.') ? ['sales_order.read', 'sales_order.manage', 'companies.read'] : kind === 'product.create' ? ['products.write'] : kind === 'company.create' ? ['companies.read', 'companies.write'] : ['products.write', 'companies.read', 'pricing.cost.read', 'pricing.supplier_terms.read'];
  return ['inbox.read', 'inbox.write', 'products.read', ...extra].every(p => permissions.includes(p));
}
export function buildActionRequest(review: Review, draft: Draft, target: ObjectValue | null, senderHash?: string): ObjectValue {
  if (!review.reviewId || !review.originalSnapshotHash) throw new Error('basis');
  const counterpartyRevision = review.counterpartyRevision ?? ('revision' in review.state.counterparty ? review.state.counterparty.revision : undefined);
  if (counterpartyRevision === undefined) throw new Error('basis');
  const f = draft.fields, kind = draft.kind;
  const required = (name: string): string => { const value = f[name]; if (typeof value !== "string" || !value.trim()) throw new Error("required:" + name); return value; };
  const selected = review.state.items.filter(item => draft.selected.includes(item.itemId));
  const base: ObjectValue = { operationId: crypto.randomUUID(), reviewId: review.reviewId, expectedGeneration: review.generation,
    expectedSourceHash: review.sourceHash, expectedOriginalHash: review.originalSnapshotHash, expectedReviewRevision: review.revision,
    expectedCounterpartyRevision: counterpartyRevision,
    items: kind === 'company.create' ? [] : selected.map(item => ({ originalItemId: item.itemId, expectedRevision: item.revision })), kind };
  let operatorInput: ObjectValue = {};
  if (kind === 'rfq.create') operatorInput = { responsibleUserId: required("responsibleUserId"), responsibleRoleCode: required("responsibleRoleCode"), nextAction: required("nextAction"), sourceNotes: required("sourceNotes") };
  if (kind.startsWith('quotation.') || kind.startsWith('sales_order.')) {
    operatorInput = { currencyCode: required("currencyCode"), sellingPrices: selected.map(item => ({ originalItemId: item.itemId, unitPrice: required(`price:${item.itemId}`), reason: required(`reason:${item.itemId}`) })) };
    if (kind.endsWith('.create')) Object.assign(operatorInput, { responsibleUserId: required("responsibleUserId"), paymentTerms: required("paymentTerms"), incoterm: required("incoterm"), notes: f.notes || '' });
    if (kind === 'quotation.create') Object.assign(operatorInput, { validUntil: required("validUntil"), linkedRfqId: f.linkedRfqId || null });
    if (kind.startsWith('sales_order.')) operatorInput.approvalContext = { decision: required("decision"), reason: required("reason") };
    if (kind === 'sales_order.create') Object.assign(operatorInput, { sourceType: required("sourceType"), sourceReference: required("sourceReference"), sourceIssuedAt: f.sourceIssuedAt || null, promisedDate: required("promisedDate") });
  }
  if (kind === 'supplier_price.update') operatorInput = { priceRole: 'supplier_purchase', reason: required("reason") };
  if (kind === 'product.create') operatorInput = { defaultName: required("defaultName"), baseUom: required("baseUom"), isActive: f.isActive === 'true', internalCode: f.internalCode || '', manufacturerPartNumber: f.manufacturerPartNumber || null, brand: f.brand || '', manufacturer: f.manufacturer || '', category: f.category || '', description: f.description || '', tracksSerial: f.tracksSerial === 'true', tracksBatch: f.tracksBatch === 'true' };
  if (kind === 'company.create') operatorInput = { legalName: required("legalName"), displayName: required("displayName"), isActive: f.isActive === 'true', roles: ['customer','supplier','dealer','end_customer'].filter(role => f[`role:${role}`] === 'true'), countryCode: f.countryCode || '', taxId: f.taxId || '', manager: f.manager || '', city: f.city || '', notes: f.notes || '' };
  if (kind === 'company.create' || kind === 'product.create') {
    const proposal = review.proposals.find(p => p.id === draft.proposalId && p.status === 'proposed');
    if (!proposal) throw new Error('proposal');
    base.proposal = { id: proposal.id, expectedRevision: proposal.revision };
    if (kind === 'company.create') { if (!senderHash) throw new Error('sender'); base.expectedSenderHash = senderHash; }
  }
  if (kind.endsWith('.add') || kind === 'supplier_price.update') { if (!target) throw new Error('target'); base.target = target; }
  return { ...base, operatorInput };
}

export function EmailExtractionActionsPanel({ endpoint, review, blocked, senderHash }: { endpoint: string; review: Review; blocked: boolean; senderHash?: string }) {
  const { locale } = useLocale(), c = extractionActionsCopy[locale];
  const id = useId(), key = `extraction-actions:v1:${endpoint}`;
  const [draft, setDraft] = useState<Draft>(blank), [pending, setPending] = useState<Pending | null>(null), [result, setResult] = useState<Result | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]), [users, setUsers] = useState<Option[]>([]), [targets, setTargets] = useState<Option[]>([]), [target, setTarget] = useState<ObjectValue | null>(null);
  const [directoryUnavailable, setDirectoryUnavailable] = useState(false);
  const [query, setQuery] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<keyof Pick<typeof c,'failed'|'changed'|'denied'|'storage'|'pending'> | null>(null), [consent, setConsent] = useState(false), [ready, setReady] = useState(false);
  const mounted = useRef(true), lock = useRef(false), form = useRef<HTMLFormElement>(null);
  const storageKey = useRef<string | null>(null);
  const currentBasis = basis(review), historical = !!pending && pending.basis !== currentBasis;
  const canShowDraft = ready && canUseAction(draft.kind, permissions) && error !== 'denied' && result?.status !== 'withheld';
  const writable = !blocked && !review.historical && review.eligibility.canReview && !!review.originalSnapshotHash && canUseAction(draft.kind, permissions);
  const selected = review.state.items.filter(item => draft.selected.includes(item.itemId));
  const company = 'choice' in review.state.counterparty ? review.state.counterparty.choice : null;
  const eligible = draft.kind === 'company.create' ? company?.kind === 'proposal' && company.proposalId === draft.proposalId && !!senderHash : draft.kind === 'product.create' ? selected.length === 1 && selected[0]?.productChoice.kind === 'proposal' && selected[0].productChoice.proposalId === draft.proposalId && ['confirmed','corrected'].includes(selected[0].disposition) : selected.length > 0 && selected.length <= (draft.kind === 'supplier_price.update' ? 1 : 40) && company?.kind === 'company' && selected.every(item => ['confirmed','corrected'].includes(item.disposition) && item.productChoice.kind === 'catalog');
  const add = draft.kind.endsWith('.add'), prices = draft.kind.startsWith('quotation.') || draft.kind.startsWith('sales_order.'), create = draft.kind.endsWith('.create'), so = draft.kind.startsWith('sales_order.');
  async function read(path: string): Promise<ObjectValue> { const response = await fetch(path, { cache: 'no-store' }); if (!response.ok) throw new Error(String(response.status)); return await response.json() as ObjectValue; }
  function save(nextDraft: Draft, nextPending: Pending | null) {
    try { if (!storageKey.current) throw new Error('identity'); sessionStorage.setItem(storageKey.current, JSON.stringify({ draft: nextDraft, pending: nextPending })); return true; }
    catch { setError('storage'); return false; }
  }
  function edit(next: Draft) { if (pending) return; setDraft(next); save(next, null); setResult(null); setConsent(false); }
  function field(name: string, value: string) { edit({ ...draft, fields: { ...draft.fields, [name]: value } }); }
  async function lookup(saved: Pending) {
    const operationId = string(saved.stage === 'confirm' ? saved.confirm?.operationId : saved.prepare.operationId);
    const response = await read(`${endpoint}/actions?operationId=${encodeURIComponent(operationId)}`);
    if (mounted.current) { setResult(response as unknown as Result); setConsent(false); setError(null); }
  }
  useEffect(() => {
    mounted.current = true;
    void read('/api/proxy/auth/me').then(data => {
      if (!mounted.current) return;
      const user = object(data.user);
      if (!user.id || !user.tenantId) throw new Error('identity');
      storageKey.current = `${key}:${string(user.tenantId)}:${string(user.id)}`;
      setPermissions((user.permissions as string[]) || []);
      setUsers(previous => previous.some(option => option.id === user.id) ? previous : [...previous, { id: string(user.id), label: string(user.displayName) || string(user.login), roles: user.roles as string[] }]);
      let saved: { draft?: Draft; pending?: Pending } = {};
      try { saved = JSON.parse(sessionStorage.getItem(storageKey.current) || '{}'); } catch { setError('storage'); }
      if (saved.draft && actionKinds.includes(saved.draft.kind)) setDraft(saved.draft);
      else {
        const firstAllowed = actionKinds.find(kind => canUseAction(kind, (user.permissions as string[]) || []));
        if (firstAllowed) setDraft({ ...blank(), kind: firstAllowed });
      }
      if (saved.pending?.prepare?.operationId) { setPending(saved.pending); void lookup(saved.pending).catch(() => { if (mounted.current) setError('pending'); }); }
      setReady(true);
    }).catch(() => { if (mounted.current) setError('denied'); });
    void read('/api/proxy/tasks/assignees').then(data => { if (mounted.current) setUsers(previous => [...new Map([...previous, ...(data.items as ObjectValue[] || []).map(user => ({ id: string(user.id), label: string(user.displayName), roles: user.roles as string[] }))].map(user => [user.id, user])).values()]); }).catch(() => { if (mounted.current) setDirectoryUnavailable(true); });
    return () => { mounted.current = false; };
    // The component is keyed by the source endpoint; loading never submits a write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { setConsent(false); }, [currentBasis, blocked]);
  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try { await work(); } catch (e) { if (mounted.current) setError(e instanceof Error && e.message === '403' ? 'denied' : 'failed'); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  async function post(saved: Pending) {
    // Each explicit retry has an unknown outcome until its own response.
    if (saved.knownRejection) {
      saved = { ...saved, knownRejection: undefined };
      if (!save(draft, saved)) return;
      setPending(saved);
    }
    const body = saved.stage === 'prepare' ? saved.prepare : saved.confirm;
    try {
      const response = await fetch(`${endpoint}/actions/${saved.stage}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) {
        if (response.status === 400 || response.status === 409) {
          saved = { ...saved, knownRejection: response.status };
          setPending(saved);
          save(draft, saved);
        }
        if (response.status === 409) setError('changed');
        else if (response.status === 403) { setResult(null); setError('denied'); return; }
        else setError('pending');
        await lookup(saved);
        if (response.status === 409) setError('changed');
        else if (response.status === 400) setError('failed');
        return;
      }
      const value = await response.json() as Result;
      if (mounted.current) { setResult(value); setConsent(false); }
    } catch { if (mounted.current) setError('pending'); try { await lookup(saved); } catch { /* Keep uncertain state and exact request. */ } }
  }
  async function prepare() {
    if (!form.current?.reportValidity() || !writable || !eligible || pending) return;
    const payload = buildActionRequest(review, draft, target, senderHash);
    const saved: Pending = { prepare: payload, confirm: null, stage: 'prepare', basis: currentBasis };
    if (!save(draft, saved)) return;
    setPending(saved); await post(saved);
  }
  async function confirm() {
    if (!pending || !result?.eligibility?.eligible || !consent || historical || !writable) return;
    const saved: Pending = { ...pending, stage: 'confirm', confirm: pending.confirm ?? { actionId: result.actionId!, preparedHash: result.preparedHash!, operationId: crypto.randomUUID(), confirmed: true } };
    if (!save(draft, saved)) return;
    setPending(saved); await post(saved);
  }
  async function findTargets() {
    setTargets([]); setTarget(null); edit({ ...draft, targetId: '' });
    if (draft.kind === 'supplier_price.update') {
      const item = selected[0]; if (item?.productChoice.kind !== 'catalog' || company?.kind !== 'company') return;
      const workspace = await read(`/api/proxy/products/${encodeURIComponent(item.productChoice.productId)}/workspace`);
      const links = (workspace.supplierLinks as ObjectValue[] || []).filter(link => link.supplierCompanyId === company.companyId && link.reviewedPriceTarget);
      setTargets(links.map(link => ({ id: string(object(link.reviewedPriceTarget).id), label: `${string(link.supplierCompanyName)} · ${string(link.supplierProductCode)}` })));
      targetCache.current = Object.fromEntries(links.map(link => [string(object(link.reviewedPriceTarget).id), object(link.reviewedPriceTarget)]));
      return;
    }
    const module = draft.kind.startsWith('rfq.') ? 'rfqs' : draft.kind.startsWith('quotation.') ? 'quotations' : 'sales-orders';
    const data = await read(`/api/proxy/${module}?limit=100&search=${encodeURIComponent(query)}`);
    setTargets((data.items as ObjectValue[] || []).filter(row => module === 'rfqs' ? !['cancelled','closed','converted','lost'].includes(string(row.status)) : row.status === 'draft').map(row => ({ id: string(row.id), label: [row.rfqNo,row.quotationNo,row.orderNo,row.requesterCompanyName,row.customerCompanyName].filter(Boolean).join(' · ') })));
  }
  const targetCache = useRef<Record<string, ObjectValue>>({});
  async function chooseTarget(value: string) {
    edit({ ...draft, targetId: value }); setTarget(null);
    if (!value) return;
    if (draft.kind === 'supplier_price.update') { setTarget(targetCache.current[value] || null); return; }
    const module = draft.kind.startsWith('rfq.') ? 'rfqs' : draft.kind.startsWith('quotation.') ? 'quotations' : 'sales-orders';
    const w = await read(`/api/proxy/${module}/${encodeURIComponent(value)}/workspace`);
    let t: Json | undefined;
    if (module === 'quotations') {
      const revision = object(w.currentRevision);
      if (typeof revision.revisionId !== 'string' || typeof revision.revisionNo !== 'number' || typeof w.currentRevisionSnapshotHash !== 'string') throw new Error('target');
      t = { id: value, revisionId: revision.revisionId, revisionNo: revision.revisionNo, baseSnapshotHash: w.currentRevisionSnapshotHash };
    } else t = module === 'rfqs' ? object(w.rfq).reviewedAppendTarget : object(w.order).reviewedAppendTarget;
    setTarget(t && typeof t === 'object' && !Array.isArray(t) ? t : null);
  }
  const label = (name: string) => c.fields[name as keyof typeof c.fields] || name;
  function input(name: string, required = true, type = 'text') {
    const references: Record<string, ReferenceKind> = { currencyCode: 'currency', baseUom: 'unit', brand: 'brand', manufacturer: 'manufacturer', category: 'category' };
    if (name === 'incoterm' || references[name]) {
      const props = { name, label: label(name), required, value: draft.fields[name] || '', onChange: (value: string) => field(name, value) };
      return <label key={name} className="min-w-0 space-y-1"><span>{label(name)}</span>{name === 'incoterm' ? <DeliveryTermsField {...props} /> : <DirectoryField kind={references[name]!} {...props} />}</label>;
    }
    return <label className="min-w-0 space-y-1" key={name}><span>{label(name)}</span><input className={control} name={name} type={type} required={required} value={draft.fields[name] || ''} onChange={e => field(name, e.target.value)} maxLength={name === 'currencyCode' ? 3 : 2000} pattern={name === 'currencyCode' ? '[A-Z]{3}' : undefined} /></label>; }
  function select(name: string, options: Option[], required = true) { return <label className="min-w-0 space-y-1" key={name}><span>{label(name)}</span><select name={name} className={control} required={required} value={draft.fields[name] || ''} onChange={e => field(name, e.target.value)}><option value="">{c.select}</option>{options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>; }
  const response = result?.status === 'prepared' && !result.eligibility?.eligible ? result.eligibility?.reason === 'expired' ? 'expired' : result.eligibility?.reason === 'write_authority_required' ? 'denied' : 'changed' : result?.status, visible = result?.status !== 'withheld' && error !== 'denied';
  return <section aria-labelledby={`${id}-heading`} className="min-w-0 space-y-3 border-t border-border-1 pt-3 text-[12px]" data-testid="extraction-actions">
    <h4 id={`${id}-heading`} className="font-semibold text-text-1">{c.heading}</h4>
    {!ready ? <p role="status">{c.pending}</p> : !canShowDraft ? <p role="status">{c.denied}</p> : null}
    {canShowDraft ? <form ref={form} onSubmit={e => { e.preventDefault(); void run(prepare); }}>
      <fieldset disabled={busy || !!pending || !ready || blocked} className="min-w-0 space-y-3">
        <label className="block space-y-1"><span>{c.choose}</span><select name="actionKind" className={control} value={draft.kind} onChange={e => { edit({ ...blank(), kind: e.target.value as Kind }); setTarget(null); setTargets([]); }}>
          {actionKinds.map((kind, index) => <option key={kind} value={kind} disabled={!canUseAction(kind, permissions)}>{c.kinds[index]}</option>)}
        </select></label>
        {draft.kind !== 'company.create' ? <fieldset className="space-y-1"><legend>{c.items}</legend>{review.state.items.map(item => <label key={item.itemId} className="flex min-w-0 items-start gap-2 py-1"><input name={`item:${item.itemId}`} type="checkbox" checked={draft.selected.includes(item.itemId)} onChange={e => { edit({ ...draft, selected: e.target.checked ? [...draft.selected, item.itemId] : draft.selected.filter(id => id !== item.itemId), proposalId: '' }); setTarget(null); }} /><span className="min-w-0 break-words"><bdi>{item.productChoice.product?.defaultName || item.facts.description || item.facts.sku || item.itemId}</bdi> · {item.facts.quantity} {item.facts.unit}</span></label>)}</fieldset> : null}
        {(draft.kind === 'product.create' || draft.kind === 'company.create') ? <label className="block space-y-1"><span>{c.choose}</span><select name="proposalId" required className={control} value={draft.proposalId} onChange={e => edit({ ...draft, proposalId: e.target.value })}><option value="">{c.select}</option>{review.proposals.filter(p => p.status === 'proposed' && p.kind === (draft.kind === 'product.create' ? 'product' : 'company') && (p.kind === 'company' || selected.some(item => item.itemId === p.itemId))).map(p => <option key={p.id} value={p.id}>{'name' in p.payload.value ? p.payload.value.name : p.payload.value.displayName}</option>)}</select></label> : null}
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          {(draft.kind === 'rfq.create' || (create && prices)) ? <>{select('responsibleUserId', users)}{directoryUnavailable ? <p>{locale === 'ru' ? 'Каталог сотрудников недоступен. Можно выбрать себя; для назначения другого сотрудника нужен доступ к каталогу.' : locale === 'he' ? 'ספריית העובדים אינה זמינה. ניתן לבחור בעצמך; בחירת עובד אחר מחייבת גישה לספרייה.' : 'Employee directory is unavailable. You can select yourself; assigning another employee requires directory access.'}</p> : null}</> : null}
          {draft.kind === 'rfq.create' ? <>{select('responsibleRoleCode', (users.find(u => u.id === draft.fields.responsibleUserId)?.roles || []).map(role => ({ id: role, label: role })))}{input('nextAction')}{input('sourceNotes')}</> : null}
          {prices ? input('currencyCode') : null}
          {create && prices ? <>{input('paymentTerms')}{input('incoterm')}{input('notes', false)}</> : null}
          {draft.kind === 'quotation.create' ? input('validUntil', true, 'date') : null}
          {draft.kind === 'sales_order.create' ? <>{select('sourceType', ['contract','repeat_order','manual_commitment','import'].map(value => ({ id: value, label: effectLabel(value, locale) || value })))}{input('sourceReference')}{input('sourceIssuedAt', false, 'date')}{input('promisedDate', true, 'date')}</> : null}
          {so ? select('decision', [{ id: 'approved', label: c.approved }, { id: 'not_required', label: c.not_required }]) : null}
          {so || draft.kind === 'supplier_price.update' ? input('reason') : null}
          {draft.kind === 'product.create' ? <>{input('defaultName')}{input('baseUom')}{['internalCode','manufacturerPartNumber','brand','manufacturer','category','description'].map(name => input(name, false))}</> : null}
          {draft.kind === 'company.create' ? <>{input('legalName')}{input('displayName')}{['countryCode','taxId','manager','city','notes'].map(name => input(name, false))}</> : null}
        </div>
        {draft.kind === 'product.create' || draft.kind === 'company.create' ? <div className="flex flex-wrap gap-3">{(draft.kind === 'product.create' ? ['isActive','tracksSerial','tracksBatch'] : ['isActive']).map(name => <label key={name} className="flex items-center gap-2"><input name={name} type="checkbox" checked={draft.fields[name] === 'true'} onChange={e => field(name, String(e.target.checked))} />{label(name)}</label>)}</div> : null}
        {draft.kind === 'company.create' ? <fieldset><legend>{c.fields.roles}</legend><div className="flex flex-wrap gap-3">{['customer','supplier','dealer','end_customer'].map(role => <label key={role} className="flex items-center gap-2"><input name={`role:${role}`} type="checkbox" checked={draft.fields[`role:${role}`] === 'true'} onChange={e => field(`role:${role}`, String(e.target.checked))} />{effectLabel(role, locale) || role}</label>)}</div></fieldset> : null}
        {prices ? selected.map(item => <fieldset key={item.itemId} className="grid min-w-0 gap-2 sm:grid-cols-2"><legend className="break-words">{item.productChoice.product?.defaultName || item.facts.description || item.itemId}</legend><label>{c.fields.unitPrice}<input name={`price:${item.itemId}`} required className={control} inputMode="decimal" pattern="[0-9]{1,10}(\.[0-9]{1,2})?" value={draft.fields[`price:${item.itemId}`] || ''} onChange={e => field(`price:${item.itemId}`, e.target.value)} /></label><label>{c.fields.reason}<input name={`reason:${item.itemId}`} required className={control} maxLength={500} value={draft.fields[`reason:${item.itemId}`] || ''} onChange={e => field(`reason:${item.itemId}`, e.target.value)} /></label></fieldset>) : null}
        {add || draft.kind === 'supplier_price.update' ? <div className="space-y-2"><label className="block">{c.query}<input className={control} value={query} onChange={e => setQuery(e.target.value)} /></label><button type="button" className={button} onClick={() => void run(findTargets)}>{c.loadTargets}</button><label className="block">{c.target}<select name="targetId" required className={control} value={draft.targetId} onChange={e => void run(() => chooseTarget(e.target.value))}><option value="">{c.select}</option>{targets.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label></div> : null}
        {!eligible ? <p>{c.unavailable}</p> : null}
        <button type="submit" className={button} disabled={!writable || !eligible || ((add || draft.kind === 'supplier_price.update') && !target)}>{c.prepare}</button>
      </fieldset>
    </form> : null}
    <div role="status" aria-live="polite" aria-busy={busy}>{historical ? c.historical : null}{error ? <p role="alert">{c[error]}</p> : null}{response ? <p>{c[response]}</p> : null}</div>
    {visible && result?.prepared ? <ActionChanges value={result.prepared} locale={locale} users={users} targets={targets} /> : null}
    {visible && result?.receipt ? <ActionReceipt value={result.receipt} locale={locale} /> : null}
    {result?.status === 'applied' && ['product.create','company.create'].includes(draft.kind) ? <p>{c.canonNotice}</p> : null}
    {pending ? <div className="space-y-2">
      {result?.eligibility?.eligible && !historical && writable ? <><label className="flex items-start gap-2"><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} /><span>{c.consent}</span></label><button type="button" className={button} disabled={busy || !consent} onClick={() => void run(confirm)}>{c.confirm}</button></> : null}
      <div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={busy} onClick={() => void run(() => lookup(pending))}>{c.recover}</button>
        {result?.status === 'not_observed' && !historical && writable ? <button type="button" className={button} disabled={busy} onClick={() => void run(() => post(pending))}>{c.retry}</button> : null}
        {canPrepareAgain(result, pending) ? <button type="button" className={button} disabled={busy} onClick={() => { if (save(draft, null)) { setPending(null); setResult(null); setConsent(false); setTarget(null); setDraft({ ...draft, targetId: '' }); } }}>{c.reset}</button> : null}
      </div>
    </div> : null}
  </section>;
}

type Locale = 'en' | 'ru' | 'he';
type PreviewLabels = { users: Option[]; targets: Option[] };
function Values({ value, locale, labels, field }: { value: Json; locale: Locale; labels?: PreviewLabels; field?: string }) {
  const c = extractionActionsCopy[locale];
  if (value === null) return <span>{c.unknown}</span>;
  if (Array.isArray(value)) return <ul className="space-y-1">{value.map((v,i) => <li key={i}><Values value={v} locale={locale} labels={labels} field={field} /></li>)}</ul>;
  if (typeof value === 'object') return <dl className="space-y-1">{Object.entries(value).filter(([key]) => !/hash|schemaVersion|operationId|actionId|audit|beforeVersion|afterVersion|sourceLinks|review|originalItemId|jobId|provenance|sourceSchemaVersion/i.test(key)).map(([key,v]) => <div key={key} className="flex min-w-0 flex-wrap gap-x-2"><dt className="text-text-2">{c.fields[key as keyof typeof c.fields] || ({ before: c.before, after: c.after, added: c.after, actorName: c.actor, actorUserId: c.actor, at: c.date, lineIds: c.lines, amount: c.amount } as Record<string,string>)[key] || effectLabel(key, locale) || key.replace(/([a-z])([A-Z])/g, '$1 $2')}:</dt><dd className="min-w-0 break-words [overflow-wrap:anywhere]"><Values value={v} locale={locale} labels={labels} field={key} /></dd></div>)}</dl>;
  if (labels && typeof value === 'string' && field && /^(id|.+Ids?)$/i.test(field) &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
    const employee = /userId$/i.test(field);
    const option = (employee ? labels.users : labels.targets).find(option => option.id === value);
    const technical = { en: 'Technical ID', ru: 'Технический ID', he: 'מזהה טכני' }[locale];
    return <>{option?.label && option.label !== value && <bdi>{option.label}</bdi>}
      <details><summary>{technical}</summary><bdi dir="ltr">{value}</bdi></details></>;
  }
  return <bdi>{typeof value === 'boolean' ? (value ? '✓' : '—') : (effectLabel(String(value), locale) || (value === 'approved' ? c.approved : value === 'not_required' ? c.not_required : value === 'initial' ? c.initial : String(value)))}</bdi>;
}
export function ActionChanges({ value, locale, users = [], targets = [] }: {
  value: ObjectValue; locale: Locale; users?: Option[]; targets?: Option[];
}) {
  const labels = string(value.kind).startsWith('rfq.') ? { users, targets } : undefined;
  const c = extractionActionsCopy[locale], source = object(value.source);
  return <div className="min-w-0 space-y-2"><h5 className="font-semibold">{c.effects}</h5><Values value={object(value.operatorInput)} locale={locale} labels={labels} />{Array.isArray(object(value.nativeInput).lines) ? <Values value={object(value.nativeInput).lines!} locale={locale} labels={labels} /> : null}<Values value={object(value.effects)} locale={locale} labels={labels} /><Link className="text-accent-hover underline" href={`/app/inbox?thread=${encodeURIComponent(string(source.threadId))}&messageId=${encodeURIComponent(string(source.messageId))}`}>{c.source}</Link>{string(value.kind).startsWith('sales_order.') ? <p>{c.noAutomatic}</p> : null}</div>;
}
export function ActionReceipt({ value, locale }: { value: ObjectValue; locale: Locale }) {
  const c = extractionActionsCopy[locale], canonical = object(value.canonical), type = string(canonical.entityType);
  const routes: Record<string,string> = { rfq: 'rfqs', quotation: 'quotations', sales_order: 'sales-orders', product: 'products', company: 'companies' };
  return <div className="min-w-0 space-y-2"><Values value={value} locale={locale} />{type === 'supplier_product_link' && value.productId ? <Link className="text-accent-hover underline" href={'/app/products/' + encodeURIComponent(string(value.productId))}>{c.result}</Link> : null}{routes[type] ? <Link className="text-accent-hover underline" href={`/app/${routes[type]}/${encodeURIComponent(string(canonical.id))}`}>{c.result}</Link> : null}</div>;
}
