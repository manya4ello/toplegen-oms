"use client";

import Decimal from "decimal.js";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale } from "@/components/providers";
import type { DirectTradeRecordItem } from "@/lib/domain";
import { paymentCopy } from "../direct-trade-payment-copy";

type Direction = "incoming" | "outgoing";
type Target = { entryId: string; expectedRevision: number } | { entryId: string; eventId: string };
type Entry = {
  id: string; referenceNo: string; currencyCode: string; openAmount: string; revision: number;
  events: { id: string; signedAmount: string; occurredAt: string; evidenceDocumentNo: string | null; sourceNo: string | null }[];
};
type Payment = {
  id: string; direction: Direction; paymentDate: string; amount: string; currencyCode: string; payer: string; payee: string; bank: string; reference: string;
  attachmentId: string | null; balanceEvent: { id: string; balanceEntry: { id: string; referenceNo: string } } | null;
};
type Workspace = { incoming: Entry[]; outgoing: Entry[]; payments: Payment[]; attachments: { id: string; fileName: string }[] };
type Copy = typeof paymentCopy[keyof typeof paymentCopy];
const control = "h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1";
const button = "rounded-input border border-border-2 px-3 py-1.5 text-sm text-text-1 disabled:opacity-50";

function options(entries: Entry[], currency: string, amount: string, c: Copy, allowNew: boolean) {
  if (!/^\d+(\.\d{1,2})?$/.test(amount)) return [];
  const value = new Decimal(amount);
  return entries.filter(entry => entry.currencyCode === currency && value.gt(0)).flatMap(entry => {
    const result: { label: string; target: Target; value: string }[] = [];
    for (const event of entry.events) {
      if (value.eq(new Decimal(event.signedAmount).negated())) result.push({
        label: [c.existing, entry.referenceNo, event.occurredAt.slice(0, 10), event.evidenceDocumentNo || event.sourceNo, event.id.slice(-8)].filter(Boolean).join(" · "),
        target: { entryId: entry.id, eventId: event.id }, value: event.id,
      });
    }
    if (allowNew && value.lte(entry.openAmount)) result.push({
      label: [c.newSettlement, entry.referenceNo, entry.openAmount, currency].join(" · "),
      target: { entryId: entry.id, expectedRevision: entry.revision }, value: entry.id,
    });
    return result;
  });
}

