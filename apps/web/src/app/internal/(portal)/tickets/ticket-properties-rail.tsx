'use client';

// FEAT-093 — right pane: properties rail (status / priority / assignee /
// linked entity / metadata). Each select PATCHes /admin/tickets/:id and
// triggers router.refresh() so the list and thread reflect the change.

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Avatar } from '@/components/avatar';
import {
  TICKET_STATUSES,
  TICKET_PRIORITIES,
  type StaffOption,
  type TicketDetail,
} from './ticket-types';

interface Props {
  ticket: TicketDetail;
  staff: StaffOption[];
}

export function TicketPropertiesRail({ ticket, staff }: Props) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function patch(field: string, body: Record<string, unknown>) {
    setPending(field);
    setError(null);
    try {
      const res = await fetch(`/api/internal-proxy/admin/tickets/${ticket.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        setError(data.message ?? 'Failed to update');
        return;
      }
      router.refresh();
    } catch {
      setError('Network error');
    } finally {
      setPending(null);
    }
  }

  function handleAssign(staffId: string) {
    if (staffId === '__unassign__') {
      void patch('assignee', { assignedToId: null, assignedToName: null });
      return;
    }
    const member = staff.find((s) => s.id === staffId);
    if (!member) return;
    void patch('assignee', { assignedToId: member.id, assignedToName: member.displayName });
  }

  return (
    <aside
      className="flex shrink-0 flex-col overflow-y-auto"
      style={{
        width: 280,
        background: 'var(--bg-surface)',
        borderInlineStart: '1px solid var(--border-1)',
      }}
    >
      <div
        className="px-4 py-3"
        style={{ borderBottom: '1px solid var(--border-1)' }}
      >
        <h3 className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-3)', letterSpacing: '0.07em' }}>
          Properties
        </h3>
      </div>

      <div className="space-y-3 p-4">
        <Field label="Status">
          <Select
            value={ticket.status}
            disabled={pending === 'status'}
            onChange={(v) => void patch('status', { status: v })}
            options={TICKET_STATUSES.map((s) => ({ value: s, label: s.replace(/_/g, ' ') }))}
          />
        </Field>

        <Field label="Priority">
          <Select
            value={ticket.priority}
            disabled={pending === 'priority'}
            onChange={(v) => void patch('priority', { priority: v })}
            options={TICKET_PRIORITIES.map((p) => ({ value: p, label: p }))}
          />
        </Field>

        <Field label="Assignee">
          {ticket.assignedToName ? (
            <div className="flex items-center gap-2">
              <Avatar name={ticket.assignedToName} size="xs" />
              <span className="text-[12.5px]" style={{ color: 'var(--text-1)' }}>
                {ticket.assignedToName}
              </span>
            </div>
          ) : (
            <span
              className="inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium"
              style={{ background: 'var(--tone-warning-bg)', color: 'var(--tone-warning-fg)' }}
            >
              Unassigned
            </span>
          )}
          <Select
            className="mt-1.5"
            value={ticket.assignedToId ?? ''}
            disabled={pending === 'assignee'}
            placeholder="Assign to…"
            onChange={handleAssign}
            options={[
              ...(ticket.assignedToId ? [{ value: '__unassign__', label: '(unassign)' }] : []),
              ...staff
                .filter((s) => s.isActive)
                .map((s) => ({ value: s.id, label: `${s.displayName} · ${s.role}` })),
            ]}
          />
        </Field>

        {ticket.linkedEntityLabel && (
          <Field label="Linked entity">
            <div
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px]"
              style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)', color: 'var(--text-1)' }}
            >
              <span className="font-mono text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                {ticket.linkedEntityType ?? 'entity'}
              </span>
              <span>{ticket.linkedEntityLabel}</span>
            </div>
          </Field>
        )}

        <Field label="Category">
          <span className="text-[12.5px]" style={{ color: 'var(--text-1)', textTransform: 'capitalize' }}>
            {ticket.category}
          </span>
        </Field>

        <Field label="Tenant">
          <span className="font-mono text-[11px]" style={{ color: 'var(--text-2)' }}>
            {ticket.tenantId.slice(0, 8)}
          </span>
        </Field>

        <Field label="Requester">
          <div className="text-[12.5px]" style={{ color: 'var(--text-1)' }}>
            {ticket.createdByName}
            <span className="ms-1.5 font-mono text-[10.5px]" style={{ color: 'var(--text-4)' }}>
              ({ticket.createdByRole})
            </span>
          </div>
        </Field>

        <Field label="Created">
          <span className="font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--text-2)' }}>
            {new Date(ticket.createdAt).toLocaleString('en-GB', {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
        </Field>
      </div>

      {error && (
        <div
          className="mx-4 mb-3 rounded-md p-2 text-[11.5px]"
          style={{
            background: 'var(--tone-critical-bg)',
            color: 'var(--tone-critical-fg)',
            border: '1px solid var(--tone-critical-bd)',
          }}
        >
          {error}
        </div>
      )}
    </aside>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div
        className="mb-1 text-[10.5px] font-medium uppercase"
        style={{ color: 'var(--text-3)', letterSpacing: '0.05em' }}
      >
        {label}
      </div>
      {children}
    </div>
  );
}

function Select({
  value,
  options,
  onChange,
  placeholder,
  disabled,
  className,
}: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <select
      className={`h-7 w-full rounded-md px-2 text-[12px] capitalize outline-none disabled:opacity-50 ${className ?? ''}`}
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        color: 'var(--text-1)',
      }}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}
