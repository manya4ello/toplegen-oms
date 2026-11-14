'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { ClaimDetail, ClaimStatus, ClaimWorkspace } from '@/lib/domain';
import { CLAIM_STATUS_ACTION_COPY, type Locale } from '@/lib/i18n';

type Action = 'review' | 'reject' | 'accept' | 'resolve';

export function claimActionsFor(status: ClaimStatus): Action[] {
  switch (status) {
    case 'open': return ['review', 'reject'];
    case 'under_review': return ['accept', 'reject'];
    case 'accepted':
    case 'rejected': return ['resolve'];
    case 'resolved': return [];
  }
}

export function claimActionRequest(action: Action, reason: string, expectedUpdatedAt: string): {
  route: 'review' | 'resolve' | 'close'; body: Record<string, unknown>; target: ClaimStatus;
} {
  if (action === 'review') {
    return { route: 'review', target: 'under_review', body: { note: reason, expectedUpdatedAt } };
  }
  if (action === 'resolve') {
    return { route: 'close', target: 'resolved', body: { resolutionNote: reason, expectedUpdatedAt } };
  }
  return {
    route: 'resolve', target: action === 'accept' ? 'accepted' : 'rejected',
    body: { decision: action === 'accept' ? 'accepted' : 'rejected', resolutionNote: reason,
      postInventoryReturn: false, expectedUpdatedAt },
  };
}

export function claimActionReadbackMessage(status: ClaimStatus, locale: Locale): string {
  const copy = CLAIM_STATUS_ACTION_COPY[locale];
  return `${copy.readBack} ${copy.status[status]}. ${copy.checkTimeline}`;
}

export function ClaimStatusActions({ claim, locale, canWrite }: {
  claim: Pick<ClaimDetail, 'id' | 'status' | 'updatedAt'>;
  locale: Locale;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const copy = CLAIM_STATUS_ACTION_COPY[locale];
  const actions = claimActionsFor(claim.status);
  if (!canWrite || actions.length === 0) return null;

  async function submit() {
    if (!selected || pending) return;
    const note = reason.trim();
    if (selected !== 'review' && !note) {
      setMessage(copy.reasonRequired);
      return;
    }
    const request = claimActionRequest(selected, note, claim.updatedAt);
    const signature = `${selected}:${claim.updatedAt}:${note}`;
    const key = attempt.current?.signature === signature ? attempt.current.key : crypto.randomUUID();
    attempt.current = { signature, key };
    setPending(true);
    setMessage('');
    try {
      await apiFetch(`/claims/${claim.id}/${request.route}`, {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: JSON.stringify(request.body),
      });
      setSelected(null);
      setReason('');
      setMessage(copy.saved);
      router.refresh();
    } catch {
      // A lost response may still follow a committed write. Read before retrying.
      try {
        const fresh = await apiFetch<ClaimWorkspace>(`/claims/${claim.id}/workspace`);
        // Status equality cannot identify who made the transition. Only a
        // successful same-key POST reply can confirm this attempt.
        setMessage(claimActionReadbackMessage(fresh.claim.status, locale));
        router.refresh();
      } catch {
        setMessage(copy.failed);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] p-5">
      <h2 className="text-sm font-semibold text-[var(--text-1)]">{copy.heading}</h2>
      <div className="mt-3 flex flex-wrap gap-2">
        {actions.map((action) => (
          <button key={action} type="button" disabled={pending}
            onClick={() => { setSelected(action); setReason(''); setMessage(''); attempt.current = null; }}
            aria-pressed={selected === action}
            className="min-h-8 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50">
            {copy[action]}
          </button>
        ))}
      </div>
      {selected && (
        <div className="mt-4 max-w-xl space-y-3">
          <label htmlFor="claim-action-reason" className="block text-sm font-medium text-[var(--text-1)]">
            {copy.reason}{selected === 'review' ? '' : ' *'}
          </label>
          <textarea id="claim-action-reason" value={reason} rows={3} disabled={pending}
            onChange={(event) => setReason(event.target.value)}
            className="w-full rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] p-2 text-sm text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] disabled:opacity-50" />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={pending} onClick={() => void submit()}
              className="min-h-8 rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50">
              {pending ? copy.saving : copy.submit}
            </button>
            <button type="button" disabled={pending} onClick={() => { setSelected(null); setReason(''); setMessage(''); attempt.current = null; }}
              className="min-h-8 rounded-md border border-[var(--border-2)] px-3 text-xs text-[var(--text-1)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
              {copy.cancel}
            </button>
          </div>
        </div>
      )}
      {message && (
        <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-[var(--text-1)]" role="status" aria-live="polite">
          <span>{message}</span>
          <button type="button" onClick={() => router.refresh()}
            className="font-medium text-[var(--accent)] underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
            {copy.reload}
          </button>
        </div>
      )}
    </section>
  );
}
