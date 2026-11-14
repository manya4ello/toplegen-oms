'use client';

// FEAT-094 — applications list with tabs (Pending / Approved / Rejected / All),
// DataTable rendering, and inline Approve / Reject actions on pending rows.
// On approve success we open the SecretLinkModal showing the temp password —
// it's a single-show secret, modal does NOT auto-close.

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { ModalShell, SecretLinkModal } from '../staff/modals';

interface ApplicationItem {
  id: string;
  email: string;
  companyName: string;
  country: string;
  locale: string;
  status: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  rejectReason: string | null;
  tenantId: string | null;
  createdAt: string;
}

const TABS: Array<{ id: string; label: string }> = [
  { id: 'pending',  label: 'Pending' },
  { id: 'approved', label: 'Approved' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'all',      label: 'All' },
];

interface Props {
  applications: ApplicationItem[];
  pendingCount: number;
}

export function ApplicationsList({ applications, pendingCount }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectFor, setRejectFor] = useState<ApplicationItem | null>(null);
  // FEAT-099 — approve is irreversible (creates tenant + admin user); show a
  // confirm modal first instead of acting on the inline click.
  const [approveFor, setApproveFor] = useState<ApplicationItem | null>(null);
  const [approveResult, setApproveResult] = useState<{
    app: ApplicationItem;
    tempPassword: string;
    tenantId: string;
  } | null>(null);

  const activeTab = (params.get('tab') ?? 'pending').toLowerCase();
  const filtered = activeTab === 'all'
    ? applications
    : applications.filter((a) => a.status === activeTab);

  async function handleApprove(app: ApplicationItem) {
    setBusyId(app.id);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/applications/${app.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        tenantId?: string;
        tempPassword?: string;
        message?: string;
      };
      if (!res.ok || !data.tempPassword || !data.tenantId) {
        setError(data.message ?? 'Failed to approve');
        return;
      }
      setApproveFor(null);
      setApproveResult({ app, tempPassword: data.tempPassword, tenantId: data.tenantId });
      router.refresh();
    } catch {
      setError('Network error');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(app: ApplicationItem, reason: string) {
    setBusyId(app.id);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/applications/${app.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        setError(data.message ?? 'Failed to reject');
        return;
      }
      setRejectFor(null);
      router.refresh();
    } catch {
      setError('Network error');
    } finally {
      setBusyId(null);
    }
  }

  const columns: DataTableColumn<ApplicationItem>[] = [
    {
      id: 'companyName',
      header: 'Company',
      cell: (a) => (
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
            {a.companyName}
          </div>
          <div className="truncate text-[11px]" style={{ color: 'var(--text-3)' }}>
            {a.email}
          </div>
        </div>
      ),
      minWidth: '220px',
    },
    {
      id: 'country',
      header: 'Country',
      cell: (a) => (
        <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>
          {a.country}
          <span className="ms-1.5 font-mono text-[10.5px]" style={{ color: 'var(--text-4)' }}>
            {a.locale.toUpperCase()}
          </span>
        </span>
      ),
      width: '120px',
    },
    {
      id: 'status',
      header: 'Status',
      cell: (a) => <StatusPill status={a.status} />,
      width: '110px',
    },
    {
      id: 'reviewer',
      header: 'Reviewed by',
      cell: (a) => (
        <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>
          {a.reviewedBy ?? '—'}
        </span>
      ),
      width: '160px',
    },
    {
      id: 'reason',
      header: 'Reason',
      cell: (a) => (
        <span
          className="block truncate text-[12px]"
          style={{ color: a.rejectReason ? 'var(--tone-critical-fg)' : 'var(--text-4)' }}
          title={a.rejectReason ?? ''}
        >
          {a.rejectReason ?? '—'}
        </span>
      ),
      minWidth: '160px',
      hiddenByDefault: true,
    },
    {
      id: 'createdAt',
      header: 'Submitted',
      cell: (a) => (
        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
          {new Date(a.createdAt).toLocaleDateString('en-GB')}
        </span>
      ),
      align: 'end',
      width: '110px',
    },
    {
      id: 'actions',
      header: '',
      cell: (a) => {
        if (a.status !== 'pending') return null;
        return (
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setApproveFor(a)}
              disabled={busyId === a.id}
              className="rounded-md px-2.5 py-1 text-[11.5px] font-semibold text-white transition disabled:opacity-50"
              style={{ background: 'var(--tone-success-fg)' }}
            >
              {busyId === a.id ? '…' : 'Approve'}
            </button>
            <button
              type="button"
              onClick={() => setRejectFor(a)}
              disabled={busyId === a.id}
              className="rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition disabled:opacity-50"
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--tone-critical-bd)',
                color: 'var(--tone-critical-fg)',
              }}
            >
              Reject
            </button>
          </div>
        );
      },
      align: 'end',
      width: '160px',
      alwaysVisible: true,
    },
  ];

  return (
    <main className="min-h-full px-7 py-6" style={{ background: 'var(--bg-canvas)' }}>
      <header className="mb-5">
        <p className="mb-1 font-mono text-[10px] uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.22em' }}>
          Toplegen HQ · Operations
        </p>
        <h1 className="text-[22px] font-semibold" style={{ letterSpacing: '-0.02em' }}>
          Applications
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
          {pendingCount} pending · {applications.length} total
        </p>
      </header>

      {/* Tabs */}
      <div
        className="mb-4 flex items-center gap-1 border-b"
        style={{ borderColor: 'var(--border-1)' }}
        role="tablist"
      >
        {TABS.map((t) => {
          const isActive = t.id === activeTab;
          const count = t.id === 'all'
            ? applications.length
            : applications.filter((a) => a.status === t.id).length;
          return (
            <Link
              key={t.id}
              href={t.id === 'pending' ? '/internal/applications' : `/internal/applications?tab=${t.id}`}
              scroll={false}
              role="tab"
              aria-selected={isActive}
              className="relative inline-flex h-10 items-center gap-2 px-3 text-[13px] font-medium transition"
              style={{ color: isActive ? 'var(--text-1)' : 'var(--text-3)' }}
            >
              {t.label}
              {count > 0 && (
                <span
                  className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10.5px] font-bold tabular-nums"
                  style={
                    t.id === 'pending'
                      ? { background: 'var(--tone-attention-bg)', color: 'var(--tone-attention-fg)' }
                      : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }
                  }
                >
                  {count}
                </span>
              )}
              {isActive && (
                <span
                  aria-hidden
                  className="absolute inset-x-2 bottom-0 h-0.5 rounded-t"
                  style={{ background: 'var(--accent)' }}
                />
              )}
            </Link>
          );
        })}
      </div>

      {error && (
        <div
          className="mb-3 rounded-md p-3 text-[12.5px]"
          style={{
            background: 'var(--tone-critical-bg)',
            border: '1px solid var(--tone-critical-bd)',
            color: 'var(--tone-critical-fg)',
          }}
        >
          {error}
        </div>
      )}

      <DataTable<ApplicationItem>
        id="internal-applications"
        rows={filtered}
        total={filtered.length}
        limit={filtered.length || 1}
        offset={0}
        columns={columns}
        rowKey={(a) => a.id}
        empty={<span className="text-sm">No applications yet.</span>}
        emptyFiltered={<span className="text-sm">No applications in this tab.</span>}
      />

      {approveFor && (
        <ApproveModal
          app={approveFor}
          busy={busyId === approveFor.id}
          onClose={() => setApproveFor(null)}
          onConfirm={() => void handleApprove(approveFor)}
        />
      )}

      {rejectFor && (
        <RejectModal
          app={rejectFor}
          busy={busyId === rejectFor.id}
          onClose={() => setRejectFor(null)}
          onConfirm={(reason) => void handleReject(rejectFor, reason)}
        />
      )}

      {approveResult && (
        <SecretLinkModal
          title="Tenant created"
          description="A new tenant and admin user have been provisioned."
          metadata={
            <dl className="grid grid-cols-[100px_1fr] gap-y-1 text-[12px]">
              <dt style={{ color: 'var(--text-3)' }}>Company</dt>
              <dd style={{ color: 'var(--text-1)' }}>{approveResult.app.companyName}</dd>
              <dt style={{ color: 'var(--text-3)' }}>Login</dt>
              <dd className="font-mono" style={{ color: 'var(--text-1)' }}>
                {approveResult.app.email}
              </dd>
              <dt style={{ color: 'var(--text-3)' }}>Tenant ID</dt>
              <dd className="font-mono" style={{ color: 'var(--text-2)' }}>
                {approveResult.tenantId}
              </dd>
            </dl>
          }
          secretLabel="Temporary password"
          secretValue={approveResult.tempPassword}
          warning="This password will not be shown again. The user must change it on first login."
          onClose={() => setApproveResult(null)}
        />
      )}
    </main>
  );
}

