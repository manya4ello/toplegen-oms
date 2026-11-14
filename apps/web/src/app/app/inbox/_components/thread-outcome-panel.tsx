'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Dict } from '@/lib/i18n';

type OutcomeCopy = Dict['pages']['inbox']['outcome'];

interface OutcomeErrorBody {
  code?: string;
  message?: string;
  reasonCode?: string;
  dependency?: { entityType?: string; entityId?: string | null };
  currentStatus?: string;
}

export function classifyOutcomeError(
  status: number,
  body: OutcomeErrorBody,
): 'protected' | 'stale' | 'failed' {
  if (status === 409 && body.code === 'INBOX_OUTCOME_PROTECTED_DEPENDENCY') {
    return 'protected';
  }
  if (status === 409 && body.code === 'INBOX_OUTCOME_VERSION_CONFLICT') {
    return 'stale';
  }
  return 'failed';
}

export function ThreadOutcomePanel({
  threadId,
  version,
  linkedEntityType,
  linkedEntityId,
  controlledTaskId,
  canWrite,
  nextHref,
  currentHref,
  copy,
  instance,
}: {
  threadId: string;
  version: string;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  controlledTaskId?: string | null;
  canWrite: boolean;
  nextHref: string;
  currentHref: string;
  copy: OutcomeCopy;
  instance: 'narrow' | 'wide';
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<
    'idle' | 'success' | 'protected' | 'stale' | 'failed'
  >('idle');
  const [dependency, setDependency] = useState<OutcomeErrorBody['dependency']>();
  const taskId =
    controlledTaskId ?? (linkedEntityType === 'task' ? linkedEntityId : null);

  async function setNoActionRequired() {
    setPending(true);
    setResult('idle');
    setDependency(undefined);
    try {
      const response = await fetch(
        `/api/proxy/inbox/threads/${encodeURIComponent(threadId)}/outcome`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `inbox-outcome-${threadId}-${version}`,
          },
          body: JSON.stringify({
            outcome: 'no_action_required',
            expectedVersion: version,
            reasonCode: 'user_no_action_required',
          }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as OutcomeErrorBody;
      if (!response.ok) {
        const kind = classifyOutcomeError(response.status, body);
        setResult(kind);
        setDependency(body.dependency);
        return;
      }
      setResult('success');
      router.replace(nextHref);
      router.refresh();
    } catch {
      setResult('failed');
    } finally {
      setPending(false);
    }
  }

  const headingId = `thread-outcome-${threadId}-${instance}`;
  return (
    <section
      aria-labelledby={headingId}
      className="border-b border-border-1 bg-surface px-4 py-4 xl:border-b-0"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-text-3">
            {copy.eyebrow}
          </p>
          <h2
            id={headingId}
            className="mt-1 text-[14px] font-semibold text-text-1"
          >
            {copy.heading}
          </h2>
        </div>
        <span className="rounded-full bg-accent-tint px-2 py-1 text-[10px] font-semibold text-accent">
          {copy.toplegenOnly}
        </span>
      </div>
      <p className="mt-1 text-[11.5px] leading-5 text-text-3">{copy.explanation}</p>

      <div className="mt-3 grid gap-2">
        <a
          href="#inbox-composer-textarea"
          className="rounded-input bg-accent px-3 py-2 text-center text-[12px] font-semibold text-text-inverse transition hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {copy.reply}
        </a>
        <Link
          href={`/app/inbox/${encodeURIComponent(threadId)}#inbox-side-rail-link-section`}
          className="rounded-input border border-border-1 bg-surface px-3 py-2 text-center text-[12px] font-medium text-text-1 transition hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {copy.linkWork}
        </Link>
        {taskId ? (
          <Link
            href={`/app/my-tasks/${encodeURIComponent(taskId)}`}
            className="rounded-input border border-border-1 bg-surface px-3 py-2 text-center text-[12px] font-medium text-text-1 transition hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {copy.openTaskToWait}
          </Link>
        ) : (
          <p className="px-1 text-[10.5px] leading-4 text-text-3">{copy.waitNeedsTask}</p>
        )}
      </div>

      <div className="mt-4 border-t border-border-1 pt-3">
        {!confirming ? (
          <button
            type="button"
            disabled={!canWrite}
            onClick={() => setConfirming(true)}
            className="w-full rounded-input border border-tone-warning-bd bg-tone-warning-bg px-3 py-2 text-[12px] font-semibold text-tone-warning-fg transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copy.noAction}
          </button>
        ) : (
          <div className="space-y-2" role="group" aria-label={copy.confirmTitle}>
            <p className="text-[12px] font-semibold text-text-1">{copy.confirmTitle}</p>
            <ul className="space-y-1 text-[11px] leading-4 text-text-2">
              <li>• {copy.localArchiveEffect}</li>
              <li>• {taskId ? copy.autoTaskEffect : copy.noTaskEffect}</li>
              <li>• {copy.providerUnaffected}</li>
            </ul>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => void setNoActionRequired()}
                className="flex-1 rounded-input bg-accent px-3 py-2 text-[12px] font-semibold text-text-inverse transition hover:bg-accent-hover disabled:opacity-50"
              >
                {pending ? copy.busy : copy.confirm}
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setConfirming(false);
                  setResult('idle');
                }}
                className="rounded-input border border-border-1 bg-surface px-3 py-2 text-[12px] font-medium text-text-2 hover:bg-hover"
              >
                {copy.cancel}
              </button>
            </div>
          </div>
        )}

        <div aria-live="polite" className="mt-2 text-[11px] leading-4">
          {result === 'success' ? (
            <p className="text-tone-success-fg">{copy.success}</p>
          ) : null}
          {result === 'protected' ? (
            <p className="text-tone-critical-fg">
              {copy.protected}
              {dependency?.entityType === 'task' && dependency.entityId ? (
                <>
                  {' '}
                  <Link className="underline" href={`/app/my-tasks/${dependency.entityId}`}>
                    {copy.openProtectedTask}
                  </Link>
                </>
              ) : null}
            </p>
          ) : null}
          {result === 'stale' ? (
            <p className="text-tone-warning-fg">
              {copy.stale}{' '}
              <Link className="underline" href={currentHref}>{copy.reload}</Link>
            </p>
          ) : null}
          {result === 'failed' ? (
            <p className="text-tone-critical-fg">{copy.failed}</p>
          ) : null}
        </div>
      </div>
    </section>
  );
}