export function DirectTradePayments({ record, canEdit, canSeeCost }: { record: DirectTradeRecordItem; canEdit: boolean; canSeeCost: boolean }) {
  const { locale } = useLocale();
  const c = paymentCopy[locale];
  const endpoint = `/api/proxy/direct-trade-records/${record.id}/payments`;
  const [data, setData] = useState<Workspace | null>(null);
  const [error, setError] = useState("");
  const [direction, setDirection] = useState<Direction>("incoming");
  const [currency, setCurrency] = useState(record.saleCurrencyCode || record.purchaseCurrencyCode);
  const [amount, setAmount] = useState("");
  const [editing, setEditing] = useState<Payment | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const key = useRef<string | null>(null);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const res = await fetch(endpoint, { credentials: "include", cache: "no-store" });
      if (!res.ok) throw new Error();
      const workspace = await res.json() as Workspace;
      if (current === generation.current) { setData(workspace); setError(""); }
    } catch { if (current === generation.current) { setData(null); setError(c.error); } }
  }, [endpoint, c.error]);
  useEffect(() => { void load(); return () => { ++generation.current; }; }, [load]);

  const existing = editing && editing !== "new" ? editing : null;
  const side = existing?.direction ?? direction;
  const choices = options(data?.[side] ?? [], existing?.currencyCode ?? currency, existing?.amount ?? amount, c, record.mode === "direct_active");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    const allocation = choices.find(option => option.value === fields.target)?.target;
    if (!allocation && (existing || fields.target !== "none")) return;
    const body = existing ? allocation : {
      direction, currencyCode: currency, amount, paymentDate: fields.paymentDate, payer: fields.payer, payee: fields.payee,
      bank: fields.bank, reference: fields.reference, ...(fields.attachmentId && { attachmentId: fields.attachmentId }), ...(allocation && { allocation }),
    };
    inFlight.current = true;
    setBusy(true);
    setError("");
    key.current ??= crypto.randomUUID();
    try {
      const res = await fetch(existing ? endpoint + "/" + existing.id + "/allocation" : endpoint, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "Idempotency-Key": key.current }, body: JSON.stringify(body),
      });
      if (!res.ok) {
        const payload = await res.json().catch(() => null);
        throw new Error(typeof payload?.message === "string" ? payload.message : c.error);
      }
      setEditing(null); setAmount(""); key.current = null;
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : c.error); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <section className="rounded-lg border border-border-1 bg-surface p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-semibold">{c.title}</h2>
      <button className={button} type="button" disabled={busy} onClick={() => void load()}>{c.reload}</button>
    </div>
    {error && <p role="alert" className="mt-2 text-sm">{error}</p>}
    {data && <>
      {data.payments.length === 0 && <p className="my-3 text-sm">{c.empty}</p>}
      <ul className="divide-y divide-border-1">
        {data.payments.map(payment => {
          const file = data.attachments.find(item => item.id === payment.attachmentId);
          return <li key={payment.id} className="py-3 text-sm">
            <strong>{c[payment.direction]} · <bdi>{payment.amount} {payment.currencyCode}</bdi></strong> · <time>{payment.paymentDate.slice(0, 10)}</time>
            <p>{c.payer} <bdi>{payment.payer}</bdi> · {c.payee} <bdi>{payment.payee}</bdi></p>
            <p><bdi>{payment.bank}</bdi> · <bdi>{payment.reference}</bdi></p>
            {file && <a className="underline" href={`/api/proxy/attachments/${file.id}/download`}>{file.fileName}</a>}
            <p>{payment.balanceEvent?.balanceEntry.referenceNo ?? c.unallocated}
              {!payment.balanceEvent && canEdit && !editing && <button className={button + " ms-2"} type="button" onClick={() => setEditing(payment)}>{c.allocate}</button>}
            </p>
          </li>;
        })}
      </ul>
      {canEdit && record.mode === "historical_completed" && <p className="my-2 text-sm">{c.historical}</p>}
      {canEdit && !editing && <button className={button} type="button" onClick={() => setEditing("new")}>{c.add}</button>}
      {canEdit && editing && <form onSubmit={save} className="mt-3">
        <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-medium">{existing ? [c.allocate, existing.reference, existing.amount, existing.currencyCode].join(" · ") : c.add}</legend>
          {!existing && <>
            <label>{c.direction}<select className={control} value={direction} onChange={e => {
              const next = e.target.value as Direction; setDirection(next); setCurrency(next === "incoming" ? record.saleCurrencyCode || record.purchaseCurrencyCode : record.purchaseCurrencyCode);
            }}><option value="incoming">{c.incoming}</option>{canSeeCost && <option value="outgoing">{c.outgoing}</option>}</select></label>
            <label>{c.date}<input className={control} type="date" name="paymentDate" required /></label>
            <label>{c.amount}<input className={control} type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} required /></label>
            <label>{c.currency}<input className={control} value={currency} onChange={e => setCurrency(e.target.value.toUpperCase())} pattern="[A-Z]{3}" maxLength={3} required /></label>
            {(["payer", "payee", "bank", "reference"] as const).map(name => <label key={name}>{c[name]}<input className={control} name={name} maxLength={300} required /></label>)}
            <label>{c.attachment}<select className={control} name="attachmentId"><option value="">{c.none}</option>{data.attachments.map(file => <option key={file.id} value={file.id}>{file.fileName}</option>)}</select></label>
          </>}
          <label>{c.balance}<select key={[side, currency, amount, existing?.id].join("/")} className={control} name="target" defaultValue="" required>
            <option value="" disabled>{c.choose}</option>{!existing && <option value="none">{c.recordOnly}</option>}
            {choices.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select></label>
          <div className="flex gap-2 sm:col-span-2"><button className={button} type="submit">{existing ? c.allocate : c.save}</button>
            <button className={button} type="button" onClick={() => { setEditing(null); key.current = null; }}>{c.close}</button></div>
        </fieldset>
      </form>}
    </>}
  </section>;
}
