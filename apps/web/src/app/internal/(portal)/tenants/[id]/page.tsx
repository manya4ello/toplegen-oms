// FEAT-092 — internal Tenant detail (Brief 6).
// Server component: fetches tenant + lifecycle log, parses ?tab= from URL,
// renders tabs + side rail. Per-tab content is plain JSX inline; client
// components only for forms / mutations.

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import {
  TenantStatusForm,
  TenantExtendTrialForm,
  TenantDeleteButton,
  TenantFreezeButton,
  TenantQuotaForm,
  TenantRegionForm,
} from './tenant-actions';
import { TenantTabs, type TenantTab } from './tenant-tabs';
import { TenantSideRail } from './tenant-side-rail';
import { TenantStatusPill, TenantPlanPill } from '../tenant-pills';

interface TenantDetail {
  id: string;
  name: string;
  slug: string;
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
  plan: string;
  status: string;
  onboardingCompleted: boolean;
  trialEndsAt: string | null;
  isTestTenant: boolean;
  frozenAt: string | null;
  frozenById: string | null;
  createdAt: string;
  updatedAt: string;
  userCount: number;
  portalUserCount: number;
  pendingInvites: number;
  lastLoginAt: string | null;
  lastLoginUser: string | null;
  emailConfigured: boolean;
  storageQuotaBytes: number;
  storageUsedBytes: number;
  governingLaw?: string | null;
  dpaRequired?: boolean;
  euCustomer?: boolean;
  californiaRisk?: boolean;
  aiEnabled?: boolean;
  aiConsentGivenAt?: string | null;
  defaultDocumentLanguage?: string;
}

interface LifecycleLogEntry {
  id: string;
  tenantId: string;
  tenantName: string;
  event: string;
  actorId: string;
  actorType: string;
  actorEmail: string;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> };

export async function generateMetadata({ params }: Props) {
  const { id } = await params;
  return { title: `Tenant ${id.slice(0, 8)} | Toplegen Internal` };
}

const VALID_TABS: TenantTab[] = ['overview', 'usage', 'configuration', 'lifecycle', 'danger'];

