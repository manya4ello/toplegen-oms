'use client';

import { useState } from 'react';
import type { ShipmentStatus } from '@/lib/domain';
import { ConfirmDialog } from '@/components/confirm-dialog';

const SHIPMENT_STATUSES: { value: ShipmentStatus; label: string }[] = [
  { value: 'planned', label: 'Planned' },
  { value: 'packed', label: 'Packed' },
  { value: 'dispatched', label: 'Dispatched' },
  { value: 'in_transit', label: 'In Transit' },
  { value: 'in_customs', label: 'In Customs' },
  { value: 'delivered_to_warehouse', label: 'Delivered to Warehouse' },
  { value: 'partially_delivered_to_customer', label: 'Partially Delivered to Customer' },
  { value: 'delivered_to_customer', label: 'Delivered to Customer' },
  { value: 'closed', label: 'Closed' },
];

export function ShipmentStatusForm({
  shipmentId,
  currentStatus,
  customsState,
  nextAction,
  expectedRevision,
  normalized = false,
  canClose = false,
  copy,
}: {
  shipmentId: string;
  currentStatus: ShipmentStatus;
  customsState: string;
  nextAction: string;
  expectedRevision?: number;
  normalized?: boolean;
  canClose?: boolean;
  copy: { failed: string; outcomeUnknown: string; reload: string };
}) {
  const [status, setStatus] = useState<ShipmentStatus>(currentStatus);
  const [customs, setCustoms] = useState(customsState);
  const [actionText, setActionText] = useState(nextAction);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const currentLabel = SHIPMENT_STATUSES.find((s) => s.value === currentStatus)?.label ?? currentStatus;
  const newLabel = SHIPMENT_STATUSES.find((s) => s.value === status)?.label ?? status;

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    try {
      const response = await fetch(`/api/proxy/shipments/${encodeURIComponent(shipmentId)}/status`, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `shipment-status-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          status: normalized ? 'closed' : status,
          customsState: customs,
          nextAction: actionText,
          expectedRevision,
        }),
      });
      const payload = (await response.json().catch(() => null)) as
        { shipment?: { id?: string }; message?: string } | null;
      if (!response.ok) {
        const ambiguous = response.status === 408 || response.status >= 500;
        setOutcomeUnknown(ambiguous);
        setError(ambiguous ? copy.outcomeUnknown : payload?.message ?? copy.failed);
        return;
      }
      if (payload?.shipment?.id !== shipmentId) {
        setOutcomeUnknown(true);
        setError(copy.outcomeUnknown);
        return;
      }
      setOutcomeUnknown(true);
      window.location.reload();
    } catch {
      setOutcomeUnknown(true);
      setError(copy.outcomeUnknown);
    } finally {
      setIsPending(false);
    }
  }

  const feedback = (
    <>
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      {outcomeUnknown && error && (
        <button type="button" className="w-fit text-sm text-accent underline" onClick={() => window.location.reload()}>
          {copy.reload}
        </button>
      )}
    </>
  );

  if (normalized) {
    if (!canClose) return null;
    return (
      <div className="grid gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-4">
        <ConfirmDialog
          open={showConfirm}
          title="Close reconciled shipment?"
          body="All quantities are complete and all discrepancies are resolved. This closes logistics work for the shipment."
          confirmLabel="Close shipment"
          cancelLabel="Cancel"
          onConfirm={() => {
            setShowConfirm(false);
            void handleSubmit();
          }}
          onCancel={() => setShowConfirm(false)}
        />
        <p className="text-sm font-medium text-emerald-950">Quantity movement is fully reconciled.</p>
        <button
          type="button"
          disabled={isPending || outcomeUnknown}
          onClick={() => setShowConfirm(true)}
          className="h-9 w-fit rounded-md bg-emerald-800 px-3 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {isPending ? 'Closing…' : 'Close shipment'}
        </button>
        {feedback}
      </div>
    );
  }

  return (
    <div className="grid gap-3 rounded-lg border border-slate-200 bg-white/80 px-4 py-4">
      <ConfirmDialog
        open={showConfirm}
        title="Update shipment status?"
        body={status !== currentStatus ? `Status will change from "${currentLabel}" to "${newLabel}".` : 'Save changes to this shipment?'}
        confirmLabel="Update"
        cancelLabel="Cancel"
        onConfirm={() => { setShowConfirm(false); void handleSubmit(); }}
        onCancel={() => setShowConfirm(false)}
      />
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
        Update status
      </p>
      <select
        value={status}
        onChange={(event) => setStatus(event.target.value as ShipmentStatus)}
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      >
        {SHIPMENT_STATUSES.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
      <input
        value={customs}
        onChange={(event) => setCustoms(event.target.value)}
        placeholder="Customs status (e.g., Cleared, Pending inspection)"
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <textarea
        value={actionText}
        onChange={(event) => setActionText(event.target.value)}
        rows={3}
        placeholder="Next action (e.g., Await warehouse receipt, Contact carrier for ETA)"
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <button
        type="button"
        disabled={isPending || outcomeUnknown}
        onClick={() => setShowConfirm(true)}
        className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? 'Updating...' : 'Save changes'}
      </button>
      {feedback}
    </div>
  );
}
