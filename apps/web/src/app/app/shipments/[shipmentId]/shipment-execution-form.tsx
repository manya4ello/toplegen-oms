'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { useLocale } from '@/components/providers';
import { describeInventoryRefusal } from '@/lib/inventory-refusal';

interface ShipmentLoadOption {
  id: string;
  loadRef: string;
  productName: string;
  quantity: number;
  dispatchedQty: number;
  receivedQty: number;
  deliveredQty: number;
  uom: string;
  executionState:
    | 'awaiting_dispatch'
    | 'awaiting_receipt'
    | 'ready_for_delivery'
    | 'partial_delivery'
      | 'completed'
      | 'on_hold';
  operatorBucket: 'standard' | 'customer_priority' | 'exception' | 'deferred';
  operatorPriority: 'normal' | 'expedite' | 'defer';
  allocationPriority: 'ready_now' | 'watch' | 'blocked';
  availableToDispatch: number;
  availableToReceive: number;
  availableToDeliver: number;
  remainingQty: number;
  attentionLevel: 'normal' | 'attention' | 'critical';
  attentionReason: string | null;
  blockingReason: string | null;
  recommendedAction: string;
}

function getPriorityRank(priority: ShipmentLoadOption['allocationPriority']) {
  if (priority === 'ready_now') {
    return 0;
  }

  if (priority === 'watch') {
    return 1;
  }

  return 2;
}

function getOperatorPriorityRank(
  priority: ShipmentLoadOption['operatorPriority'],
) {
  if (priority === 'expedite') {
    return 0;
  }

  if (priority === 'normal') {
    return 1;
  }

  return 2;
}

function getOperatorBucketRank(bucket: ShipmentLoadOption['operatorBucket']) {
  if (bucket === 'customer_priority') {
    return 0;
  }

  if (bucket === 'standard') {
    return 1;
  }

  if (bucket === 'exception') {
    return 2;
  }

  return 3;
}

