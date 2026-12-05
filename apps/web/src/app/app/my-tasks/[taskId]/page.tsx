"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/button";
import { useLocale } from "@/components/providers";
import { UserAutocomplete } from "@/components/user-autocomplete";
import type {
  ControlledExecutorType,
  ControlledWorkDetail,
  ControlledWorkStatus,
  ManagedUserSummary,
} from "@/lib/domain";
import { presentTask } from "@/lib/task-presentation";
import { QualityActionPanel } from "./quality-action-panel";
import { qualityCopy } from "@/lib/quality-action-copy";

type User = Pick<ManagedUserSummary, "id" | "displayName" | "login" | "roles">;

const FIELD =
  "h-8 w-full rounded-input border border-border-1 bg-surface px-3 text-[13px] text-text-1 outline-none focus:border-accent-border focus:ring-2 focus:ring-accent-border";

function tone(status: ControlledWorkStatus): string {
  if (status === "done")
    return "border-tone-success-bd bg-tone-success-bg text-tone-success-fg";
  if (status === "waiting")
    return "border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg";
  if (status === "canceled")
    return "border-tone-neutral-bd bg-tone-neutral-bg text-tone-neutral-fg";
  if (status === "in_progress")
    return "border-tone-info-bd bg-tone-info-bg text-tone-info-fg";
  return "border-border-2 bg-surface-2 text-text-2";
}

