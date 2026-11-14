export type ErasureScope =
  | 'auth_user'
  | 'crm_contacts'
  | 'audit_actor'
  | 'email_logs';
export type ErasureStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface CreateErasureJobDto {
  targetUserId?: string;       // AuthUser UUID — if erasing a platform user
  targetEmail: string;         // required for traceability
  dsarId?: string;             // linked DSAR if triggered from DSAR workflow
  erasureScope?: ErasureScope[]; // defaults to all: ['auth_user','crm_contacts','audit_actor','email_logs']
}

export interface ErasureJobDto {
  id: string;
  tenantId: string;
  dsarId?: string;
  targetUserId?: string;
  targetEmail: string;
  status: ErasureStatus;
  erasureScope: ErasureScope[];
  completedAt?: string;
  errorJson?: unknown;
  requestedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AnonymizationLogDto {
  id: string;
  erasureJobId: string;
  entityTable: string;
  entityId: string;
  fieldsErased: string[];
  anonymizedAt: string;
}
