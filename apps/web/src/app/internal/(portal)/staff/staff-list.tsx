'use client';

// FEAT-094 — DataTable wrapper for the Staff list. Status badge supports the
// new "Pending invite" tri-state in addition to Active / Suspended.

import { Avatar } from '@/components/avatar';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StaffActionMenu, type StaffMember } from './staff-actions';

interface Props {
  staff: StaffMember[];
  currentUserId: string | null;
}

export function StaffList({ staff, currentUserId }: Props) {
  const columns: DataTableColumn<StaffMember>[] = [
    {
      id: 'member',
      header: 'Member',
      cell: (u) => (
        <div className="flex items-center gap-2 min-w-0">
          <Avatar name={u.displayName} size="sm" />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium" style={{ color: 'var(--text-1)' }}>
              {u.displayName}
              {currentUserId === u.id && (
                <span
                  className="ms-1.5 inline-flex h-4 items-center rounded px-1 text-[9px] font-bold uppercase"
                  style={{ background: 'var(--accent-tint)', color: 'var(--accent)' }}
                >
                  You
                </span>
              )}
            </div>
            <div className="truncate font-mono text-[11px]" style={{ color: 'var(--text-3)' }}>
              {u.login}
            </div>
          </div>
        </div>
      ),
      minWidth: '240px',
    },
    {
      id: 'role',
      header: 'Role',
      cell: (u) => <RolePill role={u.role} />,
      width: '140px',
    },
    {
      id: 'status',
      header: 'Status',
      cell: (u) => <StatusPill isActive={u.isActive} pendingInvite={u.pendingInvite} />,
      width: '130px',
    },
    {
      id: 'lastLogin',
      header: 'Last login',
      cell: (u) => (
        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
          {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString('en-GB') : 'Never'}
        </span>
      ),
      width: '120px',
    },
    {
      id: 'created',
      header: 'Created',
      cell: (u) => (
        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
          {new Date(u.createdAt).toLocaleDateString('en-GB')}
        </span>
      ),
      width: '110px',
      hiddenByDefault: true,
    },
    {
      id: 'actions',
      header: '',
      cell: (u) => (
        <div className="flex justify-end">
          <StaffActionMenu user={u} isSelf={currentUserId === u.id} />
        </div>
      ),
      align: 'end',
      width: '60px',
      alwaysVisible: true,
    },
  ];

  return (
    <DataTable<StaffMember>
      id="internal-staff"
      rows={staff}
      total={staff.length}
      limit={staff.length || 1}
      offset={0}
      columns={columns}
      rowKey={(u) => u.id}
      searchPlaceholder="Search by login or name…"
      empty={<span className="text-sm">No staff members yet.</span>}
      emptyFiltered={<span className="text-sm">No matches.</span>}
    />
  );
}

function StatusPill({ isActive, pendingInvite }: { isActive: boolean; pendingInvite: boolean }) {
  if (pendingInvite) {
    return (
      <span
        className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
        style={{ background: 'var(--tone-info-bg)', color: 'var(--tone-info-fg)' }}
      >
        Pending invite
      </span>
    );
  }
  return (
    <span
      className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
      style={
        isActive
          ? { background: 'var(--tone-success-bg)', color: 'var(--tone-success-fg)' }
          : { background: 'var(--tone-attention-bg)', color: 'var(--tone-attention-fg)' }
      }
    >
      {isActive ? 'Active' : 'Suspended'}
    </span>
  );
}

function RolePill({ role }: { role: string }) {
  const isSuper = role === 'super_admin';
  return (
    <span
      className="inline-flex h-5 items-center rounded px-1.5 font-mono text-[10.5px] font-semibold"
      style={
        isSuper
          ? { background: 'var(--tone-attention-bg)', color: 'var(--tone-attention-fg)' }
          : { background: 'var(--tone-neutral-bg)', color: 'var(--tone-neutral-fg)' }
      }
    >
      {role}
    </span>
  );
}
