'use client';

import type { FormEvent } from 'react';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

interface ShipmentScanLoadOption {
  id: string;
  loadRef: string;
  productName: string;
  availableToReceive: number;
  uom: string;
  executionState:
    | 'awaiting_dispatch'
    | 'awaiting_receipt'
    | 'ready_for_delivery'
    | 'partial_delivery'
    | 'completed'
    | 'on_hold';
  allocationPriority: 'ready_now' | 'watch' | 'blocked';
  scanBarcodes?: string[];
}

interface ScanReceiptResponse {
  ok?: boolean;
  message?: string;
  resolvedLoad?: {
    loadRef: string;
    productName: string;
    matchedBy: 'load_barcode' | 'product_barcode';
    quantityPosted: number;
  };
}

export function ShipmentScanReceiptForm({
  shipmentId,
  loads,
}: {
  shipmentId: string;
  loads: ShipmentScanLoadOption[];
}) {
  const router = useRouter();
  const barcodeRef = useRef<HTMLInputElement | null>(null);
  const [barcode, setBarcode] = useState('');
  const [quantity, setQuantity] = useState('');
  const [location, setLocation] = useState('Main warehouse');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const scanReadyLoads = loads.filter(
    (load) =>
      load.availableToReceive > 0 &&
      load.executionState !== 'on_hold' &&
      load.allocationPriority !== 'blocked',
  );
  const sampleBarcodes = scanReadyLoads
    .flatMap((load) => load.scanBarcodes ?? [])
    .slice(0, 3);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsPending(true);
    setError(null);
    setSuccess(null);

    const response = await fetch(`/api/shipments/${shipmentId}/scan-receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        barcode,
        quantity: quantity ? Number(quantity) : undefined,
        location,
        note,
      }),
    });

    const payload = (await response.json().catch(() => null)) as
      | ScanReceiptResponse
      | null;

    if (!response.ok || !payload?.ok) {
      setError(payload?.message ?? 'Unable to post receipt from barcode scan');
      setIsPending(false);
      barcodeRef.current?.focus();
      barcodeRef.current?.select();
      return;
    }

    setBarcode('');
    setQuantity('');
    setNote('');
    setSuccess(
      payload.resolvedLoad
        ? `${payload.resolvedLoad.loadRef} | ${payload.resolvedLoad.productName} | ${payload.resolvedLoad.quantityPosted} posted via ${payload.resolvedLoad.matchedBy.replace('_', ' ')}`
        : 'Receipt posted from barcode scan.',
    );
    setIsPending(false);
    router.refresh();
    window.setTimeout(() => {
      barcodeRef.current?.focus();
    }, 50);
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="grid gap-3 rounded-lg border border-cyan-200 bg-white px-4 py-4"
    >
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-cyan-900">
        Barcode receipt
      </p>
      <p className="text-sm text-slate-600">
        Scan one package barcode into the field below. If the barcode only maps
        to one receipt-ready load, the receipt is posted without manual load
        selection.
      </p>
      <input
        ref={barcodeRef}
        value={barcode}
        onChange={(event) => setBarcode(event.target.value)}
        placeholder="Scan barcode"
        autoFocus
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <div className="grid gap-3 md:grid-cols-2">
        <input
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          inputMode="decimal"
          placeholder="Quantity override (optional)"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
        <input
          value={location}
          onChange={(event) => setLocation(event.target.value)}
          placeholder="Location"
          className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
        />
      </div>
      <textarea
        value={note}
        onChange={(event) => setNote(event.target.value)}
        rows={2}
        placeholder="Receipt note (optional)"
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
        <p className="font-medium text-slate-950">
          Scan-ready loads: {scanReadyLoads.length}
        </p>
        <p className="mt-1">
          If several receipt-ready loads share the same product barcode, the
          system will reject the scan and ask for a package barcode.
        </p>
        {sampleBarcodes.length > 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            Sample package barcodes: {sampleBarcodes.join(', ')}
          </p>
        ) : null}
      </div>
      <button
        type="submit"
        disabled={isPending || !barcode.trim()}
        className="rounded-full bg-cyan-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-cyan-900 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? 'Posting...' : 'Post receipt from scan'}
      </button>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {success ? <p className="text-sm text-emerald-700">{success}</p> : null}
    </form>
  );
}
