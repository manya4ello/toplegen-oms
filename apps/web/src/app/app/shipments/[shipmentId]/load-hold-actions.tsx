'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';

export function LoadHoldActions({
  shipmentId,
  loadId,
  loadRef,
  operatorHoldReason,
  expectedRevision,
}: {
  shipmentId: string;
  loadId: string;
  loadRef: string;
  operatorHoldReason: string | null;
  expectedRevision?: number;
}) {
  const router = useRouter();
  const [reason, setReason] = useState(operatorHoldReason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const [pendingMode, setPendingMode] = useState<'hold-load' | 'release-load' | null>(null);

  async function postAction(mode: 'hold-load' | 'release-load') {
    setIsPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/proxy/shipments/${shipmentId}/${mode}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `shipment-${mode}-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({ loadId, reason, expectedRevision }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { shipment?: { id?: string }; message?: string }
        | null;
      if (!response.ok) {
        if (response.status === 408 || response.status >= 500) {
          setOutcomeUnknown(true);
          setError('The result is unknown. Reload this page to check before trying again.');
        } else {
          setError(payload?.message ?? 'Unable to update load hold state');
        }
        return;
      }
      if (payload?.shipment?.id !== shipmentId) {
        setOutcomeUnknown(true);
        setError('The result is unknown. Reload this page to check before trying again.');
        return;
      }
      if (mode === 'release-load') setReason('');
      router.refresh();
    } catch {
      setOutcomeUnknown(true);
      setError('The result is unknown. Reload this page to check before trying again.');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="mt-4 grid gap-3 rounded-lg border border-slate-200 bg-white px-4 py-4 text-sm text-slate-700">
      <ConfirmDialog
        open={pendingMode === 'hold-load'}
        title="Place load on hold?"
        body={reason ? `Hold reason: "${reason}". Logistics will be blocked until released.` : 'Logistics will be blocked until the hold is released.'}
        confirmLabel="Place on hold"
        cancelLabel="Cancel"
        onConfirm={() => { const m = pendingMode; setPendingMode(null); if (m) void postAction(m); }}
        onCancel={() => setPendingMode(null)}
      />
      <ConfirmDialog
        open={pendingMode === 'release-load'}
        variant="default"
        title="Release hold on this load?"
        body="The hold will be removed and logistics can proceed."
        confirmLabel="Release hold"
        cancelLabel="Cancel"
        onConfirm={() => { const m = pendingMode; setPendingMode(null); if (m) void postAction(m); }}
        onCancel={() => setPendingMode(null)}
      />
      <p className="font-medium text-slate-950">Load hold control</p>
      <p className="text-xs text-slate-500">{loadRef}</p>
      <textarea
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        rows={3}
        placeholder="Reason for hold"
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      />
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={isPending || outcomeUnknown || Boolean(operatorHoldReason) || !reason.trim()}
          onClick={() => setPendingMode('hold-load')}
          className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Working...' : 'Place on hold'}
        </button>
        <button
          type="button"
          disabled={isPending || outcomeUnknown || !operatorHoldReason}
          onClick={() => setPendingMode('release-load')}
          className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Release hold
        </button>
      </div>
      {operatorHoldReason ? (
        <p className="text-xs text-red-600">Current hold: {operatorHoldReason}</p>
      ) : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {outcomeUnknown ? (
        <button type="button" onClick={() => window.location.reload()} className="text-start text-sm font-medium text-blue-700 underline">
          Reload page
        </button>
      ) : null}
    </div>
  );
}