function StatusPill({ status }: { status: string }) {
  const cfg =
    status === 'approved' ? { bg: 'var(--tone-success-bg)',  fg: 'var(--tone-success-fg)' } :
    status === 'rejected' ? { bg: 'var(--tone-critical-bg)', fg: 'var(--tone-critical-fg)' } :
                            { bg: 'var(--tone-attention-bg)', fg: 'var(--tone-attention-fg)' };
  return (
    <span
      className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium capitalize"
      style={{ background: cfg.bg, color: cfg.fg }}
    >
      {status}
    </span>
  );
}

function ApproveModal({
  app,
  busy,
  onClose,
  onConfirm,
}: {
  app: ApplicationItem;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <ModalShell title="Approve application" onClose={onClose}>
      <p className="mb-3 text-[13px]" style={{ color: 'var(--text-2)' }}>
        Approving creates a new tenant and admin user. This action is{' '}
        <strong>irreversible</strong>.
      </p>
      <dl
        className="mb-4 grid grid-cols-[100px_1fr] gap-y-1 rounded-md p-3 text-[12.5px]"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        <dt style={{ color: 'var(--text-3)' }}>Company</dt>
        <dd style={{ color: 'var(--text-1)' }}>{app.companyName}</dd>
        <dt style={{ color: 'var(--text-3)' }}>Email</dt>
        <dd className="font-mono" style={{ color: 'var(--text-1)' }}>{app.email}</dd>
        <dt style={{ color: 'var(--text-3)' }}>Country</dt>
        <dd style={{ color: 'var(--text-2)' }}>
          {app.country}
          <span className="ms-1.5 font-mono text-[10.5px]" style={{ color: 'var(--text-4)' }}>
            {app.locale.toUpperCase()}
          </span>
        </dd>
      </dl>
      <div
        className="mb-4 rounded-md p-2.5 text-[12px]"
        style={{
          background: 'var(--tone-attention-bg)',
          border: '1px solid var(--tone-attention-bd)',
          color: 'var(--tone-attention-fg)',
        }}
      >
        A tenant subdomain and an admin login will be provisioned. The temp password is shown once.
      </div>
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="rounded-full px-3 py-1.5 text-[12px] disabled:opacity-50"
          style={{ color: 'var(--text-2)' }}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
          style={{ background: 'var(--tone-success-fg)' }}
        >
          {busy ? 'Approving…' : 'Confirm approve'}
        </button>
      </div>
    </ModalShell>
  );
}

function RejectModal({
  app,
  busy,
  onClose,
  onConfirm,
}: {
  app: ApplicationItem;
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');

  return (
    <ModalShell title="Reject application" onClose={onClose}>
      <p className="mb-3 text-[13px]" style={{ color: 'var(--text-2)' }}>
        Reject <strong>{app.companyName}</strong> ({app.email}). The applicant will not see this
        reason directly — it&apos;s stored for audit only.
      </p>
      <label className="mb-1 block text-[10.5px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}>
        Reason (optional)
      </label>
      <textarea
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={3}
        placeholder="e.g. Suspected duplicate · failed KYC · spam"
        className="w-full resize-none rounded-md p-2.5 text-[13px] outline-none"
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-1)',
          color: 'var(--text-1)',
        }}
      />
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="rounded-full px-3 py-1.5 text-[12px] disabled:opacity-50"
          style={{ color: 'var(--text-2)' }}
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => onConfirm(reason.trim())}
          disabled={busy}
          className="rounded-full px-4 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
          style={{ background: 'var(--tone-critical-fg)' }}
        >
          {busy ? 'Rejecting…' : 'Reject application'}
        </button>
      </div>
    </ModalShell>
  );
}
