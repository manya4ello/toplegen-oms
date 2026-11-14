'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function ApprovePriceChangeButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleApprove() {
    setPending(true);
    setError(null);

    const response = await fetch(`/api/sales-orders/${orderId}/approve-price-change`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setError(payload?.message ?? 'Unable to approve price change');
      setPending(false);
      return;
    }

    router.refresh();
    setPending(false);
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={handleApprove}
        disabled={pending}
        className="rounded-full bg-orange-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-orange-700 disabled:opacity-60"
      >
        {pending ? 'Approving...' : 'Approve & Apply Changes'}
      </button>
      {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
