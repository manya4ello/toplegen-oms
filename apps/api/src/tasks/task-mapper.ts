import { ACTIVE_TASK_STATUS_SET, type TaskItem } from './tasks.types';

function iso(value: unknown): string | null {
  if (!value) return null;
  return (
    value instanceof Date ? value : new Date(value as string)
  ).toISOString();
}

export function toTaskItem(
  raw: Record<string, unknown>,
  now = new Date(),
): TaskItem {
  const dueDate = raw.dueDate ? new Date(raw.dueDate as string | Date) : null;
  const staleAt = raw.staleAt ? new Date(raw.staleAt as string | Date) : null;
  const todayStart = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  const status = raw.status as TaskItem['status'];
  const alerts: unknown[] = Array.isArray(raw.alerts)
    ? (raw.alerts as unknown[])
    : [];
  const openAlertCount = alerts.filter((alert) => {
    return (
      !alert ||
      typeof alert !== 'object' ||
      !('status' in alert) ||
      alert.status === 'open'
    );
  }).length;

  return {
    ...(raw.correctiveActionJson ? { correctiveAction: raw.correctiveActionJson as TaskItem['correctiveAction'] } : {}),
    id: raw.id as string,
    taskNo: raw.taskNo as string,
    title: raw.title as string,
    status,
    priority: raw.priority as TaskItem['priority'],
    dueDate: iso(raw.dueDate),
    notes: (raw.notes as string | null) ?? null,
    assigneeId: (raw.assigneeId as string | null) ?? null,
    assigneeName: (raw.assigneeName as string | null) ?? null,
    creatorId: (raw.creatorId as string | null) ?? null,
    creatorName: (raw.creatorName as string | null) ?? null,
    completedAt: iso(raw.completedAt),
    createdAt: iso(raw.createdAt) ?? now.toISOString(),
    updatedAt: iso(raw.updatedAt) ?? now.toISOString(),
    controlVersion: Number(raw.controlVersion ?? 0),
    processKey: (raw.processKey as string | null) ?? null,
    responsibleRoleCode: (raw.responsibleRoleCode as string | null) ?? null,
    executorType: (raw.executorType as TaskItem['executorType']) ?? null,
    executorId: (raw.executorId as string | null) ?? null,
    executorName: (raw.executorName as string | null) ?? null,
    nextAction: (raw.nextAction as string | null) ?? null,
    waitingPartyType:
      (raw.waitingPartyType as TaskItem['waitingPartyType']) ?? null,
    waitingPartyId: (raw.waitingPartyId as string | null) ?? null,
    waitingPartyName: (raw.waitingPartyName as string | null) ?? null,
    waitingReason: (raw.waitingReason as string | null) ?? null,
    sourceType: (raw.sourceType as TaskItem['sourceType']) ?? 'legacy',
    sourceId: (raw.sourceId as string | null) ?? null,
    sourceLabel: (raw.sourceLabel as string | null) ?? null,
    sourceThreadId: (raw.sourceThreadId as string | null) ?? null,
    exceptionReason: (raw.exceptionReason as string | null) ?? null,
    staleAt: iso(raw.staleAt),
    activatedAt: iso(raw.activatedAt),
    rfqId: (raw.rfqId as string | null) ?? null,
    rfqNo: (raw.rfqNo as string | null) ?? null,
    quotationId: (raw.quotationId as string | null) ?? null,
    quotationNo: (raw.quotationNo as string | null) ?? null,
    salesOrderId: (raw.salesOrderId as string | null) ?? null,
    salesOrderNo: (raw.salesOrderNo as string | null) ?? null,
    purchaseOrderId: (raw.purchaseOrderId as string | null) ?? null,
    purchaseOrderNo: (raw.purchaseOrderNo as string | null) ?? null,
    shipmentId: (raw.shipmentId as string | null) ?? null,
    shipmentNo: (raw.shipmentNo as string | null) ?? null,
    companyId: (raw.companyId as string | null) ?? null,
    companyName: (raw.companyName as string | null) ?? null,
    claimId: (raw.claimId as string | null) ?? null,
    claimNo: (raw.claimNo as string | null) ?? null,
    isOverdue:
      ACTIVE_TASK_STATUS_SET.has(status) &&
      dueDate !== null &&
      dueDate < todayStart,
    isStale:
      ACTIVE_TASK_STATUS_SET.has(status) && staleAt !== null && staleAt <= now,
    isControlled: Number(raw.controlVersion ?? 0) >= 1,
    isException: Boolean(raw.exceptionReason) || openAlertCount > 0,
    openAlertCount,
  };
}