export function ShipmentExecutionForm({
  shipmentId,
  mode,
  loads,
  expectedRevision,
}: {
  shipmentId: string;
  mode: 'dispatch' | 'receipt' | 'delivery';
  loads: ShipmentLoadOption[];
  expectedRevision?: number;
}) {
  const router = useRouter();
  const { locale, t } = useLocale();
  const c = t.pages.shipmentDetail.executionForm;
  const sd = t.pages.shipmentDetail;
  const orderedLoads = useMemo(() => {
    const metric = (load: ShipmentLoadOption) =>
      mode === 'dispatch'
        ? load.availableToDispatch
        : mode === 'receipt'
          ? load.availableToReceive
          : load.availableToDeliver;

    return [...loads].sort((left, right) => {
      const operatorBucketDelta =
        getOperatorBucketRank(left.operatorBucket) -
        getOperatorBucketRank(right.operatorBucket);

      if (operatorBucketDelta !== 0) {
        return operatorBucketDelta;
      }

      const operatorPriorityDelta =
        getOperatorPriorityRank(left.operatorPriority) -
        getOperatorPriorityRank(right.operatorPriority);

      if (operatorPriorityDelta !== 0) {
        return operatorPriorityDelta;
      }

      const priorityDelta =
        getPriorityRank(left.allocationPriority) -
        getPriorityRank(right.allocationPriority);

      if (priorityDelta !== 0) {
        return priorityDelta;
      }

      const quantityDelta = metric(right) - metric(left);

      if (quantityDelta !== 0) {
        return quantityDelta;
      }

      return left.loadRef.localeCompare(right.loadRef);
    });
  }, [loads, mode]);
  const [selectedLoadId, setSelectedLoadId] = useState<string>(orderedLoads[0]?.id ?? '');
  const [quantity, setQuantity] = useState<string>('');
  const [location, setLocation] = useState<string>(
    mode === 'dispatch'
      ? c.defaultDispatchLocation
      : mode === 'receipt'
        ? c.defaultReceiptLocation
        : c.defaultDeliveryLocation,
  );
  const [note, setNote] = useState('');
  // Receipt only. Stock arriving from a supplier has no identity until somebody
  // writes one down, and a tracked product cannot be shelved without it. On the
  // way out the units were named when they were reserved, so asking again would
  // invite a dispatch of a batch other than the one it holds.
  const [serialNumber, setSerialNumber] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const selectedLoad = useMemo(
    () => orderedLoads.find((load) => load.id === selectedLoadId) ?? orderedLoads[0],
    [orderedLoads, selectedLoadId],
  );

  const maxQuantity = selectedLoad
    ? mode === 'dispatch'
      ? Math.max(selectedLoad.availableToDispatch, 0)
      : mode === 'receipt'
        ? Math.max(selectedLoad.availableToReceive, 0)
        : Math.max(selectedLoad.availableToDeliver, 0)
    : 0;

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    const response = await fetch(`/api/proxy/shipments/${shipmentId}/${mode}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `shipment-${mode}-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        loadId: selectedLoad?.id,
        quantity: Number(quantity),
        location,
        note,
        ...(mode === 'receipt' && serialNumber.trim()
          ? { serialNumber: serialNumber.trim() }
          : {}),
        ...(mode === 'receipt' && batchNumber.trim()
          ? { batchNumber: batchNumber.trim() }
          : {}),
        expectedRevision,
      }),
    });

    const payload = (await response.json().catch(() => null)) as unknown;

    if (!response.ok) {
      setError(describeInventoryRefusal(payload, locale, c.genericError));
      setIsPending(false);
      return;
    }

    setQuantity('');
    setNote('');
    setSerialNumber('');
    setBatchNumber('');
    router.refresh();
    setIsPending(false);
  }

  return (
    <div className="grid gap-3 rounded-lg border border-slate-200 bg-white px-4 py-4">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
        {mode === 'dispatch' ? c.dispatchTitle : mode === 'receipt' ? c.receiptTitle : c.deliveryTitle}
      </p>
      <select
        value={selectedLoadId}
        onChange={(event) => setSelectedLoadId(event.target.value)}
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      >
        {orderedLoads.map((load) => (
          <option key={load.id} value={load.id}>
            {load.loadRef} | {load.productName} | {mode === 'dispatch'
              ? load.availableToDispatch
              : mode === 'receipt'
                ? load.availableToReceive
                : load.availableToDeliver}{' '}
            {load.uom} · {c.allocationPriorities[load.allocationPriority]}
          </option>
        ))}
      </select>
      <p className="text-sm text-slate-600">
        {c.maxAvailable.replace('{qty}', String(maxQuantity))}
        {selectedLoad ? ` | ${selectedLoad.loadRef}` : ''}
      </p>
      {selectedLoad ? (
        <>
          <p className="text-xs text-slate-500">
            {sd.dispatchReady} {selectedLoad.availableToDispatch}/{selectedLoad.quantity} | {sd.receiptReady}{' '}
            {selectedLoad.availableToReceive}/{selectedLoad.dispatchedQty} | {sd.deliveryReady}{' '}
            {selectedLoad.availableToDeliver}/{selectedLoad.receivedQty} | {sd.remaining}{' '}
            {selectedLoad.remainingQty}/{selectedLoad.quantity}
          </p>
          <div
            className={`rounded-lg px-4 py-3 text-sm ${
              selectedLoad.allocationPriority === 'blocked'
                ? 'border border-red-200 bg-red-50 text-red-700'
                : selectedLoad.allocationPriority === 'ready_now'
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            <p className="font-medium uppercase tracking-[0.14em]">
              {c.executionStates[selectedLoad.executionState]} | {c.allocationLabel}{' '}
              {c.allocationPriorities[selectedLoad.allocationPriority]}
            </p>
            <p className="mt-1 text-xs uppercase tracking-[0.12em]">
              {c.operatorBucketLabel} {c.operatorBuckets[selectedLoad.operatorBucket]}
            </p>
            <p className="mt-1 text-xs uppercase tracking-[0.12em]">
              {c.operatorPriorityLabel} {c.operatorPriorities[selectedLoad.operatorPriority]}
            </p>
            <p className="mt-1">{selectedLoad.recommendedAction}</p>
            {selectedLoad.attentionReason ? (
              <p className="mt-1 text-xs">
                {c.attentionPrefix.replace('{level}', c.attentionLevels[selectedLoad.attentionLevel])}{' '}
                {selectedLoad.attentionReason}
              </p>
            ) : null}
            {selectedLoad.blockingReason ? (
              <p className="mt-1 text-xs">{c.blockingReasonLabel} {selectedLoad.blockingReason}</p>
            ) : null}
          </div>
        </>
      ) : null}
      <input
        value={quantity}
        onChange={(event) => setQuantity(event.target.value)}
        inputMode="decimal"
        placeholder={c.quantityPlaceholder}
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <input
        value={location}
        onChange={(event) => setLocation(event.target.value)}
        placeholder={c.locationPlaceholder}
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      {mode === 'receipt' && (
        <div className="grid gap-3 md:grid-cols-2">
          <input
            value={serialNumber}
            onChange={(event) => setSerialNumber(event.target.value)}
            placeholder={c.serialPlaceholder}
            className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
          />
          <input
            value={batchNumber}
            onChange={(event) => setBatchNumber(event.target.value)}
            placeholder={c.batchPlaceholder}
            className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
          />
        </div>
      )}
      <textarea
        value={note}
        onChange={(event) => setNote(event.target.value)}
        rows={3}
        placeholder={c.notePlaceholder}
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <button
        type="button"
        disabled={
          isPending ||
          maxQuantity <= 0 ||
          !selectedLoad ||
          selectedLoad.allocationPriority === 'blocked'
        }
        onClick={handleSubmit}
        className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending
          ? c.posting
          : mode === 'dispatch'
            ? c.postDispatch
            : mode === 'receipt'
              ? c.postReceipt
              : c.postDelivery}
      </button>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
