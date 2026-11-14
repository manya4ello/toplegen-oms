// FEAT-092 — sticky side rail on tenant detail. Quick stats card + last 5
// lifecycle events, designed to be visible regardless of which tab is open.

import { TrialAging } from '../tenant-pills';

interface TenantSummary {
  userCount: number;
  portalUserCount: number;
  storageQuotaBytes: number;
  storageUsedBytes: number;
  lastLoginAt: string | null;
  lastLoginUser: string | null;
  trialEndsAt: string | null;
}

interface LifecycleLogEntry {
  id: string;
  event: string;
  actorEmail: string;
  createdAt: string;
}

interface Props {
  tenant: TenantSummary;
  lifecycleLog: LifecycleLogEntry[];
  /** Captured at server render time for stable TrialAging calc. */
  now: number;
}

const EVENT_LABEL: Record<string, string> = {
  frozen: 'Frozen',
  reactivated: 'Reactivated',
  deleted_permanent: 'Deleted',
  trial_expired: 'Trial expired',
  plan_changed: 'Plan changed',
};

const EVENT_DOT: Record<string, string> = {
  frozen: '#ef4444',
  reactivated: '#10b981',
  deleted_permanent: '#7f1d1d',
  trial_expired: '#f59e0b',
  plan_changed: '#8b5cf6',
};

export function TenantSideRail({ tenant, lifecycleLog, now }: Props) {
  const usedMB = Math.round(Number(tenant.storageUsedBytes) / 1048576);
  const quotaMB = Math.round(Number(tenant.storageQuotaBytes) / 1048576);
  const pct = quotaMB > 0 ? Math.min(100, Math.round((usedMB / quotaMB) * 100)) : 0;
  const pctTone =
    pct >= 100 ? { bg: 'var(--tone-critical-fg)', tx: 'var(--tone-critical-fg)' } :
    pct >= 90  ? { bg: '#f59e0b',                  tx: '#a06004' } :
                 { bg: '#10b981',                  tx: 'var(--text-1)' };

  return (
    <aside className="space-y-3">
      <div
        className="rounded-[10px] p-3.5"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        <h3 className="mb-2.5 text-[11px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.07em' }}>
          Quick stats
        </h3>
        <dl className="space-y-2 text-[12.5px]">
          <Row label="Users">
            <span className="font-mono tabular-nums" style={{ color: 'var(--text-1)' }}>
              {tenant.userCount} internal · {tenant.portalUserCount} portal
            </span>
          </Row>
          <Row label="Storage">
            <div className="flex items-center gap-2">
              <span className="tabular-nums font-medium" style={{ color: pctTone.tx }}>
                {pct}%
              </span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>
                {usedMB} / {quotaMB} MB
              </span>
            </div>
            <div className="mt-1.5 h-1 overflow-hidden rounded-full" style={{ background: 'var(--bg-surface-2)' }}>
              <span
                className="block h-full rounded-full"
                style={{ width: `${pct}%`, background: pctTone.bg }}
              />
            </div>
          </Row>
          <Row label="Trial">
            <TrialAging trialEndsAt={tenant.trialEndsAt} now={now} />
          </Row>
          <Row label="Last login">
            {tenant.lastLoginAt ? (
              <div className="text-[12px]">
                <div style={{ color: 'var(--text-1)' }}>{tenant.lastLoginUser ?? '—'}</div>
                <div className="font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>
                  {new Date(tenant.lastLoginAt).toLocaleDateString('en-GB')}
                </div>
              </div>
            ) : (
              <span style={{ color: 'var(--text-4)' }}>Never</span>
            )}
          </Row>
        </dl>
      </div>

      <div
        className="rounded-[10px]"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        <div
          className="px-3.5 py-2.5"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          <h3 className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.07em' }}>
            Recent activity
          </h3>
        </div>
        <div className="p-1.5">
          {lifecycleLog.length === 0 ? (
            <div className="px-2 py-3 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
              No lifecycle events yet.
            </div>
          ) : (
            <ul className="space-y-1">
              {lifecycleLog.slice(0, 5).map((log) => (
                <li
                  key={log.id}
                  className="flex items-start gap-2 px-2 py-1.5 text-[12px]"
                >
                  <span
                    aria-hidden
                    className="mt-1 inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ background: EVENT_DOT[log.event] ?? 'var(--text-4)' }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate" style={{ color: 'var(--text-1)' }}>
                      {EVENT_LABEL[log.event] ?? log.event}
                    </div>
                    <div className="font-mono text-[10.5px]" style={{ color: 'var(--text-4)' }}>
                      {log.actorEmail} · {new Date(log.createdAt).toLocaleDateString('en-GB')}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </aside>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="mb-0.5 text-[10.5px] uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
        {label}
      </dt>
      <dd>{children}</dd>
    </div>
  );
}
