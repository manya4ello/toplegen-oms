// FEAT-094 — internal Staff page (Brief 6).
// Server component: fetches staff list + current user (for "You" badge and
// to disable self-actions). Renders Members / Roles tabs; tab state in URL.

import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getInternalSessionToken } from '@/lib/session';
import { InviteStaffButton } from './invite-staff-modal';
import { StaffList } from './staff-list';
import type { StaffMember } from './staff-actions';

export async function generateMetadata() {
  return { title: 'Staff | Toplegen Internal' };
}

interface PageProps {
  searchParams: Promise<{ tab?: string }>;
}

const TABS = [
  { id: 'members', label: 'Members' },
  { id: 'roles',   label: 'Roles' },
] as const;
type StaffTab = (typeof TABS)[number]['id'];

export default async function InternalStaffPage({ searchParams }: PageProps) {
  const token = await getInternalSessionToken();
  if (!token) redirect('/internal/login');

  const sp = await searchParams;
  const activeTab: StaffTab = sp.tab === 'roles' ? 'roles' : 'members';

  const authHeader = { Authorization: `Bearer ${token}` };

  let staff: StaffMember[] = [];
  let currentUserId: string | null = null;
  try {
    const [staffRes, meRes] = await Promise.all([
      apiFetch<{ items: StaffMember[] }>('/admin/staff', { headers: authHeader }),
      apiFetch<{ user: { id: string } }>('/internal-auth/me', { headers: authHeader }).catch(() => null),
    ]);
    staff = staffRes.items;
    currentUserId = meRes?.user?.id ?? null;
  } catch { /* render empty */ }

  return (
    <main className="min-h-full px-7 py-6" style={{ background: 'var(--bg-canvas)' }}>
      <header className="mb-5 flex items-end justify-between gap-4">
        <div>
          <p className="mb-1 font-mono text-[10px] uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.22em' }}>
            Toplegen HQ · Team
          </p>
          <h1 className="text-[22px] font-semibold" style={{ letterSpacing: '-0.02em' }}>
            Staff
          </h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-3)' }}>
            {staff.length} member{staff.length === 1 ? '' : 's'} on the platform.
          </p>
        </div>
        {activeTab === 'members' && <InviteStaffButton />}
      </header>

      {/* Tabs */}
      <div
        className="mb-4 flex items-center gap-1 border-b"
        style={{ borderColor: 'var(--border-1)' }}
        role="tablist"
      >
        {TABS.map((t) => {
          const isActive = t.id === activeTab;
          return (
            <Link
              key={t.id}
              href={t.id === 'members' ? '/internal/staff' : `/internal/staff?tab=${t.id}`}
              scroll={false}
              role="tab"
              aria-selected={isActive}
              className="relative inline-flex h-10 items-center px-3 text-[13px] font-medium transition"
              style={{ color: isActive ? 'var(--text-1)' : 'var(--text-3)' }}
            >
              {t.label}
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

      {activeTab === 'members' ? (
        <StaffList staff={staff} currentUserId={currentUserId} />
      ) : (
        <RolesTab staff={staff} />
      )}
    </main>
  );
}

interface RoleInfo {
  code: 'super_admin' | 'staff';
  displayName: string;
  description: string;
  capabilities: string[];
}

const INTERNAL_ROLES: RoleInfo[] = [
  {
    code: 'super_admin',
    displayName: 'Super Admin',
    description:
      'Full access to internal portal: can view all tenants, manage internal staff, access system health, audit logs, and all operations.',
    capabilities: [
      'View all tenants',
      'Manage internal staff users',
      'Access system health & metrics',
      'View full audit log',
      'Manage internal roles',
      'All operations manual access',
      'Extend trial periods',
      'Reset locked-out users',
      'Process DSAR requests',
    ],
  },
  {
    code: 'staff',
    displayName: 'Staff',
    description:
      'Standard Toplegen team member access. Can view operational data, use the Ops AI assistant, and follow runbooks. Cannot manage internal users or roles.',
    capabilities: [
      'View all tenants (read-only)',
      'View system health',
      'View audit log',
      'Use Ops AI assistant',
      'Access operations manual',
      'Extend trial periods',
    ],
  },
];

function RolesTab({ staff }: { staff: StaffMember[] }) {
  return (
    <div className="grid gap-4">
      {INTERNAL_ROLES.map((role) => {
        const count = staff.filter((s) => s.role === role.code && s.isActive).length;
        return (
          <article
            key={role.code}
            className="rounded-[10px] p-5"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
          >
            <header className="mb-3 flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[16px] font-semibold" style={{ color: 'var(--text-1)' }}>
                    {role.displayName}
                  </h2>
                  <span
                    className="inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] font-semibold"
                    style={{ background: 'var(--tone-attention-bg)', color: 'var(--tone-attention-fg)' }}
                  >
                    {role.code}
                  </span>
                </div>
                <p className="mt-1 text-[13px]" style={{ color: 'var(--text-3)' }}>
                  {role.description}
                </p>
              </div>
              <div className="text-end">
                <p className="text-[24px] font-semibold tabular-nums" style={{ color: 'var(--text-1)' }}>
                  {count}
                </p>
                <p className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                  active {count === 1 ? 'member' : 'members'}
                </p>
              </div>
            </header>
            <div>
              <p
                className="mb-2 text-[10.5px] font-semibold uppercase"
                style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
              >
                Capabilities
              </p>
              <div className="flex flex-wrap gap-1.5">
                {role.capabilities.map((cap) => (
                  <span
                    key={cap}
                    className="inline-flex h-6 items-center rounded-full px-2.5 text-[11.5px]"
                    style={{
                      background: 'var(--bg-surface-2)',
                      border: '1px solid var(--border-1)',
                      color: 'var(--text-2)',
                    }}
                  >
                    {cap}
                  </span>
                ))}
              </div>
            </div>
          </article>
        );
      })}
      <div
        className="rounded-md p-3 text-[12.5px]"
        style={{
          background: 'var(--tone-info-bg)',
          border: '1px solid var(--tone-info-bd)',
          color: 'var(--tone-info-fg)',
        }}
      >
        <strong>Note:</strong> These are Toplegen internal staff roles. Customer workspace roles
        (Director, Sales Manager, etc.) are managed per-tenant from the customer app settings.
      </div>
    </div>
  );
}
