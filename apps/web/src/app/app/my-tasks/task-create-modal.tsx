"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/button";
import { useLocale } from "@/components/providers";
import { UserAutocomplete } from "@/components/user-autocomplete";
import type { ManagedUserSummary } from "@/lib/domain";
import { proxyPost } from "@/lib/proxy-api";
import { qualityCopy } from "@/lib/quality-action-copy";
import { QualityIntake, readQualityStart } from "@/components/quality-intake";
import type { QualitySourceKind } from "@/lib/quality-action-types";

type User = Pick<ManagedUserSummary, "id" | "displayName" | "login" | "roles">;

interface TaskCreateModalProps {
  qualityOrigin?: { kind: QualitySourceKind; reference: string };
  onClose: () => void;
  onCreated: () => void;
  prefill?: {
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
  };
}

const FIELD =
  "h-8 w-full rounded-input border border-border-1 bg-surface px-3 text-[13px] text-text-1 outline-none placeholder:text-text-3 focus:border-accent-border focus:ring-2 focus:ring-accent-border";

export function TaskCreateModal({
  onClose,
  onCreated,
  prefill,
  qualityOrigin,
}: TaskCreateModalProps) {
  const { t, locale } = useLocale();
  const copy = t.pages.myWork;
  const [users, setUsers] = useState<User[]>([]);
  const [title, setTitle] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [responsibleRoleCode, setResponsibleRoleCode] = useState("");
  const [nextAction, setNextAction] = useState("");
  const [executorType, setExecutorType] = useState<"human" | "ai" | "hybrid">(
    "human",
  );
  const [executorName, setExecutorName] = useState("");
  const [processKey, setProcessKey] = useState(qualityOrigin ? "corrective_action" : "general");
  const [sourceType, setSourceType] = useState<
    "manual" | "phone" | "email" | "messenger" | "mcp" | "portal" | "file"
  >("manual");
  const [sourceLabel, setSourceLabel] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [priority, setPriority] = useState<"high" | "normal" | "low">("normal");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/proxy/tasks/assignees", {
      credentials: "include",
      signal: controller.signal,
    })
      .then((response) =>
        response.ok
          ? response.json()
          : Promise.reject(new Error(`HTTP ${response.status}`)),
      )
      .then((payload: { items?: User[] }) => {
        const items = payload.items ?? [];
        setUsers(items);
        const first = items[0];
        if (first) {
          setAssigneeId(first.id);
          setResponsibleRoleCode(first.roles[0] ?? "");
        }
      })
      .catch((cause) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(copy.createFailed);
      });
    return () => controller.abort();
  }, [copy.createFailed]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  const selectedUser = users.find((user) => user.id === assigneeId);
  const contextLabel =
    prefill?.salesOrderNo ??
    prefill?.rfqNo ??
    prefill?.quotationNo ??
    prefill?.purchaseOrderNo ??
    prefill?.shipmentNo ??
    prefill?.claimNo ??
    prefill?.companyName;
  const roleOptions = useMemo(() => selectedUser?.roles ?? [], [selectedUser]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim()) return setError(copy.requiredTitle);
    if (!assigneeId) return setError(copy.requiredAssignee);
    if (!responsibleRoleCode) return setError(copy.requiredRole);
    if (!nextAction.trim()) return setError(copy.requiredNextAction);

    setSaving(true);
    setError("");
    try {
      await proxyPost("/api/proxy/tasks", {
        title: title.trim(),
        assigneeId,
        responsibleRoleCode,
        nextAction: nextAction.trim(),
        executorType,
        executorId: executorType === "human" ? assigneeId : null,
        executorName:
          executorType === "human"
            ? selectedUser?.displayName
            : executorName.trim() || null,
        processKey,
        sourceType: processKey === "corrective_action" ? "manual" : sourceType,
        ...(processKey === "corrective_action" && { correctiveAction: readQualityStart(new FormData(event.currentTarget)) }),
        sourceLabel: sourceLabel.trim() || null,
        dueDate: dueDate || null,
        priority,
        notes: notes.trim() || null,
        ...prefill,
      });
      onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : copy.createFailed);
    } finally {
      setSaving(false);
    }
  }

  const processOptions = [
    ["corrective_action", qualityCopy[locale].title],
    ["general", copy.processGeneral],
    ["sales", copy.processSales],
    ["procurement", copy.processProcurement],
    ["logistics", copy.processLogistics],
    ["finance", copy.processFinance],
    ["support", copy.processSupport],
  ];
  const sourceOptions = [
    ["manual", copy.sourceManual],
    ["phone", copy.sourcePhone],
    ["email", copy.sourceEmail],
    ["messenger", copy.sourceMessenger],
    ["mcp", copy.sourceMcp],
    ["portal", copy.sourcePortal],
    ["file", copy.sourceFile],
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="controlled-task-title"
        className="max-h-[92vh] w-full overflow-y-auto rounded-t-modal border border-border-1 bg-surface p-5 shadow-[var(--shadow-pop)] sm:max-w-2xl sm:rounded-modal"
      >
        <header className="flex items-start justify-between gap-4 border-b border-border-1 pb-3">
          <div>
            <h2
              id="controlled-task-title"
              className="text-base font-semibold text-text-1"
            >
              {copy.createHeading}
            </h2>
            {contextLabel && (
              <p className="mt-1 text-xs text-text-3">
                {copy.linkedTo.replace("{entity}", contextLabel)}
              </p>
            )}
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label={copy.close}
          >
            ×
          </Button>
        </header>

        <form
          onSubmit={handleSubmit}
          className="mt-4 grid gap-4 sm:grid-cols-2"
        >
          <label className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.titleLabel}
            </span>
            <input
              autoFocus
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={copy.titlePlaceholder}
              className={FIELD}
            />
          </label>

          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.assigneeLabel}
            </span>
            <UserAutocomplete
              value={selectedUser?.displayName ?? ""}
              options={users}
              placeholder={copy.assigneeLabel}
              onChange={(name) => {
                if (name) return;
                setAssigneeId("");
                setResponsibleRoleCode("");
              }}
              onSelect={(user) => {
                setAssigneeId(user?.id ?? "");
                setResponsibleRoleCode(user?.roles?.[0] ?? "");
              }}
            />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.roleLabel}
            </span>
            <select
              value={responsibleRoleCode}
              onChange={(event) => setResponsibleRoleCode(event.target.value)}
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
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.nextActionLabel}
            </span>
            <input
              value={nextAction}
              onChange={(event) => setNextAction(event.target.value)}
              placeholder={copy.nextActionPlaceholder}
              className={FIELD}
            />
          </label>

          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.executorLabel}
            </span>
            <select
              value={executorType}
              onChange={(event) =>
                setExecutorType(event.target.value as typeof executorType)
              }
              className={FIELD}
            >
              <option value="human">{copy.executorHuman}</option>
              <option value="ai">{copy.executorAi}</option>
              <option value="hybrid">{copy.executorHybrid}</option>
            </select>
          </label>
          {executorType !== "human" ? (
            <label>
              <span className="mb-1 block text-xs font-medium text-text-2">
                {copy.executorLabel}
              </span>
              <input
                value={executorName}
                onChange={(event) => setExecutorName(event.target.value)}
                className={FIELD}
              />
            </label>
          ) : (
            <div />
          )}

          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.processLabel}
            </span>
            <select
              value={processKey}
              disabled={Boolean(qualityOrigin)}
              onChange={(event) => setProcessKey(event.target.value)}
              className={FIELD}
            >
              {processOptions.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.priorityLabel}
            </span>
            <select
              value={priority}
              onChange={(event) =>
                setPriority(event.target.value as typeof priority)
              }
              className={FIELD}
            >
              <option value="high">{copy.priorityHigh}</option>
              <option value="normal">{copy.priorityNormal}</option>
              <option value="low">{copy.priorityLow}</option>
            </select>
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.dueLabel}
            </span>
            <input
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              className={FIELD}
            />
          </label>
          <label>
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.sourceTypeLabel}
            </span>
            <select
              disabled={processKey === "corrective_action"}
              value={processKey === "corrective_action" ? "manual" : sourceType}
              onChange={(event) =>
                setSourceType(event.target.value as typeof sourceType)
              }
              className={FIELD}
            >
              {sourceOptions.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.sourceLabel}
            </span>
            <input
              value={sourceLabel}
              onChange={(event) => setSourceLabel(event.target.value)}
              className={FIELD}
            />
          </label>
          <label className="sm:col-span-2">
            <span className="mb-1 block text-xs font-medium text-text-2">
              {copy.notesLabel}
            </span>
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={3}
              className={`${FIELD} h-auto py-2`}
            />
          </label>
          {processKey === "corrective_action" && <QualityIntake origin={qualityOrigin} claim={prefill?.claimNo || prefill?.claimId} />}

          {error && (
            <p
              role="alert"
              className="sm:col-span-2 rounded-input border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-xs text-tone-critical-fg"
            >
              {error}
            </p>
          )}

          <footer className="flex justify-end gap-2 border-t border-border-1 pt-4 sm:col-span-2">
            <Button type="button" onClick={onClose}>
              {copy.cancel}
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? copy.creating : copy.create}
            </Button>
          </footer>
        </form>
      </section>
    </div>
  );
}