export default function TaskDetailPage() {
  const { taskId } = useParams<{ taskId: string }>();
  const { locale, t } = useLocale();
  const copy = t.pages.myWork;
  const [task, setTask] = useState<ControlledWorkDetail | null>(null);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: "",
    notes: "",
    status: "open" as ControlledWorkStatus,
    priority: "normal",
    dueDate: "",
    processKey: "general",
    assigneeId: "",
    responsibleRoleCode: "",
    executorType: "human" as ControlledExecutorType,
    executorName: "",
    nextAction: "",
    waitingPartyType: "",
    waitingPartyName: "",
    waitingReason: "",
    exceptionReason: "",
    staleAt: "",
  });

  const assignForm = useCallback((value: ControlledWorkDetail) => {
    setForm({
      title: value.title,
      notes: value.notes ?? "",
      status: value.status,
      priority: value.priority,
      dueDate: value.dueDate?.slice(0, 10) ?? "",
      processKey: value.processKey ?? "general",
      assigneeId: value.assigneeId ?? "",
      responsibleRoleCode: value.responsibleRoleCode ?? "",
      executorType: value.executorType ?? "human",
      executorName: value.executorName ?? "",
      nextAction: value.nextAction ?? "",
      waitingPartyType: value.waitingPartyType ?? "",
      waitingPartyName: value.waitingPartyName ?? "",
      waitingReason: value.waitingReason ?? "",
      exceptionReason: value.exceptionReason ?? "",
      staleAt: value.staleAt?.slice(0, 10) ?? "",
    });
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/proxy/tasks/${taskId}`, {
        credentials: "include",
        cache: "no-store",
      });
      if (response.status === 404) throw new Error(copy.notFound);
      if (!response.ok)
        throw new Error(`${copy.failedToLoad} (HTTP ${response.status})`);
      const payload = (await response.json()) as ControlledWorkDetail;
      setTask(payload);
      assignForm(payload);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.networkError);
    } finally {
      setLoading(false);
    }
  }, [assignForm, copy.failedToLoad, copy.networkError, copy.notFound, taskId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/proxy/tasks/assignees", {
      credentials: "include",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { items?: User[] } | null) =>
        setUsers(payload?.items ?? []),
      )
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const selectedUser = users.find((user) => user.id === form.assigneeId);
  const roleOptions = useMemo(
    () =>
      selectedUser?.roles ??
      (form.responsibleRoleCode ? [form.responsibleRoleCode] : []),
    [form.responsibleRoleCode, selectedUser],
  );
  const dateLocale =
    locale === "ru" ? "ru-RU" : locale === "he" ? "he-IL" : "en-US";
  const statusLabels: Record<ControlledWorkStatus, string> = {
    open: copy.statusOpen,
    in_progress: copy.statusInProgress,
    waiting: copy.statusWaiting,
    done: copy.statusDone,
    canceled: copy.statusCanceled,
  };

  function setField<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function mutate(
    path: string,
    method: "PATCH" | "POST",
    body: Record<string, unknown>,
  ) {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        throw new Error(
          payload?.message ??
            (method === "POST" ? copy.activateFailed : copy.updateFailed),
        );
      }
      const payload = (await response.json()) as ControlledWorkDetail;
      setTask(payload);
      assignForm(payload);
      setEditing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.networkError);
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!form.title.trim()) return setError(copy.requiredTitle);
    if (!form.assigneeId) return setError(copy.requiredAssignee);
    if (!form.responsibleRoleCode) return setError(copy.requiredRole);
    if (!form.nextAction.trim()) return setError(copy.requiredNextAction);
    if (
      form.status === "waiting" &&
      !form.waitingPartyName.trim() &&
      !form.waitingReason.trim()
    ) {
      return setError(copy.waitingReasonPlaceholder);
    }
    const body = {
      title: form.title.trim(),
      notes: form.notes.trim() || null,
      ...((!task?.correctiveAction || form.status !== task.status) && { status: form.status }),
      priority: form.priority,
      ...(!task?.correctiveAction?.plan && { dueDate: form.dueDate || null }),
      processKey: form.processKey,
      assigneeId: form.assigneeId,
      responsibleRoleCode: form.responsibleRoleCode,
      executorType: form.executorType,
      executorId: form.executorType === "human" ? form.assigneeId : null,
      executorName:
        form.executorType === "human"
          ? selectedUser?.displayName
          : form.executorName.trim() || null,
      nextAction: form.nextAction.trim(),
      waitingPartyType:
        form.status === "waiting" ? form.waitingPartyType || "other" : null,
      waitingPartyName:
        form.status === "waiting" ? form.waitingPartyName.trim() || null : null,
      waitingReason:
        form.status === "waiting" ? form.waitingReason.trim() || null : null,
      exceptionReason: form.exceptionReason.trim() || null,
      staleAt: form.staleAt || null,
    };
    const activating = !task?.isControlled;
    await mutate(
      activating
        ? `/api/proxy/tasks/${taskId}/activate-control`
        : `/api/proxy/tasks/${taskId}`,
      activating ? "POST" : "PATCH",
      body,
    );
  }

  async function quickStatus(status: ControlledWorkStatus) {
    if (
      status === "waiting" &&
      !task?.waitingPartyName &&
      !task?.waitingReason
    ) {
      setField("status", "waiting");
      setEditing(true);
      return;
    }
    await mutate(`/api/proxy/tasks/${taskId}`, "PATCH", { status });
  }

  if (loading && !task) {
    return (
      <main className="min-h-screen bg-canvas p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          <div className="h-7 w-64 animate-pulse rounded-input bg-active motion-reduce:animate-none" />
          <div className="h-48 animate-pulse rounded-card bg-active motion-reduce:animate-none" />
        </div>
      </main>
    );
  }
  if (!task) {
    return (
      <main className="min-h-screen bg-canvas p-6">
        <div className="mx-auto max-w-3xl rounded-card border border-tone-critical-bd bg-tone-critical-bg p-6 text-tone-critical-fg">
          <p>{error ?? copy.notFound}</p>
          <Link href="/app/my-work" className="mt-4 inline-flex underline">
            {copy.backToWork}
          </Link>
        </div>
      </main>
    );
  }

  const presentation = presentTask(task, copy);

  return (
    <main className="min-h-screen bg-canvas px-4 py-5 text-text-1 sm:px-6">
      <div className="mx-auto max-w-6xl">
        <Link
          href="/app/my-work"
          className="text-xs font-medium text-accent hover:text-accent-hover hover:underline"
        >
          ← {copy.backToWork}
        </Link>
        <header className="mt-4 flex flex-col gap-4 border-b border-border-1 pb-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-text-3">
                {task.taskNo}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone(task.status)}`}
              >
                {statusLabels[task.status]}
              </span>
              {!task.isControlled && (
                <span className="rounded-full border border-tone-purple-bd bg-tone-purple-bg px-2 py-0.5 text-[11px] text-tone-purple-fg">
                  {copy.uncontrolled}
                </span>
              )}
              {task.isOverdue && (
                <span className="rounded-full border border-tone-critical-bd bg-tone-critical-bg px-2 py-0.5 text-[11px] text-tone-critical-fg">
                  {copy.overdue}
                </span>
              )}
              {task.isStale && (
                <span className="rounded-full border border-tone-neutral-bd bg-tone-neutral-bg px-2 py-0.5 text-[11px] text-tone-neutral-fg">
                  {copy.stale}
                </span>
              )}
            </div>
            <h1 className="mt-2 text-xl font-semibold text-text-1">
              {presentation.title}
            </h1>
            <p className="mt-1 text-sm text-text-2">
              {presentation.nextAction ?? copy.noNextAction}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                assignForm(task);
                setEditing((value) => !value);
              }}
            >
              {editing
                ? copy.cancel
                : task.isControlled
                  ? copy.edit
                  : copy.activateControl}
            </Button>
            {task.isControlled &&
              task.status !== "waiting" &&
              task.status !== "done" && (
                <Button onClick={() => void quickStatus("waiting")}>
                  {copy.markWaiting}
                </Button>
              )}
            {task.isControlled && task.status === "waiting" && (
              <Button onClick={() => void quickStatus("in_progress")}>
                {copy.resume}
              </Button>
            )}
            {task.isControlled &&
              task.status !== "done" &&
              !task.correctiveAction &&
              task.status !== "waiting" && (
                <Button
                  variant="primary"
                  onClick={() => void quickStatus("done")}
                >
                  {copy.complete}
                </Button>
              )}
          </div>
        </header>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-input border border-tone-critical-bd bg-tone-critical-bg px-4 py-3 text-sm text-tone-critical-fg"
          >
            {error}
          </div>
        )}
        {!task.isControlled && !editing && (
          <div className="mt-4 rounded-card border border-tone-purple-bd bg-tone-purple-bg px-4 py-3">
            <h2 className="text-sm font-semibold text-tone-purple-fg">
              {copy.activationTitle}
            </h2>
            <p className="mt-1 text-sm text-text-2">{copy.activationBody}</p>
          </div>
        )}

        {editing ? (
          <section
            className="mt-5 rounded-card border border-border-1 bg-surface p-5"
            aria-label={copy.edit}
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="sm:col-span-2">
                <span className="mb-1 block text-xs text-text-2">
                  {copy.titleLabel}
                </span>
                <input
                  value={form.title}
                  onChange={(event) => setField("title", event.target.value)}
                  className={FIELD}
                />
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.assigneeLabel}
                </span>
                <UserAutocomplete
                  value={selectedUser?.displayName ?? task.assigneeName ?? ""}
                  options={users}
                  placeholder={copy.assigneeLabel}
                  onChange={(name) => {
                    if (name) return;
                    setField("assigneeId", "");
                    setField("responsibleRoleCode", "");
                  }}
                  onSelect={(user) => {
                    setField("assigneeId", user?.id ?? "");
                    setField("responsibleRoleCode", user?.roles?.[0] ?? "");
                  }}
                />
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.roleLabel}
                </span>
                <select
                  value={form.responsibleRoleCode}
                  onChange={(event) =>
                    setField("responsibleRoleCode", event.target.value)
                  }
                  className={FIELD}
                >
                  <option value="">{copy.requiredRole}</option>
                  {roleOptions.map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </label>
              <label className="sm:col-span-2">
                <span className="mb-1 block text-xs text-text-2">
                  {copy.nextActionLabel}
                </span>
                <input
                  value={form.nextAction}
                  onChange={(event) =>
                    setField("nextAction", event.target.value)
                  }
                  className={FIELD}
                />
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.status}
                </span>
                <select
                  value={form.status}
                  onChange={(event) =>
                    setField(
                      "status",
                      event.target.value as ControlledWorkStatus,
                    )
                  }
                  className={FIELD}
                >
                  {(Object.keys(statusLabels) as ControlledWorkStatus[]).filter(status =>
                    !task.correctiveAction || (task.correctiveAction.phase === "closed" ? status === "done" : status !== "done" && status !== "canceled")).map(
                    (status) => (
                      <option key={status} value={status}>
                        {statusLabels[status]}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.priority}
                </span>
                <select
                  value={form.priority}
                  onChange={(event) => setField("priority", event.target.value)}
                  className={FIELD}
                >
                  <option value="high">{copy.priorityHigh}</option>
                  <option value="normal">{copy.priorityNormal}</option>
                  <option value="low">{copy.priorityLow}</option>
                </select>
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.executorLabel}
                </span>
                <select
                  value={form.executorType}
                  onChange={(event) =>
                    setField(
                      "executorType",
                      event.target.value as ControlledExecutorType,
                    )
                  }
                  className={FIELD}
                >
                  <option value="human">{copy.executorHuman}</option>
                  <option value="ai">{copy.executorAi}</option>
                  <option value="hybrid">{copy.executorHybrid}</option>
                </select>
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.executor}
                </span>
                <input
                  value={form.executorName}
                  onChange={(event) =>
                    setField("executorName", event.target.value)
                  }
                  disabled={form.executorType === "human"}
                  className={FIELD}
                />
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.processLabel}
                </span>
                <select
                  value={form.processKey}
                  disabled={Boolean(task.correctiveAction)}
                  onChange={(event) =>
                    setField("processKey", event.target.value)
                  }
                  className={FIELD}
                >
                  {[
                    ...(task.correctiveAction ? ["corrective_action"] : []),
                    "general",
                    "sales",
                    "procurement",
                    "logistics",
                    "finance",
                    "support",
                  ].map((process) => (
                    <option key={process} value={process}>
                      {process === "corrective_action" ? qualityCopy[locale].title : process}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.dueDate}
                </span>
                <input
                  type="date"
                  value={form.dueDate}
                  disabled={Boolean(task.correctiveAction?.plan)}
                  onChange={(event) => setField("dueDate", event.target.value)}
                  className={FIELD}
                />
              </label>
              {form.status === "waiting" && (
                <>
                  <label>
                    <span className="mb-1 block text-xs text-text-2">
                      {copy.waitFor}
                    </span>
                    <input
                      value={form.waitingPartyName}
                      onChange={(event) =>
                        setField("waitingPartyName", event.target.value)
                      }
                      placeholder={copy.waitingPartyPlaceholder}
                      className={FIELD}
                    />
                  </label>
                  <label>
                    <span className="mb-1 block text-xs text-text-2">
                      {copy.waitReason}
                    </span>
                    <input
                      value={form.waitingReason}
                      onChange={(event) =>
                        setField("waitingReason", event.target.value)
                      }
                      placeholder={copy.waitingReasonPlaceholder}
                      className={FIELD}
                    />
                  </label>
                </>
              )}
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.stale}
                </span>
                <input
                  type="date"
                  value={form.staleAt}
                  onChange={(event) => setField("staleAt", event.target.value)}
                  className={FIELD}
                />
              </label>
              <label>
                <span className="mb-1 block text-xs text-text-2">
                  {copy.exception}
                </span>
                <input
                  value={form.exceptionReason}
                  onChange={(event) =>
                    setField("exceptionReason", event.target.value)
                  }
                  className={FIELD}
                />
              </label>
              <label className="sm:col-span-2">
                <span className="mb-1 block text-xs text-text-2">
                  {copy.notesLabel}
                </span>
                <textarea
                  value={form.notes}
                  onChange={(event) => setField("notes", event.target.value)}
                  rows={4}
                  className={`${FIELD} h-auto py-2`}
                />
              </label>
            </div>
            <div className="mt-4 flex justify-end gap-2 border-t border-border-1 pt-4">
              <Button
                onClick={() => {
                  assignForm(task);
                  setEditing(false);
                }}
              >
                {copy.cancel}
              </Button>
              <Button
                variant="primary"
                disabled={saving}
                onClick={() => void save()}
              >
                {saving
                  ? copy.saving
                  : task.isControlled
                    ? copy.save
                    : copy.activateControl}
              </Button>
            </div>
          </section>
        ) : (
          <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,1.7fr)_minmax(300px,1fr)]">
            <div className="space-y-5">
              <QualityActionPanel key={task.id} task={task} saving={saving} onSave={correctiveAction => mutate(`/api/proxy/tasks/${taskId}`, "PATCH", { correctiveAction })} />
              <section className="rounded-card border border-border-1 bg-surface p-5">
                <h2 className="text-sm font-semibold">{copy.description}</h2>
                <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-text-2">
                  {task.notes || "—"}
                </p>
                {task.exceptionReason && (
                  <div className="mt-4 rounded-input border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-sm text-tone-attention-fg">
                    {task.exceptionReason}
                  </div>
                )}
              </section>
              <section className="rounded-card border border-border-1 bg-surface">
                <h2 className="border-b border-border-1 px-4 py-3 text-sm font-semibold">
                  {copy.history}
                </h2>
                {task.history.length ? (
                  <ol className="divide-y divide-border-1">
                    {task.history.map((event) => (
                      <li key={event.id} className="px-4 py-3 text-sm">
                        <div className="flex flex-wrap justify-between gap-2">
                          <span className="font-medium text-text-1">
                            {event.eventType}
                          </span>
                          <time className="font-mono text-[11px] text-text-3">
                            {new Date(event.createdAt).toLocaleString(
                              dateLocale,
                            )}
                          </time>
                        </div>
                        <p className="mt-1 text-xs text-text-2">
                          {event.actorName}
                          {event.actorRoleCode
                            ? ` · ${event.actorRoleCode}`
                            : ""}
                        </p>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="px-4 py-5 text-sm text-text-3">
                    {copy.emptyHistory}
                  </p>
                )}
              </section>
              <section className="rounded-card border border-border-1 bg-surface">
                <h2 className="border-b border-border-1 px-4 py-3 text-sm font-semibold">
                  {copy.handoffs}
                </h2>
                {task.handoffs.length ? (
                  <ul className="divide-y divide-border-1">
                    {task.handoffs.map((handoff) => (
                      <li key={handoff.id} className="px-4 py-3 text-sm">
                        <div className="flex flex-wrap justify-between gap-2">
                          <span>
                            {handoff.fromUserName} →{" "}
                            <strong>{handoff.toUserName}</strong>
                          </span>
                          <span className="text-xs text-text-3">
                            {handoff.status}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-text-2">
                          {handoff.fromRoleCode ?? "—"} →{" "}
                          {handoff.toRoleCode ?? "—"}
                          {handoff.reason ? ` · ${handoff.reason}` : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-5 text-sm text-text-3">
                    {copy.emptyHandoffs}
                  </p>
                )}
              </section>
            </div>
            <aside className="space-y-5">
              <section className="rounded-card border border-border-1 bg-surface p-5">
                <h2 className="text-sm font-semibold">{copy.meta}</h2>
                <dl className="mt-4 grid gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-text-3">
                      {copy.responsibility}
                    </dt>
                    <dd className="mt-1 font-medium">
                      {task.assigneeName ?? copy.noOwner} ·{" "}
                      {task.responsibleRoleCode ?? copy.noRole}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-text-3">{copy.executor}</dt>
                    <dd className="mt-1">
                      {task.executorType ?? "—"}
                      {task.executorName ? ` · ${task.executorName}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-text-3">{copy.source}</dt>
                    <dd className="mt-1">
                      {task.sourceType}
                      {task.sourceLabel ? ` · ${task.sourceLabel}` : ""}
                      {task.sourceThreadId ? (
                        <Link
                          href={`/app/inbox?thread=${encodeURIComponent(task.sourceThreadId)}`}
                          className="ms-2 font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        >
                          {copy.openSource}
                        </Link>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-text-3">{copy.dueDate}</dt>
                    <dd className="mt-1 font-mono text-xs">
                      {task.dueDate
                        ? new Date(task.dueDate).toLocaleDateString(dateLocale)
                        : "—"}
                    </dd>
                  </div>
                  {task.status === "waiting" && (
                    <div>
                      <dt className="text-xs text-text-3">{copy.waitFor}</dt>
                      <dd className="mt-1">
                        {task.waitingPartyName ?? task.waitingPartyType ?? "—"}
                        {task.waitingReason ? ` · ${task.waitingReason}` : ""}
                      </dd>
                    </div>
                  )}
                  <div>
                    <dt className="text-xs text-text-3">{copy.createdAt}</dt>
                    <dd className="mt-1 font-mono text-xs">
                      {new Date(task.createdAt).toLocaleString(dateLocale)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-text-3">{copy.updatedAt}</dt>
                    <dd className="mt-1 font-mono text-xs">
                      {new Date(task.updatedAt).toLocaleString(dateLocale)}
                    </dd>
                  </div>
                </dl>
              </section>
              <section className="rounded-card border border-border-1 bg-surface">
                <h2 className="border-b border-border-1 px-4 py-3 text-sm font-semibold">
                  {copy.alerts}
                </h2>
                {task.alerts.length ? (
                  <ul className="divide-y divide-border-1">
                    {task.alerts.map((alert) => (
                      <li key={alert.id} className="px-4 py-3">
                        <div className="flex justify-between gap-2 text-sm">
                          <span className="font-medium">{alert.title}</span>
                          <span className="text-[11px] text-text-3">
                            {alert.status}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-text-2">
                          {alert.detail}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-5 text-sm text-text-3">
                    {copy.emptyAlerts}
                  </p>
                )}
              </section>
            </aside>
          </div>
        )}
      </div>
    </main>
  );
}
