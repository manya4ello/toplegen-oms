'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

// BUG-150: drive the return workflow from the UI. Mirrors the server-side
// ALLOWED_TRANSITIONS in returns.service so only valid next states are offered.
const NEXT_STATUSES: Record<string, string[]> = {
  requested: ['approved', 'rejected'],
  approved: ['in_transit', 'rejected'],
  in_transit: ['received'],
  received: ['credited', 'rejected'],
  credited: [],
  rejected: [],
};

const STATUS_LABEL: Record<string, string> = {
  approved: 'Approve',
  rejected: 'Reject',
  in_transit: 'Mark in transit',
  received: 'Mark received',
  credited: 'Issue credit note',
};

const TONE: Record<string, string> = {
  approved: 'bg-slate-950 text-white hover:bg-slate-800',
  in_transit: 'bg-indigo-600 text-white hover:bg-indigo-500',
  received: 'bg-indigo-600 text-white hover:bg-indigo-500',
  credited: 'bg-emerald-600 text-white hover:bg-emerald-500',
  rejected: 'border border-red-300 bg-white text-red-600 hover:border-red-500',
};

export function ReturnStatusActions({
  returnId,
  status,
}: {
  returnId: string;
  status: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const operationKeys = useRef(new Map<string, string>());

  const next = NEXT_STATUSES[status] ?? [];
  if (next.length === 0) return null;

  async function move(target: string) {
    setPending(target);
    setError(null);
    const operationKey =
      operationKeys.current.get(target) ?? crypto.randomUUID();
    operationKeys.current.set(target, operationKey);
    try {
      const res = await fetch(`/api/proxy/returns/${returnId}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': operationKey,
        },
        body: JSON.stringify({ status: target }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(payload?.message ?? 'Unable to update return status');
        return;
      }
      operationKeys.current.delete(target);
      router.refresh();
    } catch {
      // Network failure: surface it and re-enable the buttons instead of
      // leaving them stuck on "Updating…".
      setError('Network error — please try again');
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {next.map((target) => (
          <button
            key={target}
            type="button"
            onClick={() => void move(target)}
            disabled={pending !== null}
            className={`rounded-full px-4 py-2 text-sm font-medium transition disabled:opacity-60 ${TONE[target] ?? 'bg-slate-950 text-white'}`}
          >
            {pending === target ? 'Updating…' : STATUS_LABEL[target] ?? target}
          </button>
        ))}
      </div>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
