'use client';

import { DirectoryField, DeliveryTermsField } from '@/components/directory-field';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocale } from './providers';
import { intakeCopy } from '@/lib/external-intake-copy';
import { RequestError, requestIntake as request } from '@/lib/external-intake-request';
import { buildIntakeInput, canApplyIntake, describeOriginals, draftFromPreview, emptyIntakeDraft, emptyIntakeLine, hasIntakePermission, intakeRoutes, intakeStorageKey, matchOriginals, normalizePreview, object, objects, readRecovery, saveRecovery, releaseRejectedReview, isDefinitiveReviewRefusal, textValue, type IntakeActor, type IntakeDraft, type IntakeKind, type IntakeLineDraft, type IntakePreview, type IntakeReceipt, type IntakeRecovery, type OriginalFile, type SourceObject } from '@/lib/external-intake';
import { IntakeReceiptView, ReconciliationView, SourceFactsView } from './external-intake-view';

const control = 'min-h-9 w-full min-w-0 rounded-input border border-border-2 bg-surface px-2 py-1.5 text-sm text-text-1 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60';
const button = 'min-h-9 rounded-input border border-border-2 px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 disabled:cursor-not-allowed';
const primary = `${button} bg-accent text-white border-transparent`;
const pdfReviewPackageBytes = 25 * 1024 * 1024;
interface Option { id: string; label: string }
interface ParentOption extends Option { source: SourceObject; lines: SourceObject[] }
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex min-w-0 flex-col gap-1 text-sm text-text-2"><span>{label}</span>{children}</label>;
}

