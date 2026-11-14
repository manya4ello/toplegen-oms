'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function CreateQuotationButton({ rfqId, copy }: {
  rfqId: string;
  copy: {
    create: string;
    creating: string;
    failed: string;
    outcomeUnknown: string;
    reload: string;
  };
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);

  async function handleCreate() {
    setIsPending(true);
    setError(null);

    try {
      const response = await fetch(`/api/quotations/from-rfq/${encodeURIComponent(rfqId)}`, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await response.json().catch(() => null)) as
        | { quotationId?: string; message?: string }
        | null;
      if (!response.ok) {
        const ambiguous = response.status === 408 || response.status >= 500;
        setOutcomeUnknown(ambiguous);
        setError(ambiguous ? copy.outcomeUnknown : body?.message ?? copy.failed);
        return;
      }
      if (typeof body?.quotationId !== 'string' || !body.quotationId.trim()) {
        setOutcomeUnknown(true);
        setError(copy.outcomeUnknown);
        return;
      }
      setOutcomeUnknown(true);
      router.push(`/app/quotations/${body.quotationId}`);
      router.refresh();
    } catch {
      setOutcomeUnknown(true);
      setError(copy.outcomeUnknown);
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="grid gap-3">
      <button
        type="button"
        onClick={() => { void handleCreate(); }}
        disabled={isPending || outcomeUnknown}
        className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? copy.creating : copy.create}
      </button>
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      {outcomeUnknown && error && (
        <button type="button" className="w-fit text-sm text-accent underline" onClick={() => window.location.reload()}>
          {copy.reload}
        </button>
      )}
    </div>
  );
}
