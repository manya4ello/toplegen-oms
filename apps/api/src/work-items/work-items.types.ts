import type {
  TaskItem,
  TaskStatus,
  TaskWaitingPartyType,
} from '../tasks/tasks.types';

export type WorkItem = TaskItem & { kind: 'task' };

export type WorkScope = 'mine' | 'all';

export interface WorkItemsQuery {
  limit: number;
  offset: number;
  scope?: WorkScope;
  status?: TaskStatus[];
  processKey?: string;
  responsibleRoleCode?: string;
  responsibleUserId?: string;
  companyId?: string;
  dueFrom?: string;
  dueTo?: string;
  waitingPartyType?: TaskWaitingPartyType;
  exception?: boolean;
  stale?: boolean;
  search?: string;
}

export interface WorkItemsSummary {
  total: number;
  open: number;
  waiting: number;
  overdue: number;
  stale: number;
  exceptions: number;
  uncontrolled: number;
}

export interface WorkItemsResponse {
  items: WorkItem[];
  total: number;
  limit: number;
  offset: number;
  summary: WorkItemsSummary;
}
