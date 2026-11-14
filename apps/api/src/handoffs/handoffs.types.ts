export type HandoffEntityType =
  | 'rfq'
  | 'quotation'
  | 'sales_order'
  | 'supplier_inquiry'
  | 'purchase_order'
  | 'task'
  | 'claim';

export type HandoffStatus = 'pending' | 'accepted' | 'escalated' | 'canceled';

export interface HandoffItem {
  id: string;
  entityType: HandoffEntityType;
  entityId: string;
  entityLabel: string | null;
  fromUserId: string | null;
  fromUserName: string;
  fromRoleCode: string | null;
  toUserId: string | null;
  toUserName: string;
  toRoleCode: string | null;
  controlledTaskId: string | null;
  status: HandoffStatus;
  slaHours: number;
  createdAt: string;
  acceptedAt: string | null;
  acceptedByUserId: string | null;
  acceptedByUserName: string | null;
  escalatedAt: string | null;
  canceledAt: string | null;
  dueAt: string;
  isOverdue: boolean;
  reason: string | null;
  escalationReason: string | null;
}

export interface HandoffWorkspace {
  items: HandoffItem[];
  totalPending: number;
  totalOverdue: number;
}

export interface CreateHandoffInput {
  entityType: HandoffEntityType;
  entityId: string;
  entityLabel?: string | null;
  fromUserId?: string | null;
  fromUserName: string;
  fromRoleCode?: string | null;
  toUserId?: string | null;
  toUserName: string;
  toRoleCode?: string | null;
  controlledTaskId?: string | null;
  slaHours?: number;
  reason?: string | null;
}

/** Default SLA hours per entity type. Used when a specific SLA is not provided. */
export const DEFAULT_SLA_HOURS: Record<HandoffEntityType, number> = {
  rfq: 8,
  quotation: 24,
  sales_order: 24,
  supplier_inquiry: 8,
  purchase_order: 24,
  task: 24,
  claim: 8,
};
