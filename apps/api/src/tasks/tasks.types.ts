export const TASK_STATUSES = [
  'open',
  'in_progress',
  'waiting',
  'done',
  'canceled',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const ACTIVE_TASK_STATUSES: TaskStatus[] = [
  'open',
  'in_progress',
  'waiting',
];
export const ACTIVE_TASK_STATUS_SET: ReadonlySet<TaskStatus> = new Set(
  ACTIVE_TASK_STATUSES,
);
export const TASK_PRIORITIES = ['high', 'normal', 'low'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_EXECUTOR_TYPES = ['human', 'ai', 'hybrid'] as const;
export type TaskExecutorType = (typeof TASK_EXECUTOR_TYPES)[number];
export const TASK_SOURCE_TYPES = [
  'legacy',
  'manual',
  'email',
  'messenger',
  'mcp',
  'portal',
  'file',
  'phone',
  'offline',
  'sales_order',
  'purchase_order',
  'shipment',
  'system_alert',
] as const;
export type TaskSourceType = (typeof TASK_SOURCE_TYPES)[number];
export const TASK_WAITING_PARTY_TYPES = [
  'customer',
  'supplier',
  'internal',
  'system',
  'other',
] as const;
export type TaskWaitingPartyType = (typeof TASK_WAITING_PARTY_TYPES)[number];

export interface TaskEntityLink {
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

export interface TaskAssigneeItem {
  id: string;
  displayName: string;
  login: string;
  roles: string[];
}

export interface TaskItem {
  correctiveAction?: import('./corrective-action').QualityRecord;
  id: string;
  taskNo: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  notes: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  creatorId: string | null;
  creatorName: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  controlVersion: number;
  processKey: string | null;
  responsibleRoleCode: string | null;
  executorType: TaskExecutorType | null;
  executorId: string | null;
  executorName: string | null;
  nextAction: string | null;
  waitingPartyType: TaskWaitingPartyType | null;
  waitingPartyId: string | null;
  waitingPartyName: string | null;
  waitingReason: string | null;
  sourceType: TaskSourceType;
  sourceId: string | null;
  sourceLabel: string | null;
  /** Exact inbox thread that created/controls this task, when applicable. */
  sourceThreadId?: string | null;
  exceptionReason: string | null;
  staleAt: string | null;
  activatedAt: string | null;
  // entity links
  rfqId: string | null;
  rfqNo: string | null;
  quotationId: string | null;
  quotationNo: string | null;
  salesOrderId: string | null;
  salesOrderNo: string | null;
  purchaseOrderId: string | null;
  purchaseOrderNo: string | null;
  shipmentId: string | null;
  shipmentNo: string | null;
  companyId: string | null;
  companyName: string | null;
  claimId: string | null;
  claimNo: string | null;
  // derived
  isOverdue: boolean;
  isStale: boolean;
  isControlled: boolean;
  isException: boolean;
  openAlertCount: number;
}

export interface CreateTaskRequest {
  correctiveAction?: import('./corrective-action').QualityStart;
  title: string;
  assigneeId: string;
  responsibleRoleCode: string;
  nextAction: string;
  dueDate?: string | null;
  priority?: TaskPriority;
  notes?: string | null;
  processKey?: string;
  executorType?: TaskExecutorType;
  executorId?: string | null;
  executorName?: string | null;
  sourceType?: Exclude<
    TaskSourceType,
    'legacy' | 'sales_order' | 'purchase_order' | 'system_alert'
  >;
  sourceId?: string | null;
  sourceLabel?: string | null;
  exceptionReason?: string | null;
  staleAt?: string | null;
  // entity link (at most one primary)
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

export interface UpdateTaskRequest {
  correctiveAction?: import('./corrective-action').QualityCommand;
  title?: string;
  assigneeId?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  notes?: string | null;
  nextAction?: string;
  processKey?: string;
  responsibleRoleCode?: string;
  executorType?: TaskExecutorType;
  executorId?: string | null;
  executorName?: string | null;
  waitingPartyType?: TaskWaitingPartyType | null;
  waitingPartyId?: string | null;
  waitingPartyName?: string | null;
  waitingReason?: string | null;
  exceptionReason?: string | null;
  staleAt?: string | null;
}

export interface ActivateControlledTaskRequest {
  title?: string;
  notes?: string | null;
  status?: Extract<TaskStatus, 'open' | 'in_progress' | 'waiting'>;
  priority?: TaskPriority;
  assigneeId: string;
  responsibleRoleCode: string;
  nextAction: string;
  processKey: string;
  executorType?: TaskExecutorType;
  executorId?: string | null;
  executorName?: string | null;
  dueDate?: string | null;
  waitingPartyType?: TaskWaitingPartyType | null;
  waitingPartyId?: string | null;
  waitingPartyName?: string | null;
  waitingReason?: string | null;
  staleAt?: string | null;
  exceptionReason?: string | null;
}

export interface CreateAlertExceptionTaskInput {
  alertId: string;
  title: string;
  detail: string;
  severity: 'info' | 'attention' | 'critical';
  category: string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  dueAt?: string | null;
  responsibleUserId?: string | null;
}

export interface CreateCaptureTaskInput {
  captureId: string;
  durableSourceId?: string | null;
  sourceType: Exclude<TaskSourceType, 'legacy' | 'manual' | 'system_alert'>;
  sourceLabel?: string | null;
  title: string;
  detail?: string | null;
  nextAction: string;
  responsibleRoleCode?: string | null;
  assigneeId?: string | null;
  processKey?: string | null;
  dueAt?: string | null;
  exceptionReason?: string | null;
  waitingPartyType?: TaskWaitingPartyType | null;
  waitingPartyId?: string | null;
  waitingPartyName?: string | null;
  waitingReason?: string | null;
  actorType: 'human' | 'ai' | 'system';
  actorId?: string | null;
  actorName: string;
  actorRoleCode?: string | null;
  initialStatus?: Extract<TaskStatus, 'open' | 'in_progress' | 'waiting'>;
  rfqId?: string | null;
  rfqNo?: string | null;
  salesOrderId?: string | null;
  salesOrderNo?: string | null;
  companyId?: string | null;
  companyName?: string | null;
}

export interface TransitionControlledSourceTaskInput {
  sourceType: string;
  sourceId: string;
  status: Extract<TaskStatus, 'open' | 'in_progress' | 'waiting' | 'done'>;
  nextAction: string;
  transition: string;
  dueAt?: string | null;
  waitingPartyType?: TaskWaitingPartyType | null;
  waitingPartyId?: string | null;
  waitingPartyName?: string | null;
  waitingReason?: string | null;
  exceptionReason?: string | null;
}

export interface TaskEventItem {
  id: string;
  eventType: string;
  actorType: string;
  actorId: string | null;
  actorName: string;
  actorRoleCode: string | null;
  detail: Record<string, unknown> | null;
  createdAt: string;
}

export interface TaskHandoffItem {
  id: string;
  fromUserId: string | null;
  fromUserName: string;
  fromRoleCode: string | null;
  toUserId: string | null;
  toUserName: string;
  toRoleCode: string | null;
  status: string;
  reason: string | null;
  dueAt: string | null;
  acceptedAt: string | null;
  acceptedByUserId: string | null;
  acceptedByUserName: string | null;
  escalatedAt: string | null;
  escalationReason: string | null;
  createdAt: string;
}

export interface TaskAlertItem {
  id: string;
  severity: string;
  status: string;
  category: string;
  title: string;
  detail: string;
  dueAt: string | null;
  createdAt: string;
}

export interface TaskDetail extends TaskItem {
  canManageCorrectiveAction: boolean;
  canReviewCorrectiveAction: boolean;
  history: TaskEventItem[];
  handoffs: TaskHandoffItem[];
  alerts: TaskAlertItem[];
}

export interface TasksWorkspace {
  summary: {
    overdue: number;
    dueToday: number;
    upcoming: number;
    waiting: number;
    noDate: number;
    total: number;
  };
  items: TaskItem[];
}
