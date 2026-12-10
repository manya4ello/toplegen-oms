'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/button';

export function CreateQuotationButton({ rfqId, copy, manual }: {
  rfqId: string;
  manual?: { companyId: string; companyName: string; label: string };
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
      const response = await fetch(manual ? '/api/proxy/quotations' : `/api/quotations/from-rfq/${encodeURIComponent(rfqId)}`, {
        method: 'POST',
        ...(manual && {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            linkedRfqId: rfqId, requesterCompanyId: manual.companyId,
            requesterCompanyName: manual.companyName, copyRfqLines: true,
          }),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await response.json().catch(() => null)) as
        | { quotationId?: string; quotation?: { id?: string }; message?: string }
        | null;
      if (!response.ok) {
        const ambiguous = response.status === 408 || response.status >= 500;
        setOutcomeUnknown(ambiguous);
        setError(ambiguous ? copy.outcomeUnknown : body?.message ?? copy.failed);
        return;
      }
      const quotationId = manual ? body?.quotation?.id : body?.quotationId;
      if (typeof quotationId !== 'string' || !quotationId.trim()) {
        setOutcomeUnknown(true);
        setError(copy.outcomeUnknown);
        return;
      }
      setOutcomeUnknown(true);
      router.push(`/app/quotations/${quotationId}`);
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
      <Button
        type="button" variant="primary-contrast"
        onClick={() => { void handleCreate(); }}
        disabled={isPending || outcomeUnknown}
      >
        {isPending ? copy.creating : manual?.label ?? copy.create}
      </Button>
      {error ? <p role="alert" className="text-sm text-tone-critical-fg">{error}</p> : null}
      {outcomeUnknown && error && (
        <button type="button" className="w-fit text-sm text-accent underline" onClick={() => window.location.reload()}>
          {copy.reload}
        </button>
      )}
    </div>
  );
}
