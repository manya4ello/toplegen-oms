'use client';

import { useRouter } from 'next/navigation';
import { StatusBadge } from '@/components/status-badge';
import { ResidualErasurePanel } from './residual-erasure-panel';
import { useLegacyMutationRecovery } from '@/lib/legacy-mutation-recovery';
import { LegacyMutationNotice } from '@/components/legacy-mutation-notice';

import { useLocale } from '@/components/providers';
import { ERASURE_JOBS_COPY, ERASURE_DATE_LOCALE, erasureLabel, type ErasureStatus, type ErasureScope } from './erasure-jobs-copy';


interface ErasureJobDto {
  id: string;
  tenantId: string;
  dsarId?: string;
  targetUserId?: string;
  targetEmail: string;
  status: ErasureStatus;
  erasureScope: ErasureScope[];
  completedAt?: string;
  errorJson?: unknown;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
}

const SCOPE_CLASSES: Record<ErasureScope, string> = {
  email_logs: 'bg-slate-100 text-slate-600 border border-slate-200',
  auth_user: 'bg-violet-50 text-violet-700 border border-violet-200',
  crm_contacts: 'bg-cyan-50 text-cyan-700 border border-cyan-200',
  audit_actor: 'bg-slate-100 text-slate-600 border border-slate-200',
};

function extractErrorMessage(errorJson: unknown, unknownError: string): string {
  if (!errorJson) return unknownError;
  if (typeof errorJson === 'string') return errorJson;
  if (typeof errorJson === 'object') {
    const obj = errorJson as Record<string, unknown>;
    if (typeof obj['message'] === 'string') return obj['message'];
    if (typeof obj['error'] === 'string') return obj['error'];
  }
  return JSON.stringify(errorJson);
}

function ErasureJobCard({ job, actorId }: { job: ErasureJobDto; actorId: string }) {
  const router = useRouter();
  const { locale } = useLocale();
  const copy = ERASURE_JOBS_COPY[locale];
  const recovery = useLegacyMutationRecovery({ tenantId: job.tenantId, actorId, resource: 'erasure', id: job.id });
  const isPending = recovery.busy;

  async function handleExecute() {
    if (recovery.blocked) return;
    const confirmed = window.confirm(
      copy.confirm(job.targetEmail),
    );
    if (!confirmed) return;

    const succeeded = await recovery.run(`/api/compliance/erasure/${encodeURIComponent(job.id)}/execute`, {}, job.status, 'completed', data => {
      const result = data as { id?: unknown; tenantId?: unknown; status?: unknown } | null;
      return result?.id === job.id && result.tenantId === job.tenantId && result.status === 'completed';
    });
    if (succeeded) router.refresh();
  }

  async function checkStatus() {
    await recovery.check(`/api/compliance/erasure/${encodeURIComponent(job.id)}`, data => {
      const result = data as { id?: unknown; tenantId?: unknown; status?: unknown } | null;
      return result?.id === job.id && result.tenantId === job.tenantId && typeof result.status === 'string' && Object.prototype.hasOwnProperty.call(copy.status, result.status) ? result.status : null;
    });
  }

  return (
    <div data-legacy-resource={`erasure:${job.id}`} className="min-w-0 rounded-[var(--r-4)] border border-[var(--border-1)] bg-[var(--bg-surface)] p-4">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 break-all font-mono text-xs text-slate-500">
              <bdi>{job.targetEmail}</bdi>
            </p>
            <StatusBadge value={job.status} labelMap={{ [job.status]: erasureLabel(copy.status, job.status, copy.unknownStatus) }} />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {job.erasureScope.map((scope) => (
              <span
                key={scope}
                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${SCOPE_CLASSES[scope] ?? SCOPE_CLASSES.audit_actor}`}
              >
                {erasureLabel(copy.scope, scope, copy.unknownScope)}
              </span>
            ))}
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-600">
            {job.dsarId ? (
              <span>
                DSAR:{' '}
                <span className="font-mono text-xs text-slate-800" title={job.dsarId}>
                  <bdi>{job.dsarId.slice(0, 8)}&hellip;</bdi>
                </span>
              </span>
            ) : null}
            <span className="min-w-0 break-all">{copy.requestedBy}: <bdi>{job.requestedBy}</bdi></span>
            <span>{copy.created}: <bdi>{new Date(job.createdAt).toLocaleString(ERASURE_DATE_LOCALE[locale])}</bdi></span>
            {job.completedAt ? (
              <span>{copy.completed}: <bdi>{new Date(job.completedAt).toLocaleString(ERASURE_DATE_LOCALE[locale])}</bdi></span>
            ) : null}
          </div>
        </div>

        {job.status === 'pending' ? (
          <div className="flex shrink-0 flex-col gap-2">
            <button
              type="button"
              disabled={recovery.blocked}
              onClick={handleExecute}
              className="rounded-full bg-rose-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPending ? copy.executing : copy.execute}
            </button>
          </div>
        ) : null}
      </div>

      <LegacyMutationNotice {...recovery} currentStatus={recovery.currentStatus ? erasureLabel(copy.status, recovery.currentStatus, copy.unknownStatus) : null} onCheck={() => void checkStatus()} />

      {job.status === 'failed' && job.errorJson ? (
        <div className="mt-4 rounded-lg bg-rose-50 border border-rose-200 px-4 py-3 text-sm text-rose-700">
          <p className="font-medium">{copy.errorDetail}</p>
          <p className="mt-1">{extractErrorMessage(job.errorJson, copy.unknownError)}</p>
        </div>
      ) : null}
      {job.status !== 'in_progress' && <ResidualErasurePanel key={`${actorId}:${job.id}`} jobId={job.id} actorId={actorId} />}
    </div>
  );
}

interface ErasureJobsListProps {
  items: ErasureJobDto[];
  actorId: string;
}

export function ErasureJobsList({ items, actorId }: ErasureJobsListProps) {
  const { locale } = useLocale();
  const copy = ERASURE_JOBS_COPY[locale];
  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-10 text-center shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
        <p className="text-sm text-slate-500">{copy.empty}</p>
      </div>
    );
  }

  return (
    <section className="grid min-w-0 grid-cols-1 gap-4">
      {items.map((job) => (
        <ErasureJobCard key={job.id} job={job} actorId={actorId} />
      ))}
    </section>
  );
}
