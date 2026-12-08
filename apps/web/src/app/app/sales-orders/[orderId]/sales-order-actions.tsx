'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button } from '@/components/button';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useLocale } from '@/components/providers';

export function SalesOrderActions({
  orderId,
  buyerUnresolved,
  status,
  promisedDate,
}: {
  orderId: string;
  buyerUnresolved?: boolean;
  status: string;
  promisedDate: string;
}) {
  const router = useRouter();
  const { t } = useLocale();
  const copy = t.pages.salesOrderDetail.actions;
  const [dateValue, setDateValue] = useState(promisedDate);
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<'confirm' | 'date' | 'in_progress' | 'complete' | 'cancel' | null>(null);
  const [showConfirmOrder, setShowConfirmOrder] = useState(false);
  const [showCancelOrder, setShowCancelOrder] = useState(false);

  // BUG-162: single runner with try/catch/finally so a network failure always
  // resets the pending button (no permanent "Confirming…") and surfaces an error.
  async function run(
    action: NonNullable<typeof pendingAction>,
    path: string,
    failMsg: string,
    body?: unknown,
  ) {
    setPendingAction(action);
    setError(null);
    try {
      const response = await fetch(`/api/sales-orders/${orderId}/${path}`, {
        method: 'POST',
        ...(body !== undefined
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; message?: string }
        | null;
      if (!response.ok || !payload?.ok) {
        setError(payload?.message ?? failMsg);
        return;
      }
      router.refresh();
    } catch {
      setError(copy.errors.network);
    } finally {
      setPendingAction(null);
    }
  }

  const handleConfirm = () => run('confirm', 'confirm', copy.errors.confirm);
  const handleInProgress = () => run('in_progress', 'in-progress', copy.errors.inProgress);
  const handleComplete = () => run('complete', 'complete', copy.errors.complete);
  const handleCancel = () => run('cancel', 'cancel', copy.errors.cancel);
  const handlePromisedDate = () =>
    run('date', 'update-promised-date', copy.errors.date, { promisedDate: dateValue });

  return (
    <div className="grid gap-3 rounded-card border border-border-1 bg-surface p-4">
      <ConfirmDialog
        open={showConfirmOrder}
        title={copy.confirmTitle}
        body={copy.confirmBody}
        confirmLabel={copy.confirmOrder}
        cancelLabel={copy.cancelDialog}
        onConfirm={() => { setShowConfirmOrder(false); void handleConfirm(); }}
        onCancel={() => setShowConfirmOrder(false)}
      />
      <ConfirmDialog
        open={showCancelOrder}
        title={copy.cancelTitle}
        body={copy.cancelBody}
        confirmLabel={copy.cancelOrder}
        cancelLabel={copy.keepOrder}
        variant="danger"
        onConfirm={() => { setShowCancelOrder(false); void handleCancel(); }}
        onCancel={() => setShowCancelOrder(false)}
      />
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-text-3">
        {copy.heading}
      </p>
      <div className="flex flex-wrap gap-2">
        {status === 'draft' && (
          <Button
            variant="primary"
            onClick={() => setShowConfirmOrder(true)}
            disabled={pendingAction !== null || buyerUnresolved}
          >
            {pendingAction === 'confirm' ? copy.confirming : copy.confirmOrder}
          </Button>
        )}
        {status === 'confirmed' && (
          <Button
            variant="primary"
            onClick={() => void handleInProgress()}
            disabled={pendingAction !== null}
          >
            {pendingAction === 'in_progress' ? copy.updating : copy.markInProgress}
          </Button>
        )}
        {status === 'fulfilled' && (
          <Button
            variant="primary"
            onClick={() => void handleComplete()}
            disabled={pendingAction !== null}
          >
            {pendingAction === 'complete' ? copy.completing : copy.markCompleted}
          </Button>
        )}
        {!['cancelled', 'fulfilled', 'completed', 'closed'].includes(status) && (
          <Button
            destructive
            onClick={() => setShowCancelOrder(true)}
            disabled={pendingAction !== null}
          >
            {pendingAction === 'cancel' ? copy.cancelling : copy.cancelOrder}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs font-medium text-text-2">
          {copy.promisedDate}
        <input
          type="date"
          value={dateValue}
          onChange={(event) => setDateValue(event.target.value)}
            className="h-8 rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
        />
        </label>
        <Button
          onClick={handlePromisedDate}
          disabled={pendingAction !== null || !dateValue}
        >
          {pendingAction === 'date' ? copy.saving : copy.updatePromisedDate}
        </Button>
      </div>
      {error ? <p role="alert" className="text-sm text-critical">{error}</p> : null}
    </div>
  );
}
