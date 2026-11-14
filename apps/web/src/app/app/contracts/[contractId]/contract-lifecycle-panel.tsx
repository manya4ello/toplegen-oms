'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { RightRailSection } from '@/components/detail-shell';
import type { ContractsCopy } from '../contract-presentation';

const TEXTAREA_CLASS =
  'mt-2 min-h-20 w-full rounded-input border border-border-2 bg-surface p-3 text-sm text-text-1 outline-none placeholder:text-text-3 focus:border-accent focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-60';

type OpenStatus = 'draft' | 'active' | 'closed';

async function patchContract(
  contractId: string,
  path: '' | '/status' | '/void',
  body: Record<string, unknown>,
  idempotencyKey: string,
): Promise<Response> {
  return fetch(`/api/proxy/contracts/${contractId}${path}`, {
    method: 'PATCH',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

/**
 * Runs one mutation behind a re-entrancy guard and always releases it —
 * the same shape as `runVoidSubmission` in `direct-trade-correction-panel.tsx`
 * (BUG-187: a guard left engaged after success turns every later click into
 * a silent no-op).
 */
async function runGuarded(
  guard: { current: boolean },
  send: () => Promise<Response>,
): Promise<{ started: false } | { started: true; ok: true } | { started: true; ok: false; message?: string }> {
  if (guard.current) return { started: false };
  guard.current = true;
  try {
    const response = await send();
    if (response.ok) return { started: true, ok: true };
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    return { started: true, ok: false, message: body?.message };
  } catch (caught) {
    return { started: true, ok: false, message: caught instanceof Error ? caught.message : undefined };
  } finally {
    guard.current = false;
  }
}

/**
 * Status transitions (draft → active, active → closed) and the void action,
 * right rail of the contract detail page. Nothing renders here once the
 * contract is voided — the page shows the voided evidence itself instead
 * (D3: void is final, there is no restore in this step).
 */
export function ContractLifecyclePanel({
  contractId,
  status,
  copy,
}: {
  contractId: string;
  status: OpenStatus;
  copy: ContractsCopy;
}) {
  const router = useRouter();
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const statusGuardRef = useRef(false);

  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);
  const voidGuardRef = useRef(false);

  async function changeStatus(next: 'active' | 'closed') {
    setStatusBusy(true);
    setStatusError(null);
    const outcome = await runGuarded(statusGuardRef, () =>
      patchContract(contractId, '/status', { status: next }, crypto.randomUUID()),
    );
    setStatusBusy(false);
    if (!outcome.started) return;
    if (outcome.ok) {
      router.refresh();
      return;
    }
    setStatusError(outcome.message ?? copy.statusChangeFailed);
  }

  async function submitVoid() {
    const cleanReason = reason.trim();
    if (cleanReason.length < 5) {
      setVoidError(copy.voidPanel.required);
      return;
    }
    setVoidBusy(true);
    setVoidError(null);
    const outcome = await runGuarded(voidGuardRef, () =>
      patchContract(contractId, '/void', { reason: cleanReason }, crypto.randomUUID()),
    );
    setVoidBusy(false);
    if (!outcome.started) return;
    if (outcome.ok) {
      setVoiding(false);
      router.refresh();
      return;
    }
    setVoidError(outcome.message ?? copy.voidPanel.failed);
  }

  return (
    <RightRailSection title={copy.actionsTitle}>
      <div className="flex flex-col gap-3">
        {status === 'draft' && (
          <Button variant="primary" disabled={statusBusy} onClick={() => void changeStatus('active')}>
            {copy.actions.activate}
          </Button>
        )}
        {status === 'active' && (
          <Button variant="secondary" disabled={statusBusy} onClick={() => void changeStatus('closed')}>
            {copy.actions.closeContract}
          </Button>
        )}
        {statusError && (
          <p role="alert" className="text-sm text-tone-critical-fg">
            {statusError}
          </p>
        )}

        {!voiding ? (
          <Button
            variant="secondary"
            destructive
            disabled={statusBusy}
            onClick={() => setVoiding(true)}
          >
            {copy.voidPanel.action}
          </Button>
        ) : (
          <div className="border-t border-border-1 pt-3">
            <p className="text-xs leading-5 text-text-2">{copy.voidPanel.explanation}</p>
            <label className="mt-3 block text-xs font-medium text-text-2">
              {copy.voidPanel.reasonLabel}
              <textarea
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={copy.voidPanel.placeholder}
                disabled={voidBusy}
                className={TEXTAREA_CLASS}
              />
            </label>
            {voidError && (
              <p role="alert" className="mt-2 text-sm text-tone-critical-fg">
                {voidError}
              </p>
            )}
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                disabled={voidBusy}
                onClick={() => {
                  setVoiding(false);
                  setVoidError(null);
                }}
              >
                {copy.actions.cancel}
              </Button>
              <Button variant="primary" destructive disabled={voidBusy} onClick={() => void submitVoid()}>
                {voidBusy ? copy.voidPanel.saving : copy.voidPanel.action}
              </Button>
            </div>
          </div>
        )}
      </div>
    </RightRailSection>
  );
}
