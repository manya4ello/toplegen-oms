'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { rfqStatusChoices } from './rfq-lifecycle';

/**
 * Moving an RFQ along (FEAT-140).
 *
 * This was thirteen equal chips in English, in no order, offering every status
 * as an alternative to every other — including jumping a new request straight
 * to "Converted". It sat directly under a five-step tracker it had no visible
 * relationship to.
 *
 * It offers the one step forward now, and the ways the chain can end, both
 * derived from the same lifecycle the tracker draws.
 */
export function RfqStatusActions({
  rfqId,
  currentStatus,
  labels,
  copy,
}: {
  rfqId: string;
  currentStatus: string;
  /** Localized status names, shared with the tracker and the status badge. */
  labels: Record<string, string>;
  copy: { advance: string; endChain: string; failed: string };
}) {
  const router = useRouter();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const choices = rfqStatusChoices(currentStatus);

  async function changeStatus(newStatus: string) {
    setSaving(newStatus);
    setError(null);
    try {
      const res = await fetch(`/api/proxy/rfqs/${rfqId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ status: newStatus }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          message?: string;
        };
        throw new Error(data.message ?? copy.failed);
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.failed);
    } finally {
      setSaving(null);
    }
  }

  const label = (value: string) => labels[value] ?? value;

  if (!choices.advance && choices.endings.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {choices.advance && (
          <Button
            variant="primary"
            size="md"
            disabled={saving !== null}
            onClick={() => void changeStatus(choices.advance!)}
          >
            {copy.advance.replace('{status}', label(choices.advance))}
          </Button>
        )}
        {choices.endings.map((status) => (
          <Button
            key={status}
            variant="secondary"
            size="md"
            disabled={saving !== null}
            onClick={() => void changeStatus(status)}
          >
            {label(status)}
          </Button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-[12px]" style={{ color: 'var(--tone-critical-fg)' }}>
          {error}
        </p>
      )}
      <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>
        {copy.endChain}
      </p>
    </div>
  );
}
