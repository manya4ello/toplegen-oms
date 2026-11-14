'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function LoadBucketActions({
  shipmentId,
  loadId,
  loadRef,
  operatorBucket,
}: {
  shipmentId: string;
  loadId: string;
  loadRef: string;
  operatorBucket: 'standard' | 'customer_priority' | 'exception' | 'deferred';
}) {
  const router = useRouter();
  const [bucket, setBucket] = useState(operatorBucket);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);

  async function applyBucket() {
    setIsPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/shipments/${shipmentId}/load-bucket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loadId, operatorBucket: bucket }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string }
        | null;
      if (!response.ok) {
        if (response.status === 408 || response.status >= 500) {
          setOutcomeUnknown(true);
          setError('The result is unknown. Reload this page to check before trying again.');
        } else {
          setError(payload?.message ?? 'Unable to update load bucket');
        }
        return;
      }
      if (!payload?.ok) {
        setOutcomeUnknown(true);
        setError('The result is unknown. Reload this page to check before trying again.');
        return;
      }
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
      <p className="font-medium text-slate-950">Execution bucket</p>
      <p className="text-xs text-slate-500">{loadRef}</p>
      <select
        value={bucket}
        onChange={(event) =>
          setBucket(
            event.target.value as
              | 'standard'
              | 'customer_priority'
              | 'exception'
              | 'deferred',
          )
        }
        className="rounded-lg border border-slate-300 px-4 py-3 text-sm"
      >
        <option value="standard">Standard</option>
        <option value="customer_priority">Customer priority</option>
        <option value="exception">Exception</option>
        <option value="deferred">Deferred bucket</option>
      </select>
      <button
        type="button"
        disabled={isPending || outcomeUnknown || bucket === operatorBucket}
        onClick={applyBucket}
        className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? 'Working...' : 'Apply bucket'}
      </button>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
      {outcomeUnknown ? (
        <button type="button" onClick={() => window.location.reload()} className="text-start text-sm font-medium text-blue-700 underline">
          Reload page
        </button>
      ) : null}
    </div>
  );
}
