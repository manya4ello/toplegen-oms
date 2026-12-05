'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { Button } from './button';
import { qualityCopy, type Agreement, type AgreementWorkspace, type ShipmentQuality } from '@/lib/delivery-quality';
import type { Locale } from '@/lib/i18n';

type Context = { scope: string; locale: Locale };
const field =
  'min-h-9 rounded-input border border-border-2 bg-surface px-2 text-text-1 focus-visible:outline-accent';
const label = 'grid min-w-0 gap-1 text-sm text-text-2';
type Attempt = { operationId: string; body: string };

function EvidenceForm<T>({
  scope,
  locale,
  path,
  subject,
  title,
  build,
  children,
  blocked = false,
  onSaved,
}: Context & {
  path: string;
  subject: string;
  title: string;
  blocked?: boolean;
  onSaved?: (result: T) => void;
  build: (data: FormData) => Record<string, unknown>;
  children: ReactNode;
}) {
  const copy = qualityCopy[locale],
    router = useRouter();
  const storageKey = 'delivery-quality:' + JSON.stringify([scope, path, subject]);
  const [attempt, setAttempt] = useState<Attempt | null>(null),
    [issue, setIssue] = useState(''),
    [check, setCheck] = useState(false);
  const [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);
  const sending = useRef(false),
    active = useRef(false),
    form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    active.current = true;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Attempt;
        if (!parsed.operationId || JSON.parse(parsed.body).operationId !== parsed.operationId) throw Error();
        setAttempt(parsed);
        setIssue(copy.review);
      }
      setLoaded(true);
    } catch {
      setCheck(true);
      setIssue(copy.review);
    }
    return () => {
      active.current = false;
    };
  }, [storageKey, copy.review]);
  async function send(saved: Attempt) {
    if (sending.current || !loaded) return;
    sending.current = true;
    setBusy(true);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(saved));
      setAttempt(saved);
      setIssue('');
      const result = await apiFetch<T>(path, {
        method: 'POST',
        headers: { 'Idempotency-Key': saved.operationId },
        body: saved.body,
      });
      sessionStorage.removeItem(storageKey);
      if (active.current) {
        onSaved?.(result);
        setAttempt(null);
        setIssue(copy.done);
        form.current?.reset();
        router.refresh();
      }
    } catch (err) {
      if (!active.current) return;
      if (
        err instanceof ApiError &&
        [400, 403, 404, 409, 422].includes(err.status) &&
        !String(err.payload.code).startsWith('IDEMPOTENCY_')
      ) {
        sessionStorage.removeItem(storageKey);
        setAttempt(null);
        setIssue(copy.error + ' · ' + err.message);
        router.refresh();
      } else {
        setIssue(copy.review);
        setAttempt(saved);
      }
    } finally {
      sending.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <details className="rounded-input border border-border-1 p-3" open={attempt || check ? true : undefined}>
      <summary className="cursor-pointer font-medium">{title}</summary>
      <form
        ref={form}
        className="mt-3 grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (attempt || check || busy || !loaded || blocked) return;
          const operationId = crypto.randomUUID();
          const body = JSON.stringify({ ...build(new FormData(event.currentTarget)), operationId });
          void send({ operationId, body });
        }}
      >
        <fieldset disabled={busy || !!attempt || check || !loaded} className="grid gap-3 sm:grid-cols-2">
          {children}
        </fieldset>
        {!attempt && !check && (
          <Button type="submit" variant="primary-contrast" disabled={busy || !loaded || blocked}>
            {busy ? copy.progress : title}
          </Button>
        )}
        {issue && <p role="status">{issue}</p>}
        {attempt && !check && (
          <Button type="button" disabled={busy} onClick={() => void send(attempt)}>
            {copy.retry}
          </Button>
        )}
        {check && (
          <Button
            type="button"
            onClick={() => {
              try {
                sessionStorage.removeItem(storageKey);
                setAttempt(null);
                setCheck(false);
                setLoaded(true);
                setIssue('');
                router.refresh();
              } catch {
                setIssue(copy.review);
              }
            }}
          >
            {copy.clear}
          </Button>
        )}
      </form>
    </details>
  );
}

