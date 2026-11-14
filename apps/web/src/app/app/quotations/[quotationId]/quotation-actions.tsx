'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { ConfirmDialog } from '@/components/confirm-dialog';
import type {
  QuotationApprovalContext,
  QuotationStatus,
} from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { formatQuotationMoney } from './quotation-page-localization';
import {
  buildQuotationApprovalModel,
  parseQuotationApprovalOperation,
  prepareQuotationApprovalOperation,
  type QuotationApprovalAction,
  type QuotationApprovalIntent,
  type QuotationApprovalOperation,
} from './quotation-approval-model';

export interface QuotationActionsCopy {
  approvalHeading: string;
  approvalRevision: string;
  approvalStatus: string;
  requestedBy: string;
  requestedAt: string;
  requestReason: string;
  policySnapshot: string;
  decidedBy: string;
  decisionReason: string;
  statusRequired: string;
  statusRequested: string;
  statusApproved: string;
  statusRejected: string;
  statusNotRequired: string;
  requestApproval: string;
  requesting: string;
  approve: string;
  approving: string;
  approveTitle: string;
  approveBody: string;
  reject: string;
  rejecting: string;
  rejectionReason: string;
  rejectionPlaceholder: string;
  rejectionRequired: string;
  cancel: string;
  selfDecisionBlocked: string;
  staleDecisionBlocked: string;
  waitingForDecision: string;
  retryAvailable: string;
  requestSucceeded: string;
  approveSucceeded: string;
  rejectSucceeded: string;
  actionFailed: string;
  invalidRequest: string;
  operationConflict: string;
  sessionExpired: string;
  forbidden: string;
  networkError: string;
  retryHint: string;
  recalculate: string;
  recalculating: string;
  revise: string;
  revising: string;
}

interface QuotationActionsProps {
  quotationId: string;
  quotationStatus: QuotationStatus;
  currentRevision: {
    revisionId: string;
    revisionNo: number;
    status: QuotationStatus;
  };
  currentRevisionSnapshotHash: string;
  approvalRequired: boolean;
  approvalState: string;
  approval: QuotationApprovalContext | null;
  user: {
    id: string;
    roles: string[];
    permissions: string[];
  };
  locale: Locale;
  copy: QuotationActionsCopy;
}

type PendingAction = 'revise' | 'pricing' | QuotationApprovalAction | null;

const DATE_LOCALE: Record<Locale, string> = {
  ru: 'ru-RU',
  en: 'en-GB',
  he: 'he-IL',
};

function approvalStatusLabel(
  state: string,
  copy: QuotationActionsCopy,
): string {
  if (state === 'requested') return copy.statusRequested;
  if (state === 'approved') return copy.statusApproved;
  if (state === 'rejected') return copy.statusRejected;
  if (state === 'not required') return copy.statusNotRequired;
  return copy.statusRequired;
}

function approvalStatusTone(state: string): string {
  if (state === 'approved') {
    return 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg';
  }
  if (state === 'rejected') {
    return 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg';
  }
  if (state === 'requested') {
    return 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg';
  }
  return 'border-tone-neutral-bd bg-tone-neutral-bg text-tone-neutral-fg';
}