export function ExternalIntakeForm({ kind }: { kind: IntakeKind }) {
  const { locale } = useLocale();
  const c = intakeCopy(locale);
  const route = intakeRoutes[kind];
  const [actor, setActor] = useState<IntakeActor | null>(null);
  const [draft, setDraft] = useState<IntakeDraft>(emptyIntakeDraft);
  const [parties, setParties] = useState<Option[]>([]);
  const [products, setProducts] = useState<Option[]>([]);
  const [partySearch, setPartySearch] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [parentSearch, setParentSearch] = useState('');
  const [parentsTruncated, setParentsTruncated] = useState(false);
  const [parents, setParents] = useState<ParentOption[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [descriptors, setDescriptors] = useState<OriginalFile[]>([]);
  const [preview, setPreview] = useState<IntakePreview | null>(null);
  const [receipt, setReceipt] = useState<IntakeReceipt | null>(null);
  const [pointer, setPointer] = useState<IntakeRecovery | null>(null);
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [busy, setBusy] = useState<'loading' | 'preview' | 'files' | 'applying' | null>('loading');
  const [error, setError] = useState('');
  const [documentaryPdfManual, setDocumentaryPdfManual] = useState(false);
  const [mappingTarget, setMappingTarget] = useState<{ purchaseOrderId: string; lineId: string } | null>(null);
  const [directoryError, setDirectoryError] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const revision = useRef(0);
  const originalPackage = useRef<OriginalFile[]>([]);
  const lock = useRef(false);
  const mounted = useRef(true);
  const currentPointer = useRef<IntakeRecovery | null>(null);
  const storageKey = actor ? intakeStorageKey(actor, kind) : null;
  const editable = !pointer?.applyStarted && !receipt;

  function failure(error: unknown) {
    setError(error instanceof Error ? error.message : 'error');
    setMappingTarget(error instanceof RequestError && error.code === 'INBOUND_PARENT_PRODUCT_UNMAPPED' && error.purchaseOrderId && error.lineId
      ? { purchaseOrderId: error.purchaseOrderId, lineId: error.lineId } : null);
  }
  function acceptPreview(value: IntakePreview, saved: IntakeRecovery) {
    setError('');
    originalPackage.current = value.files;
    const restoreManualQuoteReferences = saved.manualQuoteReferences === true
      && saved.previewId === value.id && !!matchOriginals(saved.files, value.files);
    setDraft(draftFromPreview(value.input, restoreManualQuoteReferences));
    setPreview(value);
    setReceipt(value.status === 'applied' ? value.receipt : null);
    setAcknowledged([]);
  }
  async function lookup(saved: IntakeRecovery, isCurrent = () => mounted.current, key = storageKey) {
    const value = normalizePreview(kind, await request(`${route.base}/preview/${encodeURIComponent(saved.previewId)}`));
    if (isCurrent()) {
      let recovered = saved;
      if (key) recovered = releaseRejectedReview(window.localStorage, key, saved, value);
      currentPointer.current = recovered; setPointer(recovered);
      acceptPreview(value, recovered);
      if (recovered.rejection && !recovered.applyStarted) setError('staleReview');
    }
    return value;
  }
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    async function load() {
      try {
        const me = object(await request('auth/me')).user as IntakeActor;
        if (cancelled) return;
        setActor(me);
        let saved: IntakeRecovery | null;
        try { saved = readRecovery(window.localStorage, intakeStorageKey(me, kind)); }
        catch { setError('storage'); return; }
        currentPointer.current = saved; setPointer(saved);
        if (saved) {
          try { await lookup(saved, () => !cancelled, intakeStorageKey(me, kind)); } catch (error) { if (!cancelled) failure(error); }
        }
        if (!hasIntakePermission(me, route.read)) { setError('denied'); return; }

      } catch (error) { if (!cancelled) failure(error); }
      finally { if (!cancelled) setBusy(null); }
    }
    void load();
    return () => { cancelled = true; mounted.current = false; };
    // Initial recovery is kind/actor scoped; locale changes must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 1000); return () => clearInterval(timer); }, []);

  useEffect(() => {
    if (!actor || !hasIntakePermission(actor, route.read)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void Promise.all([
        request(`companies?roles=${kind === 'customer_po' ? 'customer' : 'supplier'}&limit=200&q=${encodeURIComponent(partySearch)}`),
        request(`products?limit=200&q=${encodeURIComponent(productSearch)}`),
      ]).then(([companies, products]) => {
        if (cancelled) return;
        setDirectoryError(false);
        setParties(objects(object(companies).items).filter(item => item.isActive).map(item => ({ id: String(item.id), label: String(item.displayName) })));
        setProducts(objects(object(products).items).filter(item => item.isActive).map(item => ({ id: String(item.id), label: `${item.internalCode} · ${item.defaultName}` })));
      }).catch(() => { if (!cancelled) setDirectoryError(true); });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [actor, kind, route.read, partySearch, productSearch]);

  useEffect(() => {
    if (kind !== 'inbound_shipment' || !draft.partyId) return;
    let cancelled = false;
    setParents([]);
    void request(`purchase-orders?limit=200&q=${encodeURIComponent(parentSearch)}`).then(async response => {
      setParentsTruncated(Number(object(response).total) > 200);
      const items = objects(object(response).items).filter(item => draft.executionAssessment === 'historical' ? item.origin === 'external_history' : item.origin !== 'external_history' && !!item.supplierConfirmedAt);
      // Authorized workspaces provide real supplier IDs and line identities.
      const workspaces: SourceObject[] = [];
      for (let start = 0; start < items.length && !cancelled; start += 4) {
        workspaces.push(...await Promise.all(items.slice(start, start + 4).map(async item => object(await request(`purchase-orders/${encodeURIComponent(String(item.id))}/workspace`)))));
      }
      if (cancelled) return;
      setParents(workspaces.filter(workspace => {
        const po = object(workspace.purchaseOrder);
        return po.supplierCompanyId === draft.partyId && (draft.executionAssessment === 'historical' ? po.origin === 'external_history' : po.origin !== 'external_history' && !!po.supplierConfirmedAt);
      }).map(workspace => {
        const po = object(workspace.purchaseOrder);
        const source = object(object(po.externalSource).snapshot);
        const reference = textValue(object(po.externalSource).reference) || textValue(object(source.input).sourceReference);
        return { id: String(po.id), label: reference ? `${reference} · ${po.poNo}` : String(po.poNo), source: po,
          lines: draft.executionAssessment === 'historical' ? objects(object(source.input).lines) : objects(workspace.lines) };
      }));
    }).catch(() => { if (!cancelled) setError('error'); });
    return () => { cancelled = true; };
  }, [kind, draft.partyId, draft.executionAssessment, parentSearch]);

  function invalidate() {
    if (!editable) return false;
    revision.current += 1;
    if (pointer && storageKey) {
      try {
        const saved = readRecovery(window.localStorage, storageKey);
        if (saved?.applyStarted) {
          currentPointer.current = saved; setPointer(saved); setError('pending'); return false;
        }
        window.localStorage.removeItem(storageKey); if (window.localStorage.getItem(storageKey)) throw new Error();
      }
      catch { setError('storage'); return false; }
    }
    currentPointer.current = null; setPointer(null); setPreview(null); setAcknowledged([]); setError(''); setMappingTarget(null); setDocumentaryPdfManual(false);
    return true;
  }
  function update(value: IntakeDraft) { if (invalidate()) setDraft(value); }
  function lineUpdate(index: number, patch: Partial<IntakeLineDraft>) { update({ ...draft, lines: draft.lines.map((line, i) => i === index ? { ...line, ...patch } : line) }); }
  function fact(key: string, type = 'text', required = false) {
    const change = (value: string) => update({ ...draft, facts: { ...draft.facts, [key]: value } });
    if (key === 'currencyCode' || key === 'incoterm') {
      const props = { value: draft.facts[key] ?? '', required, testId: `fact-${key}`, label: c(key), onChange: change };
      return <Field key={key} label={c(key)}>{key === 'incoterm' ? <DeliveryTermsField documentary {...props} /> : <DirectoryField kind="currency" documentary {...props} />}</Field>;
    }
    return <Field key={key} label={`${c(key)}${required ? ' *' : ''}`}><input className={control} data-testid={`fact-${key}`} type={type} value={draft.facts[key] ?? ''} required={required} onChange={event => update({ ...draft, facts: { ...draft.facts, [key]: event.target.value } })} /></Field>;
  }
  async function selectFiles(selected: File[]) {
    if (lock.current) return;
    const saved = currentPointer.current;
    if (!saved && !invalidate()) return;
    const version = ++revision.current;
    setBusy('files'); setError(''); setFiles([]); setDescriptors([]);
    try {
      const actual = await describeOriginals(selected);
      if (version !== revision.current || !mounted.current) return;
      if (saved) {
        const matching = matchOriginals(saved.files, actual);
        if (!matching) throw new Error('changedFiles');
        setFiles(matching.map(index => selected[index]!)); setDescriptors(saved.files);
      } else {
        if (kind === 'customer_po' && originalPackage.current.length && !matchOriginals(originalPackage.current, actual)) {
          // A transcription from the previous document package needs a fresh review too.
          setDraft(current => ({ ...current, facts: { ...current.facts, documentaryQuoteReferences: '' } }));
        }
        originalPackage.current = actual;
        setFiles(selected); setDescriptors(actual);
      }
    } catch (error) { failure(error); }
    finally { if (version === revision.current && mounted.current) setBusy(null); }
  }
  async function review(documentaryLink?: { rfqId: string; quotationId?: string }) {
    if (lock.current || !actor || !storageKey || !editable) return;
    lock.current = true; setBusy('preview'); setError('');
    const version = revision.current;
    try {
      const input = buildIntakeInput(kind, draft, descriptors);
      const manualQuoteReferences = Array.isArray(input.documentaryQuoteReferences);
      if (kind === 'customer_po') {
        if (documentaryLink) input.documentaryLink = documentaryLink;
        // Changing consent within the current review can reuse evidence from the exact same originals.
        if (!manualQuoteReferences && preview && matchOriginals(preview.files, descriptors)
          && Array.isArray(preview.input.documentaryQuoteReferences)) {
          input.documentaryQuoteReferences = preview.input.documentaryQuoteReferences;
        }
        const pdfs = files.filter(file => /\.pdf$/i.test(file.name));
        if (!input.documentaryQuoteReferences && pdfs.length && hasIntakePermission(actor, 'rfq.read') && hasIntakePermission(actor, 'quotation.read')) {
          const form = new FormData();
          let bytes = 0;
          let included = 0;
          for (const file of pdfs) {
            if (bytes + file.size > pdfReviewPackageBytes) continue;
            form.append('files', file);
            bytes += file.size;
            included++;
          }
          setDocumentaryPdfManual(included < pdfs.length);
          if (included) {
            try {
              const reading = object(await request(`${route.base}/quotation-references`, { method: 'POST', body: form }));
              if (Array.isArray(reading.references) && reading.references.length) input.documentaryQuoteReferences = reading.references;
              setDocumentaryPdfManual(included < pdfs.length || reading.status !== 'read');
            } catch { setDocumentaryPdfManual(true); }
          }
        }
      }
      const value = normalizePreview(kind, await request(`${route.base}/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }));
      if (version !== revision.current || !mounted.current) return;
      const saved: IntakeRecovery = {
        previewId: value.id, operationKey: crypto.randomUUID(), files: value.files, applyStarted: false,
        ...(manualQuoteReferences ? { manualQuoteReferences: true } : {}),
      };
      try { saveRecovery(window.localStorage, storageKey, saved); } catch { throw new Error('storage'); }
      currentPointer.current = saved; setPointer(saved); acceptPreview(value, saved);
    } catch (error) { if (mounted.current) failure(error); }
    finally { lock.current = false; if (mounted.current) setBusy(null); }
  }
  async function refresh() {
    if (!pointer || lock.current) return;
    lock.current = true; setBusy('loading'); setError('');
    try { await lookup(pointer); } catch (error) { failure(error); }
    finally { lock.current = false; if (mounted.current) setBusy(null); }
  }
  async function apply() {
    if (lock.current || !pointer || pointer.rejection || !preview || !storageKey || !canApplyIntake(actor, kind, preview, acknowledged) || files.length !== pointer.files.length) return;
    lock.current = true; setBusy('applying'); setError('');
    let lookupStarted = false;
    try {
      const actual = await describeOriginals(files);
      if (!matchOriginals(pointer.files, actual)) throw new Error('changedFiles');
      const saved = { ...pointer, applyStarted: true };
      try { saveRecovery(window.localStorage, storageKey, saved); } catch { throw new Error('storage'); }
      currentPointer.current = saved; setPointer(saved);
      const body = new FormData();
      body.append('payload', JSON.stringify({ previewId: preview.id, previewHash: preview.previewHash, acknowledgedLineIds: preview.reconciliation.unmatchedLineIds }));
      body.append('fileIds', JSON.stringify(pointer.files.map(file => file.fileId)));
      files.forEach(file => body.append('files', file));
      await request(`${route.base}/apply`, { method: 'POST', headers: { 'Idempotency-Key': pointer.operationKey }, body });
      // Even after a successful write, current authorized lookup determines the
      // receipt. A lost response never clears the recovery pointer.
      lookupStarted = true;
      await lookup(saved);
    } catch (error) {
      if (mounted.current) failure(error);
      // A failed canonical read stays unknown; do not start a second full read
      // budget or resubmit the mutation. The operator can explicitly recheck.
      if (!lookupStarted && currentPointer.current?.applyStarted) {
        let saved = currentPointer.current;
        if (error instanceof RequestError && isDefinitiveReviewRefusal(error.status, error.code)) {
          saved = { ...saved, rejection: { status: error.status, code: error.code } };
          try { saveRecovery(window.localStorage, storageKey, saved); }
          catch { if (mounted.current) setError('storage'); return; }
          currentPointer.current = saved; if (mounted.current) setPointer(saved);
        }
        try { await lookup(saved); } catch (lookupError) { if (mounted.current) failure(lookupError); }
      }
    } finally { lock.current = false; if (mounted.current) setBusy(null); }
  }
  function startNew() {
    if (!storageKey || (!receipt && pointer?.applyStarted)) return;
    try {
      const saved = readRecovery(window.localStorage, storageKey);
      if (saved?.applyStarted && saved.previewId !== receipt?.previewId) { currentPointer.current = saved; setPointer(saved); setReceipt(null); setPreview(null); setError('pending'); return; }
      window.localStorage.removeItem(storageKey); if (window.localStorage.getItem(storageKey)) throw new Error();
    }
    catch { setError('storage'); return; }
    revision.current++; currentPointer.current = null; originalPackage.current = []; setPointer(null); setPreview(null); setReceipt(null); setFiles([]); setDescriptors([]); setAcknowledged([]); setDraft(emptyIntakeDraft()); setError('');
  }
  const expired = preview?.status === 'expired' || (preview?.status === 'previewed' && Date.parse(preview.expiresAt) <= clock);
  const reviewedParty = object(preview?.reconciliation.details[kind === 'customer_po' ? 'customer' : 'supplier']);
  const selectedParty = textValue(reviewedParty.name ?? reviewedParty.displayName) || parties.find(p => p.id === draft.partyId)?.label;
  const documentaryChoices = objects(preview?.reconciliation.details.documentaryCandidates);
  const documentaryChoice = object(preview?.input.documentaryLink);
  const canSelectDocumentary = hasIntakePermission(actor, 'rfq.write') && hasIntakePermission(actor, 'sales_order.manage');
  const mappings = Object.fromEntries(objects(preview?.input.lines).map(line => {
    const parent = parents.find(parent => parent.id === line.purchaseOrderId);
    const index = parent?.lines.findIndex(source => String(source.id ?? source.lineId) === line.sourceLineId) ?? -1;
    return [String(line.lineId), { parent: parent?.label || textValue(objects(preview?.reconciliation.details.parents).find(parent => parent.id === line.purchaseOrderId)?.poNo), line: index >= 0 ? `${index + 1}. ${textValue(parent!.lines[index]!.requestedText)}` : '' }];
  }));
  function needsParentMapping(line: IntakeLineDraft) {
    if (kind !== 'inbound_shipment' || draft.executionAssessment !== 'active' || !line.sourceLineId) return false;
    const source = parents.find(parent => parent.id === line.purchaseOrderId)?.lines.find(item => String(item.id ?? item.lineId) === line.sourceLineId);
    return !!source && !source.productId;
  }
  return <main className="min-w-0 bg-canvas p-3 text-text-1 sm:p-6" dir={locale === 'he' ? 'rtl' : 'ltr'} data-testid="external-intake">
    <div className="mx-auto max-w-6xl space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3"><div><Link className="text-sm text-accent underline" href={route.list}>{c('back')}</Link><h1 className="mt-2 text-xl font-semibold">{c(kind)}</h1></div></header>
      <p className="max-w-prose text-sm text-text-2">{c('evidenceOnly')}</p>
      {busy && <p role="status">{c(busy === 'applying' ? 'applying' : 'loading')}</p>}
      {error && <div role="alert" className="rounded-input border border-border-2 bg-surface p-3"><p>{c(error) === error ? c('error') : c(error)}</p>{mappingTarget && kind === 'inbound_shipment' && <Link className="mt-2 inline-block text-accent underline focus-visible:outline-2 focus-visible:outline-accent" href={`/app/purchase-orders/${encodeURIComponent(mappingTarget.purchaseOrderId)}#map-line-${encodeURIComponent(mappingTarget.lineId)}`}>{c('openParentMapping')}</Link>}</div>}
      {directoryError && <p role="alert">{c('error')} <button className={button} onClick={() => window.location.reload()}>{c('retry')}</button></p>}
      {actor && !hasIntakePermission(actor, route.write) && <p className="text-sm">{c('readOnly')}</p>}
      {pointer && !receipt && <div className="flex flex-wrap items-center gap-3"><p className="max-w-prose text-sm">{pointer.applyStarted ? c('pending') : expired ? c('expired') : c('review')}</p><button className={button} disabled={!!busy} onClick={() => void refresh()}>{c('retry')}</button></div>}
      {receipt ? <div className="space-y-4 rounded-input border border-border-1 bg-surface p-4"><p className="font-medium">{selectedParty}</p><IntakeReceiptView receipt={receipt} locale={locale} input={preview?.input} />{preview && <><SourceFactsView input={preview.input} locale={locale} mappings={mappings} deliveryPromiseRequiresConfirmation={preview.deliveryPromiseRequiresConfirmation} /><ReconciliationView preview={preview} kind={kind} locale={locale} /></>}<button className={button} onClick={startNew}>{c('newImport')}</button></div> : <>
        {!preview && !pointer?.applyStarted && <form className="space-y-4" onSubmit={event => { event.preventDefault(); void review(); }}>
          <fieldset disabled={!!busy || !actor || !hasIntakePermission(actor, route.read)} className="min-w-0 space-y-4 rounded-input border border-border-1 bg-surface p-4">
            <legend className="px-1 font-semibold">{c('facts')}</legend>
            <Field label={c('searchParty')}><input type="search" className={control} value={partySearch} onChange={e => setPartySearch(e.target.value)} /></Field>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <Field label={kind === 'customer_po' ? c('customer') : `${c('supplier')} *`}><select data-testid="party" className={control} required={kind !== 'customer_po' || draft.executionAssessment === 'executed'} value={draft.partyId} onChange={e => update({ ...draft, partyId: e.target.value, lines: kind === 'inbound_shipment' ? [emptyIntakeLine('line-1')] : draft.lines })}><option value="">{c(kind === 'customer_po' ? 'unboundBuyer' : 'choose')}</option>{parties.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
              <Field label={`${c('sourceReference')} *`}><input data-testid="source-reference" className={control} required value={draft.sourceReference} onChange={e => update({ ...draft, sourceReference: e.target.value })} /></Field>
              <Field label={`${c('executionAssessment')} *`}><select data-testid="execution" className={control} required value={draft.executionAssessment} onChange={e => update({ ...draft, executionAssessment: e.target.value, lines: kind === 'inbound_shipment' ? [emptyIntakeLine('line-1')] : draft.lines })}><option value="">{c('choose')}</option>{[...(kind === 'customer_po' ? ['not_executed', 'executed'] : kind === 'supplier_po' ? ['issued', 'historical'] : ['active', 'historical']), 'unknown'].map(mode => <option key={mode} value={mode}>{c(mode)}</option>)}</select></Field>
              {kind === 'customer_po' && <>{fact('customerParty','text',!draft.partyId)}{fact('customerTaxId','text',!!draft.partyId)}</>}
              {fact('sourceIssuedAt', 'date', kind === 'customer_po' || draft.executionAssessment === 'issued')}{fact('currencyCode', 'text', kind === 'customer_po' || draft.executionAssessment === 'issued')}{fact('paymentTerms', 'text', kind === 'customer_po')}{fact('incoterm', 'text', kind === 'customer_po')}
              {(kind === 'supplier_po' || kind === 'customer_po' && draft.executionAssessment === 'not_executed') && fact('promisedDate', 'date')}
              {kind === 'inbound_shipment' && <>{fact('etaDate', 'date')}{fact('trackingRef')}{fact('containerNo')}{fact('billOfLadingNo')}<Field label={c('documentNumbers')}><textarea data-testid="document-numbers" className={control} value={draft.facts.documentNumbers ?? ''} onChange={e => update({ ...draft, facts: { ...draft.facts, documentNumbers: e.target.value } })} /></Field></>}
            </div>
            <details><summary className="cursor-pointer py-2 font-medium">{c('sourceAssertions')}</summary><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{[...(kind === 'customer_po' ? [] : ['customerParty']), 'supplierParty', 'declaredGoodsTotal', 'declaredTotal', 'taxAmount', 'taxRate'].map(key => fact(key))}{(['paymentAssessment', 'deliveryAssessment'] as const).map(key => <Field key={key} label={c(key)}><select data-testid={`fact-${key}`} className={control} value={draft.facts[key] ?? ''} onChange={e => update({ ...draft, facts: { ...draft.facts, [key]: e.target.value } })}><option value="">{c('unknown')}</option>{(key === 'paymentAssessment' ? ['paid', 'unpaid', 'partial', 'unknown'] : ['delivered', 'partial', 'not_delivered', 'unknown']).map(value => <option key={value} value={value}>{c(value)}</option>)}</select></Field>)}</div></details>
            {kind === 'customer_po' && hasIntakePermission(actor, 'quotation.read') && fact('documentaryQuoteReferences')}
            <h2 className="font-semibold">{c('lines')}</h2>
            <Field label={c('searchProduct')}><input type="search" className={control} value={productSearch} onChange={e => setProductSearch(e.target.value)} /></Field>
            {kind === 'inbound_shipment' && <><Field label={c('searchParent')}><input type="search" className={control} value={parentSearch} onChange={e => setParentSearch(e.target.value)} /></Field>{parentsTruncated && <p className="text-sm">{c('refineSearch')}</p>}</>}
            <div className="divide-y divide-border-1">{draft.lines.map((line, index) => <div className="space-y-3 py-3" key={line.lineId} data-testid="intake-line">
              {kind === 'inbound_shipment' && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label={c('parent')}><select className={control} data-testid="parent" required value={line.purchaseOrderId} onChange={e => lineUpdate(index, { purchaseOrderId: e.target.value, sourceLineId: '' })}><option value="">{c('choose')}</option>{parents.map(parent => <option key={parent.id} value={parent.id}>{parent.label}</option>)}</select></Field><Field label={c('sourceLine')}><select className={control} data-testid="source-line" required value={line.sourceLineId} onChange={e => {
                const selected = parents.find(p => p.id === line.purchaseOrderId)?.lines.find(l => String(l.id ?? l.lineId) === e.target.value);
                lineUpdate(index, { sourceLineId: e.target.value, productId: textValue(selected?.productId), requestedText: textValue(selected?.requestedText), uom: textValue(selected?.uom) });
              }}><option value="">{c('choose')}</option>{parents.find(p => p.id === line.purchaseOrderId)?.lines.map((l, i) => <option key={String(l.id ?? l.lineId)} value={String(l.id ?? l.lineId)}>{i + 1}. {textValue(l.requestedText)} · {textValue(l.quantity)} {textValue(l.uom)}</option>)}</select></Field></div>}
              {needsParentMapping(line) && <p className="text-sm text-text-2" role="status">{c('unmappedParentProduct')} <Link className="text-accent underline focus-visible:outline-2 focus-visible:outline-accent" href={`/app/purchase-orders/${encodeURIComponent(line.purchaseOrderId)}#map-line-${encodeURIComponent(line.sourceLineId)}`}>{c('openParentMapping')}</Link></p>}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
                <div className="lg:col-span-2"><Field label={c('requestedText')}><input className={control} data-testid="line-description" required value={line.requestedText} onChange={e => lineUpdate(index, { requestedText: e.target.value })} /></Field></div>
                {(['quantity', 'uom', 'unitPrice'] as const).map(key => <Field key={key} label={c(key)}>{key === 'uom' ? <DirectoryField kind="unit" documentary value={line.uom} testId="line-uom" label={c(key)} onChange={uom => lineUpdate(index, { uom })} /> : <input className={control} data-testid={`line-${key}`} inputMode="decimal" value={line[key]} onChange={e => lineUpdate(index, { [key]: e.target.value })} />}</Field>)}
                <Field label={c('product')}><select className={control} data-testid="line-product" value={line.productId} onChange={e => lineUpdate(index, { productId: e.target.value })}><option value="">{c('unmatched')}</option>{products.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
                {kind === 'supplier_po' && <Field label={c('promisedDate')}><input type="date" className={control} value={line.promisedDate} onChange={e => lineUpdate(index, { promisedDate: e.target.value })} /></Field>}
              </div>
              <button type="button" className={button} disabled={draft.lines.length === 1} onClick={() => update({ ...draft, lines: draft.lines.filter((_, i) => i !== index) })}>{c('remove')} {index + 1}</button>
            </div>)}</div>
            <button type="button" className={button} onClick={() => update({ ...draft, lines: [...draft.lines, emptyIntakeLine(crypto.randomUUID())] })}>{c('addLine')}</button>
            <Field label={c('originals')}><input className={control} data-testid="originals" type="file" multiple onChange={e => void selectFiles(Array.from(e.target.files ?? []))} /></Field><p className="text-sm text-text-2">{c('filesLimit')}</p><ul className="text-sm">{descriptors.map(file => <li key={file.fileId} className="break-words">{file.fileName} ({file.fileSize} B)</li>)}</ul>
            <button className={primary} data-testid="preview-button" type="submit" disabled={!descriptors.length || directoryError}>{c('preview')}</button>
          </fieldset>
        </form>}
        {preview && <section className="space-y-4 rounded-input border border-border-1 bg-surface p-4" data-testid="intake-review"><h2 className="text-lg font-semibold">{c('review')}{selectedParty ? ` · ${selectedParty}` : ''}</h2><SourceFactsView input={preview.input} locale={locale} mappings={mappings} deliveryPromiseRequiresConfirmation={preview.deliveryPromiseRequiresConfirmation} /><ReconciliationView preview={preview} kind={kind} locale={locale} />
          {kind === 'customer_po' && documentaryPdfManual && <p role="status" className="text-sm text-text-2">{c('documentaryPdfManual')}</p>}
          {kind === 'customer_po' && !!documentaryChoices.length && <section className="space-y-2 border-t border-border-1 pt-3">
            <h3 className="font-medium">{c('documentarySuggestions')}</h3>
            <ul className="space-y-2">{documentaryChoices.map(candidate => {
              const rfqId = textValue(candidate.rfqId);
              const quotationId = textValue(candidate.quotationId);
              const chosen = documentaryChoice.rfqId === rfqId && textValue(documentaryChoice.quotationId) === quotationId;
              return <li key={`${rfqId}:${quotationId}`} className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm">{rfqId && <Link className="text-accent underline" href={`/app/rfqs/${encodeURIComponent(rfqId)}`}>{textValue(candidate.rfqNo)}</Link>}
                  {quotationId && <>{rfqId && ' · '}<Link className="text-accent underline" href={`/app/quotations/${encodeURIComponent(quotationId)}`}>{textValue(candidate.quotationNo)}</Link></>}
                  <p className="text-text-2">{c(quotationId ? 'documentaryByQuote' : 'documentaryByLines')}</p></div>
                {candidate.eligible === false ? <p className="text-sm">{c(rfqId ? 'documentaryPendingBuyer' : 'documentaryQuoteWithoutRfq')}</p> : chosen
                  ? <p role="status" className="text-sm font-medium">{c('documentaryChosen')}</p>
                  : canSelectDocumentary && (!quotationId || hasIntakePermission(actor, 'quotation.manage')) && editable && <button className={button} type="button"
                    disabled={!!busy || !files.length} data-testid={`documentary-candidate-${rfqId}-${quotationId || 'rfq'}`}
                    onClick={() => void review({ rfqId, ...(quotationId ? { quotationId } : {}) })}>{c('documentaryChoose')}</button>}
              </li>;
            })}</ul>
            {!!documentaryChoice.rfqId && canSelectDocumentary && editable && <button className={button} type="button" disabled={!!busy || !files.length}
              onClick={() => void review()}>{c('documentaryRemove')}</button>}
          </section>}
          <h3 className="font-medium">{c('originals')}</h3><ul>{preview.files.map(file => <li className="break-words text-sm" key={file.fileId}>{file.fileName} ({file.fileSize} B)</li>)}</ul>
          {preview.reconciliation.unmatchedLineIds.map(id => <label className="flex items-start gap-2 text-sm" key={id}><input type="checkbox" data-testid="acknowledge-line" disabled={!!busy} checked={acknowledged.includes(id)} onChange={e => setAcknowledged(e.target.checked ? [...acknowledged, id] : acknowledged.filter(value => value !== id))} /><span>{c('acknowledge')}: {textValue(objects(preview.input.lines).find(line => line.lineId === id)?.requestedText)}</span></label>)}
          {!files.length && <Field label={c('reselection')}><input className={control} data-testid="reselect-originals" type="file" multiple disabled={!!busy} onChange={e => void selectFiles(Array.from(e.target.files ?? []))} /></Field>}
          {expired && <p role="status">{c('expired')}</p>}
          <div className="flex flex-wrap gap-2">{editable && <button className={button} disabled={!!busy} onClick={() => { invalidate(); }}>{c('edit')}</button>}<button className={primary} data-testid="apply-button" disabled={!!busy || !!pointer?.rejection || !files.length || !canApplyIntake(actor, kind, preview, acknowledged, clock)} onClick={() => void apply()}>{c(pointer?.applyStarted ? 'resume' : 'apply')}</button></div>
        </section>}
      </>}
    </div>
  </main>;
}