export function AgreementHistory({ scope, orderId, locale, agreement }: {
  scope: string | null;
  orderId: string;
  locale: Locale;
  agreement: AgreementWorkspace;
}) {
  const c = qualityCopy[locale];
  const [saved, setSaved] = useState<Agreement[]>([]);
  const serverRevision = agreement.versions[0]?.revision ?? 0;
  const versions = [...saved.filter((v) => v.revision > serverRevision), ...agreement.versions];
  function showVersion(version: Agreement) {
    setSaved((previous) => [version, ...previous.filter((v) => v.revision !== version.revision)]
      .sort((a, b) => b.revision - a.revision));
  }
  return (
    <>
      {versions.length === 0 && <p>{c.none}</p>}
      {versions.map((v) => (
        <details key={v.id} open={v === versions[0]}>
          <summary className="cursor-pointer">
            {c.rev} {v.revision} · {v.dueDate} · {v.timeZone}
          </summary>
          <p>
            {v.source} · {c.agreedOn} {v.agreedOn} · {v.actorName} ·{' '}
            {new Date(v.recordedAt).toLocaleDateString(locale, { timeZone: v.timeZone ?? 'UTC' })}
          </p>
          {v.reason && <p>{v.reason}</p>}
          <ul>
            {v.linesJson.map((l) => (
              <li key={l.id}>
                {l.description} · {l.quantity} {l.uom}
                {l.releaseCriteria && ' · ' + l.releaseCriteria}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {scope && (
        <AgreementForm
          scope={scope}
          orderId={orderId}
          locale={locale}
          agreement={{ ...agreement, versions }}
          onSaved={showVersion}
        />
      )}
    </>
  );
}

export function AgreementForm({
  scope,
  locale,
  orderId,
  agreement,
  onSaved,
}: Context & { orderId: string; agreement: AgreementWorkspace; onSaved?: (version: Agreement) => void }) {
  const { versions, facts, factsHash } = agreement,
    lines = facts.lines;
  const c = qualityCopy[locale],
    latest = versions[0];
  const [reviewed, setReviewed] = useState({ factsHash, revision: latest?.revision ?? 0 });
  const changed = reviewed.factsHash !== factsHash || reviewed.revision !== (latest?.revision ?? 0);
  return (
    <EvidenceForm
      key={scope + orderId}
      scope={scope}
      locale={locale}
      path={'/sales-orders/' + orderId + '/delivery-commitments'}
      subject="agreement"
      onSaved={onSaved}
      blocked={changed}
      title={c.newAgreement}
      build={(f) => ({
        expectedRevision: reviewed.revision,
        expectedFactsHash: reviewed.factsHash,
        agreedOn: f.get('agreedOn'),
        dueDate: f.get('dueDate'),
        timeZone: f.get('zone'),
        source: f.get('source'),
        reason: f.get('reason'),
        criteria: lines.flatMap((line) => {
          const value = String(f.get('line-' + line.id) ?? '').trim();
          return value ? [{ lineId: line.id, criteria: value }] : [];
        }),
      })}
    >
      <div className="space-y-1 sm:col-span-2">
        <strong>{c.terms}</strong>
        <p>
          {[
            facts.customer,
            facts.reference,
            facts.currency,
            facts.paymentTerms,
            facts.incoterm,
            facts.quotationRevision && c.rev + ' ' + facts.quotationRevision,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <ul>
          {lines.map((l) => (
            <li key={l.id}>
              {[l.productName, l.requestedText, l.productId, l.quantity + ' ' + l.uom, l.unitPrice]
                .filter(Boolean)
                .join(' · ')}
            </li>
          ))}
        </ul>
        {changed && (
          <Button type="button" onClick={() => setReviewed({ factsHash, revision: latest?.revision ?? 0 })}>
            {c.reviewed}
          </Button>
        )}
      </div>
      <label className={label}>
        {c.date}
        <input className={field} name="dueDate" type="date" defaultValue={latest?.dueDate ?? ''} />
      </label>
      <label className={label}>
        {c.zone}
        <input
          className={field}
          name="zone"
          maxLength={80}
          defaultValue={latest?.timeZone ?? ''}
          placeholder="Asia/Jerusalem"
        />
      </label>
      <label className={label}>
        {c.source}
        <input className={field} name="source" maxLength={1000} required />
      </label>
      <label className={label}>
        {c.agreedOn}
        <input className={field} name="agreedOn" type="date" required />
      </label>
      {latest && (
        <label className={label}>
          {c.reason}
          <input className={field} name="reason" maxLength={1000} required />
        </label>
      )}
      {lines.map((line) => (
        <label key={line.id} className={label}>
          {c.criteria} · {line.productName || line.requestedText}
          <input
            className={field}
            name={'line-' + line.id}
            maxLength={1000}
            defaultValue={latest?.linesJson.find((l) => l.id === line.id)?.releaseCriteria ?? ''}
          />
        </label>
      ))}
    </EvidenceForm>
  );
}

export function ShipmentQualityForms({
  scope,
  locale,
  shipmentId,
  data,
  names,
  canAuthorize,
  canProve,
}: Context & {
  shipmentId: string;
  data: ShipmentQuality;
  names: Record<string, string>;
  canAuthorize: boolean;
  canProve: boolean;
}) {
  const c = qualityCopy[locale];
  return (
    <>
      {data.loads
        .filter((l) => l.criteria)
        .map((load) => {
          const ref = [names[load.id] ?? load.id, load.batchNumber, load.serialNumber]
            .filter(Boolean)
            .join(' · ');
          return (
            <div key={load.id} className="space-y-2">
              <p>
                <strong>{ref}</strong> · {load.criteria}
              </p>
              {canAuthorize && !load.onHold && Number(load.quantity) > Number(load.moved) && (
                <EvidenceForm
                  key={scope + shipmentId + load.id + load.loadFactsHash + data.revision}
                  scope={scope}
                  locale={locale}
                  path={'/shipments/' + shipmentId + '/line-releases'}
                  subject={load.id}
                  title={c.release + ' · ' + ref}
                  build={(f) => ({
                    loadId: load.id,
                    expectedRevision: data.revision,
                    expectedLoadHash: load.loadFactsHash,
                    quantity: f.get('quantity'),
                    finding: f.get('finding'),
                    evidence: f.get('evidence'),
                  })}
                >
                  <label className={label}>
                    {c.qty} ({load.uom})
                    <input
                      className={field}
                      name="quantity"
                      type="number"
                      min=".000001"
                      step=".000001"
                      max={Number(load.quantity) - Number(load.moved)}
                      required
                    />
                  </label>
                  <label className={label}>
                    {c.finding}
                    <input className={field} name="finding" maxLength={1000} required />
                  </label>
                  <label className={label}>
                    {c.evidence}
                    <input className={field} name="evidence" maxLength={1000} required />
                  </label>
                </EvidenceForm>
              )}
            </div>
          );
        })}
      {data.events
        .filter((e) => Number(e.remaining) > 0)
        .map((event) => {
          const load = data.loads.find((l) => l.id === event.loadId);
          if (!canProve || !load?.orderLineId) return null;
          const ref = names[load.id] ?? load.id;
          return (
            <EvidenceForm
              key={scope + shipmentId + event.id}
              scope={scope}
              locale={locale}
              path={'/shipments/' + shipmentId + '/delivery-proofs'}
              subject={event.id}
              title={c.prove + ' · ' + ref + ' · ' + event.remaining + ' ' + load.uom}
              build={(f) => ({
                eventId: event.id,
                quantity: f.get('quantity'),
                receivedOn: f.get('receivedOn'),
                receiver: f.get('receiver'),
                source: f.get('source'),
              })}
            >
              <label className={label}>
                {c.qty} ({load.uom})
                <input
                  className={field}
                  name="quantity"
                  type="number"
                  min=".000001"
                  step=".000001"
                  max={event.remaining}
                  required
                />
              </label>
              <label className={label}>
                {c.received}
                <input className={field} name="receivedOn" type="date" required />
              </label>
              <label className={label}>
                {c.receiver}
                <input className={field} name="receiver" maxLength={160} required />
              </label>
              <label className={label}>
                {c.document}
                <input className={field} name="source" maxLength={1000} required />
              </label>
            </EvidenceForm>
          );
        })}
    </>
  );
}
