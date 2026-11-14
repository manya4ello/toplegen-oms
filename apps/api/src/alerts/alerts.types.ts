export type AlertSeverity = 'info' | 'attention' | 'critical';
export type AlertStatus = 'open' | 'acknowledged';

export interface AlertListItem {
  id: string;
  severity: AlertSeverity;
  status: AlertStatus;
  category: string;
  title: string;
  detail: string;
  dueAt: string | null;
  entityType: string;
  entityId: string;
  entityLabel: string;
  controlledTaskId: string | null;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  createdAt: string | null;
}

export interface AlertsWorkspace {
  summary: {
    critical: number;
    attention: number;
    info: number;
    open: number;
    acknowledged: number;
  };
  items: AlertListItem[];
}

export interface AcknowledgeAlertRequest {
  note?: string;
}

export interface CreateAlertInput {
  severity: AlertSeverity;
  category: string;
  title: string;
  detail: string;
  dueAt?: string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  responsibleUserId?: string;
  controlledTaskId?: string;
}
