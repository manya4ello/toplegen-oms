'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { SupplierOfferStatus } from '@/lib/domain';
import { useLocale } from '@/components/providers';
import { PROCUREMENT_COPY, procurementStatusLabel } from './procurement-copy';
import { useLegacyMutationRecovery } from '@/lib/legacy-mutation-recovery';
import { LegacyMutationNotice } from '@/components/legacy-mutation-notice';

export function OfferStatusActions({
  offerId,
  status,
  actorId,
  tenantId,
}: {
  offerId: string;
  status: SupplierOfferStatus;
  actorId: string;
  tenantId: string;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const copy = PROCUREMENT_COPY[locale];
  const recovery = useLegacyMutationRecovery({ tenantId, actorId, resource: 'offer', id: offerId });
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);

  async function handleUpdate(nextStatus: 'under_review' | 'reviewed' | 'rejected') {
    if (recovery.blocked) return;
    setPendingStatus(nextStatus);
    try {
      const succeeded = await recovery.run(`/api/supplier-offers/${encodeURIComponent(offerId)}/status`, { status: nextStatus }, status, nextStatus, data => (data as { ok?: unknown } | null)?.ok === true);
      if (succeeded) router.refresh();
    } finally { setPendingStatus(null); }
  }

  async function checkStatus() {
    await recovery.check(`/api/supplier-offers/${encodeURIComponent(offerId)}/status`, data => {
      const result = data as { id?: unknown; status?: unknown } | null;
      return result?.id === offerId && typeof result.status === 'string' && Object.prototype.hasOwnProperty.call(copy.offer, result.status) ? result.status : null;
    });
  }

  return (
    <div data-legacy-resource={`offer:${offerId}`} className="grid gap-2">
      <div className="flex flex-wrap gap-2">
        {status === 'received' ? (
          <button
            type="button"
            onClick={() => handleUpdate('under_review')}
            disabled={recovery.blocked}
            className="rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-950 disabled:opacity-60"
          >
            {pendingStatus === 'under_review' ? copy.starting : copy.start}
          </button>
        ) : null}
        {status === 'under_review' ? (
          <button
            type="button"
            onClick={() => handleUpdate('reviewed')}
            disabled={recovery.blocked}
            className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-950 disabled:opacity-60"
          >
            {pendingStatus === 'reviewed' ? copy.approving : copy.approve}
          </button>
        ) : null}
        {status === 'reviewed' ? (
          <span className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-950">
            {copy.approved}
          </span>
        ) : null}
        {['received', 'under_review', 'reviewed'].includes(status) ? (
          <button
            type="button"
            onClick={() => handleUpdate('rejected')}
            disabled={recovery.blocked}
            className="rounded-md border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-950 disabled:opacity-60"
          >
            {pendingStatus === 'rejected' ? copy.rejecting : copy.reject}
          </button>
        ) : null}
      </div>
      <LegacyMutationNotice {...recovery} currentStatus={recovery.currentStatus ? procurementStatusLabel(copy.offer, recovery.currentStatus, copy.unknown) : null} onCheck={() => void checkStatus()} />
    </div>
  );
}
