"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { useLocale } from "@/components/providers";
import { DirectTradePurchaseCurrency, DirectTradeSupplierField, type TradeCurrency } from "../../direct-trade-draft-fields";
import { draftCopy, type DirectTradeDraft } from "../../direct-trade-draft";
import { sourceMailCopy } from "../../direct-trade-source-mail-fields";

const input = "h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1 disabled:opacity-75";
const label = "grid gap-1 text-sm font-medium";
const action = "rounded-md border border-border-2 px-3 py-2 text-sm font-medium disabled:opacity-50";
const asText = (value: string | number | null | undefined) => value == null ? "" : String(value);

export function DirectTradeDraftEditor({ initial, currencies, canWrite, canReadCost, canManageContract }: {
  initial: DirectTradeDraft; currencies: Array<TradeCurrency | string>; canWrite: boolean; canReadCost: boolean; canManageContract: boolean;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const c = draftCopy[locale];
  const [draft, setDraft] = useState(initial);
  const [supplier, setSupplier] = useState(initial.supplierCompanyName ?? "");
  const [supplierId, setSupplierId] = useState(initial.supplierCompanyId ?? "");
  const [currency, setCurrency] = useState(initial.purchaseCurrencyCode ?? "");
  const [total, setTotal] = useState(asText(initial.purchaseTotalAmount));
  const [prices, setPrices] = useState(initial.lines.map(line => asText(line.purchaseUnitPrice)));
  const [unlinkContract, setUnlinkContract] = useState(false);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const operation = useRef({ fingerprint: "", key: "" });
  const name = supplier.trim();
  const changes: Record<string, unknown> = {};
  if (supplierId !== (draft.supplierCompanyId ?? "") || name !== (draft.supplierCompanyName ?? "")) {
    if (supplierId) changes.supplierCompanyId = supplierId;
    else changes.supplierCompanyName = name || null;
  }
  if (canWrite && canManageContract && draft.contract && unlinkContract) {
    changes.contractId = null;
    changes.shipmentIds = [];
  }
  if (currency !== (draft.purchaseCurrencyCode ?? "")) changes.purchaseCurrencyCode = currency || null;
  if (canReadCost && total !== asText(draft.purchaseTotalAmount)) changes.purchaseTotalAmount = total === "" ? null : Number(total);
  if (canReadCost && prices.some((price, i) => price !== asText(draft.lines[i]?.purchaseUnitPrice))) {
    changes.lines = draft.lines.map((line, i) => ({ ...line, purchaseUnitPrice: prices[i] === "" ? undefined : Number(prices[i]) }));
  }
  const dirty = Object.keys(changes).length > 0;
  const complete = Boolean(draft.supplierCompanyName || draft.supplierCompanyId) && Boolean(draft.purchaseCurrencyCode);
  const hasCost = prices.some(price => price !== "") || total !== "" || draft.purchaseGoodsAmount != null || draft.purchaseAdditionalCost != null;

  async function mutate(confirm: boolean) {
    if (!canWrite || lock.current || conflict || (confirm && (dirty || !complete))) return;
    setMessage("");
    if ((currency || hasCost) && !/^[A-Z]{3}$/.test(currency)) { setMessage(c.currencyRequired); return; }
    lock.current = true;
    setBusy(true);
    const url = `/api/proxy/direct-trade-drafts/${draft.id}${confirm ? "/confirm" : ""}`;
    const body = JSON.stringify({ expectedUpdatedAt: draft.updatedAt, ...(!confirm && changes) });
    const fingerprint = url + body;
    try {
      if (operation.current.fingerprint !== fingerprint) operation.current = { fingerprint, key: crypto.randomUUID() };
      const response = await fetch(url, {
        method: confirm ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json", "Idempotency-Key": operation.current.key }, body,
      });
      if (!response.ok) {
        const err = await response.json().catch(() => null);
        if (response.status === 409 && err?.code === "DIRECT_TRADE_DRAFT_CHANGED") { setConflict(true); setMessage(c.changed); }
        else setMessage(typeof err?.message === "string" ? err.message : c.failed);
        return;
      }
      const result = await response.json();
      if (confirm || result.status === "confirmed") {
        router.replace(`/app/trade-records/${result.id}`);
        router.refresh();
      } else {
        const updated: DirectTradeDraft = result;
        setDraft(updated);
        setUnlinkContract(false);
        setSupplier(updated.supplierCompanyName ?? "");
        setSupplierId(updated.supplierCompanyId ?? "");
        setCurrency(updated.purchaseCurrencyCode ?? "");
        setPrices(updated.lines.map(line => asText(line.purchaseUnitPrice)));
        setTotal(asText(updated.purchaseTotalAmount));
        setMessage(c.saved);
      }
    } catch { setMessage(c.failed); }
    finally { lock.current = false; setBusy(false); }
  }
  const source = draft.sourceMail;
  return <main className="mx-auto grid max-w-4xl gap-4 p-4 text-text-1">
    <Link className="w-fit text-sm text-accent underline" href="/app/trade-records">{c.back}</Link>
    <header>
      <p className="text-sm text-text-2">{c.draft}</p>
      <h1 className="break-all text-xl font-semibold">{draft.recordNo}</h1>
    </header>
    <dl className="grid gap-3 rounded-lg border border-border-1 bg-surface p-4 sm:grid-cols-2">
      <div><dt className="text-xs text-text-2">{c.customer}</dt><dd>{draft.customerCompanyName || "—"}</dd></div>
      <div><dt className="text-xs text-text-2">{c.reference}</dt><dd>{[draft.purchaseReference, draft.saleReference].filter(Boolean).join(" · ") || "—"}</dd></div>
      {draft.contract && <div><dt className="text-xs text-text-2">{c.openContract}</dt>
        <dd><Link className="text-accent underline" href={`/app/contracts/${draft.contract.id}`}>{draft.contract.number || draft.contract.contractNo}</Link></dd>
      </div>}
      {draft.notes && <div><dt className="text-xs text-text-2">{c.notes}</dt><dd>{draft.notes}</dd></div>}
      {source && <div><dt className="text-xs text-text-2">{c.source}</dt><dd>
        {source.kind === "provider" && <span className="break-all">{source.mailbox} · {source.externalId} </span>}
        {source.inboxHref ? <Link href={source.inboxHref} className="text-accent underline">{sourceMailCopy[locale].open}</Link> :
          source.kind === "inbox" && <span>{sourceMailCopy[locale].pending}</span>}
      </dd></div>}
    </dl>
    <form onSubmit={event => { event.preventDefault(); void mutate(false); }} className="grid gap-4 rounded-lg border border-border-1 bg-surface p-4">
      <fieldset disabled={!canWrite || busy || conflict} className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <DirectTradeSupplierField label={c.supplier} placeholder={c.choose} value={supplierId} name={supplier}
            disabled={!canWrite || busy || conflict} onChange={(id, displayName) => { setSupplierId(id); setSupplier(displayName); }} />
          <DirectTradePurchaseCurrency codes={currencies} value={currency} onChange={setCurrency} label={c.currency} />
        </div>
        {canWrite && canManageContract && draft.contract && <button type="button" className={action + " w-fit"}
          onClick={() => setUnlinkContract(!unlinkContract)}>{unlinkContract ? c.keepContract : c.unlinkContract}</button>}
        <table className="w-full text-start text-sm">
          <thead><tr><th scope="col" className="text-start">{c.item}</th><th scope="col" className="text-start">{c.qty}</th>{canReadCost && <th scope="col" className="text-start">{c.price}</th>}</tr></thead>
          <tbody>{draft.lines.map((line, i) => <tr key={i} className="border-t border-border-1">
            <th scope="row" className="py-2 text-start font-normal">{line.description}</th><td>{line.quantity} {line.uom}</td>
            {canReadCost && <td className="w-32"><input type="number" min="0" step="any" aria-label={`${c.price} · ${line.description}`}
              className={input} value={prices[i]} onChange={event => setPrices(prices.map((old, n) => n === i ? event.target.value : old))} /></td>}
          </tr>)}</tbody>
        </table>
        {canReadCost && <label className={`${label} max-w-xs`}>{c.total}
          <input type="number" min="0" step="any" className={input} value={total} onChange={event => setTotal(event.target.value)} />
        </label>}
      </fieldset>
      {canWrite && <><div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!dirty || busy || conflict} className={action}>{c.save}</button>
        <button type="button" disabled={!complete || dirty || busy || conflict} className={action} onClick={() => void mutate(true)}>{c.confirm}</button>
      </div><p className="text-sm text-text-2">{complete ? c.confirmHelp : c.completeFirst}</p></>}
      <p role="status" className="text-sm">{message}</p>
      {conflict && <button type="button" className={action} onClick={() => router.refresh()}>{c.reload}</button>}
    </form>
  </main>;
}
