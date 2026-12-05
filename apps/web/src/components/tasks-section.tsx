'use client';

import { useCallback, useEffect, useState } from 'react';
import { TaskCreateModal } from '@/app/app/my-tasks/task-create-modal';
import { useLocale } from '@/components/providers';
import { qualityCopy } from '@/lib/quality-action-copy';
import Link from 'next/link';

// ---------------------------------------------------------------------------
// Types (mirrors tasks.types.ts on the API side)
// ---------------------------------------------------------------------------

type TaskStatus = 'open' | 'done' | 'canceled' | 'waiting';
type TaskPriority = 'high' | 'normal' | 'low';

interface TaskItem {
  correctiveAction?: { phase: string };
  id: string;
  taskNo: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  assigneeName: string | null;
  isOverdue: boolean;
}

export interface TaskEntityPrefill {
  rfqId?: string;
  rfqNo?: string;
  quotationId?: string;
  quotationNo?: string;
  salesOrderId?: string;
  salesOrderNo?: string;
  purchaseOrderId?: string;
  purchaseOrderNo?: string;
  shipmentId?: string;
  shipmentNo?: string;
  companyId?: string;
  companyName?: string;
  claimId?: string;
  claimNo?: string;
}

interface TasksSectionProps {
  entityParam: string; // e.g. 'salesOrderId'
  entityId: string;
  prefill: TaskEntityPrefill;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PRIORITY_DOT: Record<TaskPriority, string> = {
  high: 'bg-red-500',
  normal: 'bg-slate-400',
  low: 'bg-blue-400',
};

function buildQueryParam(entityParam: string, entityId: string): string {
  return `${entityParam}=${encodeURIComponent(entityId)}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
  });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TasksSection({
  entityParam,
  entityId,
  prefill,
}: TasksSectionProps) {
  const { t, locale } = useLocale();
  const copy = t.pages.myWork;
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/proxy/tasks?${buildQueryParam(entityParam, entityId)}`,
        { credentials: 'include' },
      );
      const data = (await res.json()) as TaskItem[];
      setTasks(Array.isArray(data) ? data : []);
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, [entityParam, entityId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleComplete = useCallback(
    async (id: string, currentStatus: TaskStatus) => {
      const newStatus: TaskStatus = currentStatus === 'done' ? 'open' : 'done';
      await fetch(`/api/proxy/tasks/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ status: newStatus }),
      });
      void load();
    },
    [load],
  );

  const activeTasks = tasks.filter(
    (t) => t.status !== 'done' && t.status !== 'canceled',
  );
  const doneTasks = tasks.filter((t) => t.status === 'done');
  const overdueCount = activeTasks.filter((t) => t.isOverdue).length;

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-950">
      {/* Section header */}
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Tasks
          </span>
          {activeTasks.length > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                overdueCount > 0
                  ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'
                  : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {activeTasks.length}
            </span>
          )}
        </div>
        <button
          onClick={() => setCreateOpen(true)}
          className="flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <svg
            className="h-3.5 w-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M12 4v16m8-8H4"
            />
          </svg>
          Add task
        </button>
      </div>

      {/* Task list */}
      {loading ? (
        <div className="space-y-2">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="h-8 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800"
            />
          ))}
        </div>
      ) : tasks.length === 0 ? (
        <p className="py-3 text-center text-xs text-slate-400">
          No tasks — add one to track follow-ups
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {activeTasks.map((task) => (
            <div
              key={task.id}
              className={`flex items-center gap-2.5 rounded-lg px-3 py-2 ${
                task.isOverdue
                  ? 'bg-red-50 dark:bg-red-950/10'
                  : 'bg-slate-50 dark:bg-slate-900'
              }`}
            >
              {/* Complete button */}
              <button
                disabled={Boolean(task.correctiveAction)}
                onClick={() => void handleComplete(task.id, task.status)}
                aria-label={
                  task.status === 'done' ? 'Mark as open' : 'Mark as done'
                }
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 border-slate-300 transition hover:border-slate-700 dark:border-slate-600"
              />
              {/* Priority dot */}
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[task.priority]}`}
              />
              {/* Title */}
              <span
                className={`flex-1 truncate text-xs font-medium ${
                  task.isOverdue
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-slate-800 dark:text-slate-200'
                }`}
              >
                <Link className="hover:underline" href={`/app/my-tasks/${encodeURIComponent(task.id)}`}>{task.title}</Link>
              </span>
              {/* Meta */}
              <div className="flex shrink-0 items-center gap-1.5 text-[10px] text-slate-400">
                {task.status === 'waiting' && (
                  <span className="rounded-full bg-amber-100 px-1.5 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                    wait
                  </span>
                )}
                {task.dueDate && (
                  <span className={task.isOverdue ? 'text-red-500' : ''}>
                    {formatDate(task.dueDate)}
                  </span>
                )}
                <span>{task.assigneeName?.split(' ')[0] ?? copy.noOwner}</span>
              </div>
            </div>
          ))}

          {/* Completed — collapsed count */}
          {doneTasks.length > 0 && (
            <p className="mt-1 text-[10px] text-slate-400">
              {doneTasks.length} completed task
              {doneTasks.length !== 1 ? 's' : ''}
            </p>
          )}
          {doneTasks.filter(task => task.correctiveAction).map(task => (
            <Link key={task.id} className="text-xs text-accent hover:underline" href={`/app/my-tasks/${encodeURIComponent(task.id)}`}>
              {qualityCopy[locale].title} · {task.title}
            </Link>
          ))}
        </div>
      )}

      {/* Create modal */}
      {createOpen && (
        <TaskCreateModal
          prefill={prefill}
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            void load();
          }}
        />
      )}
    </div>
  );
}