export function QuotationActions({
  quotationId,
  quotationStatus,
  currentRevision,
  currentRevisionSnapshotHash,
  approvalRequired,
  approvalState,
  approval,
  user,
  locale,
  copy,
}: QuotationActionsProps) {
  const router = useRouter();
  const rejectionRef = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [confirmAction, setConfirmAction] = useState<'approve' | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [retryAvailable, setRetryAvailable] = useState(false);
  const model = useMemo(
    () =>
      buildQuotationApprovalModel({
        approvalRequired,
        approvalState,
        approval,
        currentRevision,
        quotationStatus,
        user,
      }),
    [
      approval,
      approvalRequired,
      approvalState,
      currentRevision,
      quotationStatus,
      user,
    ],
  );
  const storageKey = `quotation-approval:${user.id}:${quotationId}`;

  useEffect(() => {
    try {
      setRetryAvailable(
        Boolean(parseQuotationApprovalOperation(localStorage.getItem(storageKey))),
      );
    } catch {
      setRetryAvailable(false);
    }
  }, [storageKey]);

  useEffect(() => {
    if (rejectOpen) rejectionRef.current?.focus();
  }, [rejectOpen]);

  function readStoredOperation(): QuotationApprovalOperation | null {
    try {
      return parseQuotationApprovalOperation(localStorage.getItem(storageKey));
    } catch {
      return null;
    }
  }

  function storeOperation(operation: QuotationApprovalOperation | null): void {
    try {
      if (operation) localStorage.setItem(storageKey, JSON.stringify(operation));
      else localStorage.removeItem(storageKey);
    } catch {
      // Browser storage is a recovery aid; the server still enforces idempotency.
    }
    setRetryAvailable(Boolean(operation));
  }

  async function handleApprovalAction(
    action: QuotationApprovalAction,
    reason?: string,
  ) {
    const normalizedReason = reason?.trim();
    if (action === 'reject' && !normalizedReason) {
      setError(copy.rejectionRequired);
      rejectionRef.current?.focus();
      return;
    }

    const intent: QuotationApprovalIntent = {
      action,
      quotationId,
      revisionId: currentRevision.revisionId,
      revisionNo: currentRevision.revisionNo,
      ...(action === 'request'
        ? { revisionSnapshotHash: currentRevisionSnapshotHash }
        : {}),
      ...(normalizedReason ? { reason: normalizedReason } : {}),
    };
    const operation = prepareQuotationApprovalOperation(
      readStoredOperation(),
      intent,
    );
    storeOperation(operation);
    setPendingAction(action);
    setError(null);
    setNotice(null);

    const route =
      action === 'request'
        ? 'request-approval'
        : action === 'approve'
          ? 'approve'
          : 'reject-approval';

    try {
      const response = await fetch(`/api/quotations/${quotationId}/${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': operation.key,
        },
        body: JSON.stringify({
          revisionId: currentRevision.revisionId,
          revisionNo: currentRevision.revisionNo,
          ...(action === 'request'
            ? { revisionSnapshotHash: currentRevisionSnapshotHash }
            : {}),
          ...(normalizedReason ? { reason: normalizedReason } : {}),
        }),
      });
      const body = (await response.json().catch(() => null)) as
        | { code?: unknown; message?: unknown }
        | null;
      if (!response.ok) {
        setError(localizedApprovalError(body, response.status, action, locale, copy));
        if (response.status === 409) router.refresh();
        return;
      }

      storeOperation(null);
      setNotice(
        action === 'request'
          ? copy.requestSucceeded
          : action === 'approve'
            ? copy.approveSucceeded
            : copy.rejectSucceeded,
      );
      if (action === 'reject') {
        setRejectOpen(false);
        setRejectionReason('');
      }
      // Approval changes affect status, permissions, delivery readiness, and
      // revision controls across the whole server-rendered workspace. A hard
      // reload is the authoritative barrier here: a router refresh can race
      // the immediately preceding mutation and leave the acting approver on
      // the stale pending state even though the decision is already durable.
      window.location.reload();
    } catch {
      setError(copy.networkError);
    } finally {
      setPendingAction(null);
    }
  }

  async function handleStandardAction(action: 'revise' | 'pricing') {
    setPendingAction(action);
    setError(null);
    setNotice(null);
    const route =
      action === 'revise' ? 'create-revision' : 'recalculate-pricing';

    try {
      const response = await fetch(`/api/quotations/${quotationId}/${route}`, {
        method: 'POST',
      });
      const body = (await response.json().catch(() => null)) as
        | { message?: unknown }
        | null;
      if (!response.ok) {
        setError(
          localizedStandardActionError(body, response.status, locale, copy),
        );
        return;
      }
      // Revision and pricing mutations also replace server-owned controls and
      // commercial summaries. Reload so the acting user cannot keep working
      // against the previous revision after a successful response.
      window.location.reload();
    } catch {
      setError(copy.networkError);
    } finally {
      setPendingAction(null);
    }
  }

  const approvalRequestedAt = approval?.requestedAt
    ? new Intl.DateTimeFormat(DATE_LOCALE[locale], {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(approval.requestedAt))
    : null;

  return (
    <div className="grid gap-3" aria-busy={pendingAction !== null}>
      <ConfirmDialog
        open={confirmAction === 'approve'}
        title={copy.approveTitle}
        body={copy.approveBody}
        confirmLabel={copy.approve}
        cancelLabel={copy.cancel}
        onConfirm={() => {
          setConfirmAction(null);
          void handleApprovalAction('approve');
        }}
        onCancel={() => setConfirmAction(null)}
      />

      {(approvalRequired || approval) && (
        <section
          aria-labelledby="quotation-approval-heading"
          className="rounded-card border border-border-1 bg-surface-2 p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="quotation-approval-heading"
              className="text-sm font-semibold text-text-1"
            >
              {copy.approvalHeading}
            </h2>
            <span
              className={`rounded-tag border px-2 py-1 text-xs font-medium ${approvalStatusTone(approvalState)}`}
            >
              {approvalStatusLabel(approvalState, copy)}
            </span>
          </div>

          <dl className="mt-3 grid gap-x-4 gap-y-2 text-xs sm:grid-cols-2">
            <div>
              <dt className="text-text-3">{copy.approvalRevision}</dt>
              <dd className="mt-0.5 font-mono text-text-1">
                R{currentRevision.revisionNo}
              </dd>
            </div>
            <div>
              <dt className="text-text-3">{copy.approvalStatus}</dt>
              <dd className="mt-0.5 text-text-1">
                {approvalStatusLabel(approvalState, copy)}
              </dd>
            </div>
            {approval && (
              <>
                <div>
                  <dt className="text-text-3">{copy.requestedBy}</dt>
                  <dd className="mt-0.5 text-text-1">
                    {approval.requestedBy.displayName}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-3">{copy.requestedAt}</dt>
                  <dd className="mt-0.5 text-text-1">
                    {approvalRequestedAt}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-text-3">{copy.requestReason}</dt>
                  <dd className="mt-0.5 text-pretty text-text-1">
                    {approval.reasonSnapshot}
                  </dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-text-3">{copy.policySnapshot}</dt>
                  <dd className="mt-0.5 font-mono text-text-1">
                    {formatQuotationMoney(
                      /^[A-Z]{3}\s/.test(approval.policySnapshot.totalAmount)
                        ? approval.policySnapshot.totalAmount
                        : `${approval.policySnapshot.currencyCode} ${approval.policySnapshot.totalAmount}`,
                      locale,
                    )}{' '}· {copy.approvalRevision}{' '}
                    R{approval.revisionNo}
                  </dd>
                </div>
                {approval.decidedBy && (
                  <div>
                    <dt className="text-text-3">{copy.decidedBy}</dt>
                    <dd className="mt-0.5 text-text-1">
                      {approval.decidedBy.displayName}
                    </dd>
                  </div>
                )}
                {approval.decisionReason && (
                  <div>
                    <dt className="text-text-3">{copy.decisionReason}</dt>
                    <dd className="mt-0.5 text-text-1">
                      {approval.decisionReason}
                    </dd>
                  </div>
                )}
              </>
            )}
          </dl>

          {model.decisionBlock === 'self' && (
            <p className="mt-3 text-xs text-tone-attention-fg">
              {copy.selfDecisionBlocked}
            </p>
          )}
          {model.decisionBlock === 'stale' && (
            <p className="mt-3 text-xs text-tone-critical-fg">
              {copy.staleDecisionBlocked}
            </p>
          )}
          {approvalState === 'requested' && !model.hasApprovalAuthority && (
            <p className="mt-3 text-xs text-text-2">{copy.waitingForDecision}</p>
          )}
          {retryAvailable && (
            <p className="mt-3 text-xs text-tone-info-fg">{copy.retryAvailable}</p>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            {model.showRequestAction && (
              <Button
                variant="secondary"
                onClick={() => void handleApprovalAction('request')}
                disabled={!model.canRequest || pendingAction !== null}
              >
                {pendingAction === 'request'
                  ? copy.requesting
                  : copy.requestApproval}
              </Button>
            )}
            {model.showDecisionActions && (
              <>
                <Button
                  variant="primary"
                  onClick={() => setConfirmAction('approve')}
                  disabled={!model.canApprove || pendingAction !== null}
                >
                  {pendingAction === 'approve' ? copy.approving : copy.approve}
                </Button>
                <Button
                  destructive
                  onClick={() => setRejectOpen(true)}
                  disabled={!model.canReject || pendingAction !== null}
                  aria-expanded={rejectOpen}
                  aria-controls="quotation-rejection-form"
                >
                  {copy.reject}
                </Button>
              </>
            )}
          </div>

          {rejectOpen && model.showDecisionActions && (
            <form
              id="quotation-rejection-form"
              className="mt-3 border-t border-border-1 pt-3"
              onSubmit={(event) => {
                event.preventDefault();
                void handleApprovalAction('reject', rejectionReason);
              }}
            >
              <label
                htmlFor="quotation-rejection-reason"
                className="block text-xs font-medium text-text-1"
              >
                {copy.rejectionReason}
              </label>
              <textarea
                ref={rejectionRef}
                id="quotation-rejection-reason"
                rows={3}
                required
                value={rejectionReason}
                onChange={(event) => setRejectionReason(event.target.value)}
                placeholder={copy.rejectionPlaceholder}
                className="mt-1.5 w-full resize-y rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none placeholder:text-text-3 focus:border-accent focus:ring-2 focus:ring-accent-border"
              />
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="submit"
                  destructive
                  variant="primary"
                  disabled={
                    !model.canReject ||
                    !rejectionReason.trim() ||
                    pendingAction !== null
                  }
                >
                  {pendingAction === 'reject' ? copy.rejecting : copy.reject}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setRejectOpen(false);
                    setRejectionReason('');
                  }}
                  disabled={pendingAction !== null}
                >
                  {copy.cancel}
                </Button>
              </div>
            </form>
          )}
        </section>
      )}

      <div className="flex flex-wrap gap-2">
        {model.canManage && (
          <Button
            onClick={() => void handleStandardAction('pricing')}
            disabled={pendingAction !== null}
          >
            {pendingAction === 'pricing'
              ? copy.recalculating
              : copy.recalculate}
          </Button>
        )}
        {model.canManage && (
          <Button
            onClick={() => void handleStandardAction('revise')}
            disabled={pendingAction !== null}
          >
            {pendingAction === 'revise' ? copy.revising : copy.revise}
          </Button>
        )}
      </div>

      {notice && (
        <p
          role="status"
          className="rounded-input border border-tone-success-bd bg-tone-success-bg px-3 py-2 text-sm text-tone-success-fg"
        >
          {notice}
        </p>
      )}
      {error && (
        <div
          role="alert"
          className="rounded-input border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-sm text-tone-critical-fg"
        >
          <p>{error}</p>
          {retryAvailable && <p className="mt-1 text-xs">{copy.retryHint}</p>}
        </div>
      )}
    </div>
  );
}

function safeServerMessage(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 1000) return null;
  return /[<>\u0000-\u001f\u007f]/.test(value) ? null : value;
}

function localizedStandardActionError(
  payload: { message?: unknown } | null,
  status: number,
  locale: Locale,
  copy: QuotationActionsCopy,
): string {
  if (status === 401) return copy.sessionExpired;
  if (status === 403) return copy.forbidden;
  const englishFallback = locale === 'en' ? safeServerMessage(payload?.message) : null;
  return englishFallback ?? copy.actionFailed;
}

export function localizedApprovalError(
  payload: { code?: unknown; message?: unknown } | null,
  status: number,
  action: QuotationApprovalAction,
  locale: Locale,
  copy: QuotationActionsCopy,
): string {
  const code = typeof payload?.code === 'string' ? payload.code : null;
  if (
    code === 'QUOTATION_APPROVAL_STALE_REVISION' ||
    code === 'QUOTATION_APPROVAL_STALE_SNAPSHOT' ||
    code === 'QUOTATION_APPROVAL_CONTENT_CHANGED' ||
    code === 'STALE_QUOTATION_REVISION'
  ) {
    return copy.staleDecisionBlocked;
  }
  if (code === 'IDEMPOTENCY_CONFLICT' || code === 'IDEMPOTENCY_KEY_INVALID') {
    return copy.operationConflict;
  }
  if (
    code === 'QUOTATION_APPROVAL_REASON_INVALID' ||
    code === 'QUOTATION_APPROVAL_REQUEST_INVALID'
  ) {
    return copy.invalidRequest;
  }
  if (status === 401) return copy.sessionExpired;
  if (status === 403) {
    return action === 'request' ? copy.forbidden : copy.selfDecisionBlocked;
  }
  const englishFallback = locale === 'en' ? safeServerMessage(payload?.message) : null;
  return englishFallback ?? copy.actionFailed;
}