export default async function TenantDetailPage({ params, searchParams }: Props) {
  const { id } = await params;
  const sp = await searchParams;
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  let tenant: TenantDetail | null = null;
  try {
    const data = await apiFetch<{ item: TenantDetail }>(`/admin/tenants/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    tenant = data.item;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }

  if (!tenant) notFound();

  let lifecycleLog: LifecycleLogEntry[] = [];
  try {
    const data = await apiFetch<{ items: LifecycleLogEntry[] }>(
      `/admin/tenants/${id}/lifecycle-log`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    lifecycleLog = data.items;
  } catch {
    // ignore — side rail will show empty state
  }

  // Decode the internal-portal JWT to get actor role. Format is custom
  // 2-part `<base64url-payload>.<signature>` (NOT standard 3-part JWT
  // `header.payload.signature`), so the payload is at index 0, not 1.
  // The previous index-1 read picked up the signature, JSON.parse threw,
  // and actorRole silently fell back to 'staff' — locking out real
  // super_admins from the Region/Danger forms.
  let actorRole = 'staff';
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8')) as { role?: string };
    actorRole = payload.role ?? 'staff';
  } catch { /* ignore */ }

  const isSuperAdmin = actorRole === 'super_admin';

  const rawTab = sp.tab as TenantTab | undefined;
  const activeTab: TenantTab = rawTab && VALID_TABS.includes(rawTab) ? rawTab : 'overview';
  // Force overview if user landed on `?tab=danger` without permission
  const renderTab: TenantTab = activeTab === 'danger' && !isSuperAdmin ? 'overview' : activeTab;

  // Captured once for stable trial-aging math during render. The page is a
  // server component so this runs per-request; client components below get a
  // fresh stable value each render.
  const now = new Date().getTime();

  return (
    <main className="min-h-full px-7 py-6" style={{ background: 'var(--bg-canvas)' }}>
      <div className="mb-4">
        <Link
          href="/internal/tenants"
          className="inline-flex items-center gap-1 text-xs"
          style={{ color: 'var(--text-3)' }}
        >
          ← All tenants
        </Link>
      </div>

      <header className="mb-5 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p
            className="mb-1 font-mono text-[10px] uppercase"
            style={{ color: 'var(--text-3)', letterSpacing: '0.22em' }}
          >
            Tenant
          </p>
          <h1 className="truncate text-[22px] font-semibold" style={{ letterSpacing: '-0.02em' }}>
            {tenant.name}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-3)' }}>
            <span className="font-mono">{tenant.slug}</span>
            <span aria-hidden>·</span>
            <span className="font-mono">{tenant.id.slice(0, 8)}</span>
            <span aria-hidden>·</span>
            <TenantStatusPill status={tenant.status} frozen={!!tenant.frozenAt} />
            <TenantPlanPill plan={tenant.plan} />
            {tenant.isTestTenant && (
              <span
                className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
                style={{ background: 'var(--tone-attention-bg)', color: 'var(--tone-attention-fg)' }}
              >
                Test tenant
              </span>
            )}
          </div>
        </div>
      </header>

      <div className="mb-5">
        <TenantTabs active={renderTab} isSuperAdmin={isSuperAdmin} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0">
          {renderTab === 'overview' && <OverviewTab tenant={tenant} />}
          {renderTab === 'usage' && <UsageTab tenant={tenant} />}
          {renderTab === 'configuration' && <ConfigurationTab tenant={tenant} isSuperAdmin={isSuperAdmin} />}
          {renderTab === 'lifecycle' && <LifecycleTab logs={lifecycleLog} />}
          {renderTab === 'danger' && (
            <DangerTab tenant={tenant} isSuperAdmin={isSuperAdmin} />
          )}
        </div>

        <TenantSideRail tenant={tenant} lifecycleLog={lifecycleLog} now={now} />
      </div>
    </main>
  );
}

function Card({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <div
      className="rounded-[10px] mb-3"
      style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
    >
      {title && (
        <div
          className="px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          <h2 className="text-[13px] font-semibold">{title}</h2>
        </div>
      )}
      <div className="p-4">{children}</div>
    </div>
  );
}

function FieldRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[160px_1fr] items-center gap-3 py-2 border-b last:border-0" style={{ borderColor: 'var(--border-1)' }}>
      <span className="text-[11.5px] uppercase font-medium" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
        {label}
      </span>
      <span className="text-[13px]" style={{ color: 'var(--text-1)' }}>
        {value}
      </span>
    </div>
  );
}

function OverviewTab({ tenant }: { tenant: TenantDetail }) {
  return (
    <Card title="Identity">
      <FieldRow label="ID" value={<span className="font-mono text-xs">{tenant.id}</span>} />
      <FieldRow label="Slug" value={<span className="font-mono text-xs">{tenant.slug || '—'}</span>} />
      <FieldRow label="Country" value={tenant.country} />
      <FieldRow label="Locale" value={tenant.defaultLocale.toUpperCase()} />
      <FieldRow label="Default currency" value={tenant.defaultCurrency} />
      <FieldRow
        label="Trial ends"
        value={tenant.trialEndsAt ? new Date(tenant.trialEndsAt).toLocaleDateString('en-GB') : '—'}
      />
      <FieldRow
        label="Onboarding"
        value={tenant.onboardingCompleted ? 'Completed' : 'Pending'}
      />
      <FieldRow
        label="Created"
        value={new Date(tenant.createdAt).toLocaleString('en-GB', {
          day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
        })}
      />
    </Card>
  );
}

function UsageTab({ tenant }: { tenant: TenantDetail }) {
  const usedMB = Math.round(Number(tenant.storageUsedBytes) / 1048576);
  const quotaMB = Math.round(Number(tenant.storageQuotaBytes) / 1048576);
  const pct = quotaMB > 0 ? Math.round((usedMB / quotaMB) * 100) : 0;
  const barColor = pct >= 100 ? 'var(--tone-critical-fg)' : pct >= 90 ? '#f59e0b' : '#10b981';

  return (
    <Card title="Usage">
      <FieldRow label="Internal users" value={<span className="font-mono tabular-nums">{tenant.userCount}</span>} />
      <FieldRow label="Portal users" value={<span className="font-mono tabular-nums">{tenant.portalUserCount}</span>} />
      <FieldRow
        label="Pending invites"
        value={<span className="font-mono tabular-nums">{tenant.pendingInvites}</span>}
      />
      <FieldRow
        label="Last login"
        value={
          tenant.lastLoginAt
            ? `${new Date(tenant.lastLoginAt).toLocaleDateString('en-GB')} — ${tenant.lastLoginUser ?? '—'}`
            : 'Never'
        }
      />
      <FieldRow
        label="Storage"
        value={
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline gap-2">
              <span className="font-mono tabular-nums">{usedMB} MB</span>
              <span style={{ color: 'var(--text-3)' }}>of {quotaMB} MB</span>
              <span className="font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>({pct}%)</span>
            </div>
            <div className="h-1.5 w-full max-w-[300px] overflow-hidden rounded-full" style={{ background: 'var(--bg-surface-2)' }}>
              <span className="block h-full rounded-full" style={{ width: `${Math.min(100, pct)}%`, background: barColor }} />
            </div>
          </div>
        }
      />
    </Card>
  );
}

function ConfigurationTab({ tenant, isSuperAdmin }: { tenant: TenantDetail; isSuperAdmin: boolean }) {
  return (
    <>
      <TenantRegionForm tenant={tenant} isSuperAdmin={isSuperAdmin} />

      <Card title="Communication">
        <FieldRow
          label="Email"
          value={
            <span
              className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
              style={
                tenant.emailConfigured
                  ? { background: 'var(--tone-success-bg)', color: 'var(--tone-success-fg)' }
                  : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }
              }
            >
              {tenant.emailConfigured ? 'Configured' : 'Not set up'}
            </span>
          }
        />
        <FieldRow label="Default document language" value={(tenant.defaultDocumentLanguage ?? 'ru').toUpperCase()} />
      </Card>

      <Card title="Compliance">
        <FieldRow label="Governing law" value={tenant.governingLaw ?? '—'} />
        <FieldRow label="EU customer" value={tenant.euCustomer ? 'Yes' : 'No'} />
        <FieldRow label="DPA required" value={tenant.dpaRequired ? 'Yes' : 'No'} />
        <FieldRow label="California risk" value={tenant.californiaRisk ? 'Yes' : 'No'} />
      </Card>

      <Card title="AI">
        <FieldRow
          label="AI enabled"
          value={
            <span
              className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
              style={
                tenant.aiEnabled
                  ? { background: 'var(--tone-purple-bg)', color: 'var(--tone-purple-fg)' }
                  : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }
              }
            >
              {tenant.aiEnabled ? 'On' : 'Off'}
            </span>
          }
        />
        {tenant.aiConsentGivenAt && (
          <FieldRow
            label="Consent given"
            value={new Date(tenant.aiConsentGivenAt).toLocaleString('en-GB', {
              day: '2-digit', month: 'short', year: 'numeric',
            })}
          />
        )}
      </Card>
    </>
  );
}

const EVENT_LABEL: Record<string, { label: string; bg: string; fg: string }> = {
  frozen:            { label: 'Frozen',        bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' },
  reactivated:       { label: 'Reactivated',   bg: 'var(--tone-success-bg)',  fg: 'var(--tone-success-fg)' },
  deleted_permanent: { label: 'Deleted',       bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' },
  trial_expired:     { label: 'Trial expired', bg: 'var(--tone-attention-bg)', fg: 'var(--tone-attention-fg)' },
  trial_extended:    { label: 'Trial extended', bg: 'var(--tone-success-bg)',  fg: 'var(--tone-success-fg)' },
  status_changed:    { label: 'Status changed', bg: 'var(--tone-neutral-bg)',  fg: 'var(--tone-neutral-fg)' },
  plan_changed:      { label: 'Plan changed',  bg: 'var(--tone-purple-bg)',   fg: 'var(--tone-purple-fg)' },
};

function LifecycleTab({ logs }: { logs: LifecycleLogEntry[] }) {
  if (logs.length === 0) {
    return (
      <Card>
        <p className="py-6 text-center text-sm" style={{ color: 'var(--text-3)' }}>
          No lifecycle events yet.
        </p>
      </Card>
    );
  }

  return (
    <Card title="Lifecycle log">
      <ul className="divide-y" style={{ borderColor: 'var(--border-1)' }}>
        {logs.map((log) => {
          const ev = EVENT_LABEL[log.event] ?? {
            label: log.event,
            bg: 'var(--tone-neutral-bg)',
            fg: 'var(--tone-neutral-fg)',
          };
          return (
            <li key={log.id} className="flex items-start gap-3 py-3 text-[13px]">
              <span
                className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
                style={{ background: ev.bg, color: ev.fg }}
              >
                {ev.label}
              </span>
              <div className="min-w-0 flex-1">
                <div style={{ color: 'var(--text-1)' }}>
                  by <span className="font-medium">{log.actorEmail}</span>
                  <span className="ms-1" style={{ color: 'var(--text-3)' }}>
                    ({log.actorType.replace(/_/g, ' ')})
                  </span>
                </div>
                <div className="font-mono text-[11px]" style={{ color: 'var(--text-4)' }}>
                  {new Date(log.createdAt).toLocaleString('en-GB', {
                    day: '2-digit', month: 'short', year: 'numeric',
                    hour: '2-digit', minute: '2-digit',
                  })}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function DangerTab({ tenant, isSuperAdmin }: { tenant: TenantDetail; isSuperAdmin: boolean }) {
  if (!isSuperAdmin) {
    return (
      <Card>
        <p className="py-6 text-center text-sm" style={{ color: 'var(--text-3)' }}>
          Danger zone is restricted to super_admin accounts.
        </p>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      <div
        className="rounded-[10px] p-3"
        style={{
          background: 'var(--tone-attention-bg)',
          border: '1px solid var(--tone-attention-bd)',
          color: 'var(--tone-attention-fg)',
        }}
      >
        <p className="text-[12.5px] font-medium">
          ⚠ Destructive actions. Changes are audited and may be irreversible.
        </p>
      </div>

      <TenantExtendTrialForm tenant={tenant} isSuperAdmin={isSuperAdmin} />
      <TenantStatusForm tenant={tenant} isSuperAdmin={isSuperAdmin} />
      <TenantQuotaForm tenant={tenant} isSuperAdmin={isSuperAdmin} />
      <TenantFreezeButton tenant={tenant} isSuperAdmin={isSuperAdmin} />
      <TenantDeleteButton tenant={tenant} isSuperAdmin={isSuperAdmin} />
    </div>
  );
}
