'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ShipmentWorkspace } from '@/lib/domain';
import { useLocale } from '@/components/providers';
import { describeInventoryRefusal } from '@/lib/inventory-refusal';
import { formatIdentityOption, isLineTracked, receivedIdentityOptions } from '@/lib/inventory-identity';

type Discrepancy = NonNullable<ShipmentWorkspace['discrepancies']>[number];
type Load = ShipmentWorkspace['loads'][number];

export function ShipmentDiscrepancyPanel({
  shipmentId,
  loads,
  discrepancies,
  expectedRevision,
  canReport,
}: {
  shipmentId: string;
  loads: Load[];
  discrepancies: Discrepancy[];
  expectedRevision?: number;
  canReport: boolean;
}) {
  const router = useRouter();
  const { locale, t } = useLocale();
  const c = t.pages.shipmentDetail.discrepancyPanel;
  const [kind, setKind] = useState<Discrepancy['kind']>('damage');
  const [lineId, setLineId] = useState(loads[0]?.id ?? '');
  const [quantity, setQuantity] = useState('');
  const [identityKey, setIdentityKey] = useState('');
  const [note, setNote] = useState('');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requiresLine = kind !== 'document';
  const requiresQuantity = kind === 'damage' || kind === 'shortage';

  const selectedLoad = loads.find((load) => load.id === lineId);
  // D1/D2: only a damage report names an identity, and only when this line's
  // product is tracked at all. Read defensively — an API that has not
  // deployed BUG-228 yet sends neither `tracksSerial`/`tracksBatch` nor
  // `receivedIdentities`.
  const lineTracked = kind === 'damage' && isLineTracked(selectedLoad);
  const identityOptions = lineTracked ? receivedIdentityOptions(selectedLoad?.receivedIdentities) : [];
  const selectedIdentity = identityOptions.find((option) => option.key === identityKey);
  // A serial names one unit (D1): the quantity field is not user-editable.
  const isSerialLine = lineTracked && Boolean(selectedLoad?.tracksSerial);
  const canSubmitIdentity = !lineTracked || Boolean(selectedIdentity);

  // A different line or a different exception kind invalidates whatever was
  // picked before — an identity chosen for load A must never be sent against
  // load B just because both happen to share a key by coincidence.
  useEffect(() => {
    setIdentityKey('');
  }, [lineId, kind]);

  async function report(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmitIdentity) return;
    setSaving(true);
    setError(null);
    const response = await fetch(`/api/proxy/shipments/${shipmentId}/discrepancies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `shipment-discrepancy-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        kind,
        lineId: requiresLine ? lineId : undefined,
        quantity: requiresQuantity ? (isSerialLine ? 1 : Number(quantity)) : undefined,
        note,
        expectedRevision,
        ...(lineTracked && selectedIdentity?.serialNumber
          ? { serialNumber: selectedIdentity.serialNumber }
          : {}),
        ...(lineTracked && selectedIdentity?.batchNumber
          ? { batchNumber: selectedIdentity.batchNumber }
          : {}),
      }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as unknown;
      setError(describeInventoryRefusal(payload, locale, c.genericReportError));
      setSaving(false);
      return;
    }
    setQuantity('');
    setIdentityKey('');
    setNote('');
    setSaving(false);
    router.refresh();
  }

  async function resolve(discrepancyId: string) {
    if (!resolutionNote.trim()) return;
    setSaving(true);
    setError(null);
    const response = await fetch(
      `/api/proxy/shipments/${shipmentId}/discrepancies/${discrepancyId}/resolve`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `shipment-discrepancy-resolve-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ resolutionNote }),
      },
    );
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as unknown;
      setError(describeInventoryRefusal(payload, locale, c.genericResolveError));
      setSaving(false);
      return;
    }
    setResolvingId(null);
    setResolutionNote('');
    setSaving(false);
    router.refresh();
  }

  const openItems = discrepancies.filter((item) => item.status === 'open');
  const kindLabel: Record<Discrepancy['kind'], string> = {
    damage: c.kindDamage,
    shortage: c.kindShortage,
    document: c.kindDocument,
    hold: c.kindHold,
  };
  const statusLabel: Record<Discrepancy['status'], string> = {
    open: c.statusOpen,
    resolved: c.statusResolved,
  };

  return (
    <article className="card-surface rounded-lg border p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-text-1">{c.heading}</h2>
          <p className="mt-1 text-xs text-text-3">{c.subtitle}</p>
        </div>
        <span className="rounded-md bg-amber-100 px-2 py-1 text-xs font-medium text-amber-900">
          {c.openCount.replace('{count}', String(openItems.length))}
        </span>
      </div>

      <div className="mt-4 grid gap-2">
        {discrepancies.length === 0 ? (
          <p className="rounded-md border border-dashed border-border-1 px-3 py-3 text-xs text-text-3">{c.noDiscrepancies}</p>
        ) : discrepancies.map((item) => (
          <div key={item.id} className="rounded-md border border-border-1 bg-surface-2 px-3 py-3 text-sm text-text-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-text-1">{kindLabel[item.kind]} · {item.quantity ?? c.noQuantity}</p>
              <span className="text-xs uppercase tracking-[0.12em]">{statusLabel[item.status]}</span>
            </div>
            <p className="mt-1">{item.note}</p>
            {item.resolutionNote ? <p className="mt-1 text-xs text-emerald-700">{c.resolutionPrefix} {item.resolutionNote}</p> : null}
            {item.status === 'open' ? (
              resolvingId === item.id ? (
                <div className="mt-3 grid gap-2">
                  <textarea
                    value={resolutionNote}
                    onChange={(event) => setResolutionNote(event.target.value)}
                    rows={2}
                    placeholder={c.resolutionPlaceholder}
                    className="rounded-md border border-border-1 bg-surface px-3 py-2 text-sm"
                  />
                  <div className="flex gap-2">
                    <button type="button" disabled={saving || !resolutionNote.trim()} onClick={() => void resolve(item.id)} className="h-8 rounded-md bg-emerald-800 px-3 text-xs font-medium text-white disabled:opacity-50">{c.resolve}</button>
                    <button type="button" onClick={() => setResolvingId(null)} className="h-8 rounded-md border border-border-1 px-3 text-xs">{c.cancel}</button>
                  </div>
                </div>
              ) : (
                <button type="button" onClick={() => setResolvingId(item.id)} className="mt-2 text-xs font-medium text-emerald-700 underline-offset-4 hover:underline">{c.recordResolution}</button>
              )
            ) : null}
          </div>
        ))}
      </div>

      {canReport ? (
        <form onSubmit={report} className="mt-4 grid gap-3 border-t border-border-1 pt-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-text-2">
              {c.kindLabel}
              <select value={kind} onChange={(event) => setKind(event.target.value as Discrepancy['kind'])} className="h-9 rounded-md border border-border-1 bg-surface px-2 text-sm">
                <option value="damage">{c.kindDamage}</option>
                <option value="shortage">{c.kindShortage}</option>
                <option value="document">{c.kindDocument}</option>
                <option value="hold">{c.kindHold}</option>
              </select>
            </label>
            <label className="grid gap-1 text-xs text-text-2">
              {c.lineLabel}
              <select value={lineId} onChange={(event) => setLineId(event.target.value)} disabled={!requiresLine} className="h-9 rounded-md border border-border-1 bg-surface px-2 text-sm disabled:opacity-50">
                {loads.map((load) => <option key={load.id} value={load.id}>{load.loadRef} · {load.productName}</option>)}
              </select>
            </label>
          </div>
          {lineTracked ? (
            <label className="grid gap-1 text-xs text-text-2">
              {c.identityLabel}
              <select value={identityKey} onChange={(event) => setIdentityKey(event.target.value)} className="h-9 rounded-md border border-border-1 bg-surface px-2 text-sm">
                <option value="">{c.identitySelectPrompt}</option>
                {identityOptions.map((option) => (
                  <option key={option.key} value={option.key}>
                    {formatIdentityOption(option, option.goodQty, c.identityGoodQty)}
                  </option>
                ))}
              </select>
              {identityOptions.length === 0 ? (
                <span className="text-[11px] text-amber-700">{c.noIdentityAvailable}</span>
              ) : null}
            </label>
          ) : null}
          {requiresQuantity ? (
            <label className="grid gap-1 text-xs text-text-2">
              {c.quantityLabel}
              {isSerialLine ? (
                <>
                  <div className="flex h-9 items-center rounded-md border border-border-1 bg-surface px-2 text-sm text-text-3">1</div>
                  <span className="text-[11px] text-text-3">{c.identityFixedSerialNote}</span>
                </>
              ) : (
                <input
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  type="number"
                  min="0"
                  max={lineTracked ? selectedIdentity?.goodQty : undefined}
                  step="any"
                  className="h-9 rounded-md border border-border-1 bg-surface px-2 text-sm"
                />
              )}
            </label>
          ) : null}
          <label className="grid gap-1 text-xs text-text-2">
            {c.noteLabel}
            <textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} className="rounded-md border border-border-1 bg-surface px-3 py-2 text-sm" />
          </label>
          <button
            type="submit"
            disabled={
              saving ||
              !note.trim() ||
              (requiresLine && !lineId) ||
              (requiresQuantity && !isSerialLine && Number(quantity) <= 0) ||
              !canSubmitIdentity
            }
            className="h-9 w-fit rounded-md bg-slate-950 px-3 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? c.submitting : c.submit}
          </button>
        </form>
      ) : null}
      {error ? <p role="alert" className="mt-3 text-xs text-red-600">{error}</p> : null}
    </article>
  );
}
