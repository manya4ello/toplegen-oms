'use client';

import { useRouter } from 'next/navigation';
import { Fragment, useState } from 'react';
import { StatusBadge } from '@/components/status-badge';
import type { DsarDto, DsarRequestType, DsarStatus } from '@/lib/domain';

const DSAR_STATUS_LABEL: Record<string, string> = {
  pending: 'Pending',
  in_progress: 'In Progress',
  completed: 'Completed',
  rejected: 'Rejected',
};

const DSAR_STATUS_OPTIONS: { value: DsarStatus; label: string }[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'rejected', label: 'Rejected' },
];

const REQUEST_TYPE_LABEL: Record<DsarRequestType, string> = {
  access: 'Access',
  rectification: 'Rectification',
  erasure: 'Erasure',
  export: 'Export',
  objection: 'Objection',
};

function dueDateClasses(dueAt: string | undefined): string {
  if (!dueAt) return 'text-slate-500';
  const now = Date.now();
  const due = new Date(dueAt).getTime();
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  if (due < now) return 'font-medium text-red-600';
  if (due - now < sevenDays) return 'font-medium text-amber-600';
  return 'text-slate-600';
}

function RowExpanded({ item, onDone }: { item: DsarDto; onDone: () => void }) {
  const router = useRouter();
  const [status, setStatus] = useState<DsarStatus>(item.status);
  const [assignedTo, setAssignedTo] = useState(item.assignedTo ?? '');
  const [notes, setNotes] = useState(item.notesJson?.text ?? '');
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function handleSave() {
    setIsPending(true);
    setError(null);

    const response = await fetch(`/api/compliance/dsar/${item.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status,
        assignedTo: assignedTo.trim() || undefined,
        notes: notes.trim() || undefined,
      }),
    });

    const payload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;

    if (!response.ok) {
      setError(payload?.message ?? 'Unable to update request');
      setIsPending(false);
      return;
    }

    router.refresh();
    onDone();
  }

  return (
    <tr>
      <td colSpan={6} className="px-4 pb-3 pt-0">
        <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-4">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
            Update request · {item.subjectEmail}
          </p>
          <div className="grid gap-2 md:grid-cols-[1fr_1.5fr_2fr]">
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value as DsarStatus)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
            >
              {DSAR_STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={assignedTo}
              onChange={(e) => setAssignedTo(e.target.value)}
              placeholder="Assigned to (name or email)"
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
            />
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Notes"
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={isPending}
              onClick={handleSave}
              className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPending ? 'Saving...' : 'Save changes'}
            </button>
            <button
              type="button"
              disabled={isPending}
              onClick={onDone}
              className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 disabled:opacity-60"
            >
              Cancel
            </button>
            {error ? <p className="text-sm text-red-600">{error}</p> : null}
          </div>
        </div>
      </td>
    </tr>
  );
}

export function DsarTable({ items }: { items: DsarDto[] }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  if (items.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-6 py-10 text-center">
        <p className="text-sm text-slate-500">No data subject requests yet.</p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50">
            <th className="px-4 py-3 text-start font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
              Subject
            </th>
            <th className="px-4 py-3 text-start font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
              Type
            </th>
            <th className="px-4 py-3 text-start font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
              Status
            </th>
            <th className="px-4 py-3 text-start font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
              Due (GDPR 30d)
            </th>
            <th className="px-4 py-3 text-start font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
              Assigned to
            </th>
            <th className="px-4 py-3 text-start font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
              Created
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {items.map((item) => (
            <Fragment key={item.id}>
              <tr
                onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}
                className="cursor-pointer transition hover:bg-slate-50"
              >
                <td className="px-4 py-3">
                  <p className="font-medium text-slate-950">{item.subjectEmail}</p>
                  {item.subjectName ? (
                    <p className="text-xs text-slate-500">{item.subjectName}</p>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-slate-700">
                  {REQUEST_TYPE_LABEL[item.requestType] ?? item.requestType}
                </td>
                <td className="px-4 py-3">
                  <StatusBadge value={item.status} labelMap={DSAR_STATUS_LABEL} />
                </td>
                <td className={`px-4 py-3 ${dueDateClasses(item.dueAt)}`}>
                  {item.dueAt ? (
                    <>
                      {new Date(item.dueAt).getTime() < Date.now() && (
                        <span className="me-1.5 inline-flex items-center rounded-full bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">
                          Overdue
                        </span>
                      )}
                      {new Date(item.dueAt).toLocaleDateString('en-GB')}
                    </>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td className="px-4 py-3 text-slate-600">
                  {item.assignedTo ?? <span className="text-slate-400">Unassigned</span>}
                </td>
                <td className="px-4 py-3 text-slate-500">
                  {new Date(item.createdAt).toLocaleDateString('en-GB')}
                </td>
              </tr>
              {expandedId === item.id && (
                <RowExpanded
                  item={item}
                  onDone={() => setExpandedId(null)}
                />
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
