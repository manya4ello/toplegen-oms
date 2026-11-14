export type DsarRequestType =
  | 'access'
  | 'rectification'
  | 'erasure'
  | 'export'
  | 'objection';

export type DsarStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'rejected';

export interface CreateDsarDto {
  requestType: DsarRequestType;
  subjectEmail: string;
  subjectName?: string;
  notes?: string;
}

export interface UpdateDsarDto {
  status?: DsarStatus;
  assignedTo?: string;
  notes?: string;
  dueAt?: string;
}

export interface DsarDto {
  id: string;
  tenantId: string;
  requestType: DsarRequestType;
  subjectEmail: string;
  subjectName?: string;
  status: DsarStatus;
  requestedAt: string;
  dueAt?: string;
  completedAt?: string;
  assignedTo?: string;
  notesJson?: any;
  createdAt: string;
  updatedAt: string;
}
