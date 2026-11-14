export type RetentionTrigger = 'created_at' | 'last_login' | 'order_closed' | 'document_sent';
export type RetentionLegalBasis = 'gdpr_contract' | 'gdpr_legitimate_interest' | 'il_financial' | 'il_security_log';

export interface RetentionPolicyDto {
  id: string;
  tenantId: string;
  entityType: string;
  retentionDays: number;
  retentionTrigger: RetentionTrigger;
  legalBasis: RetentionLegalBasis;
  notes?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertRetentionPolicyDto {
  entityType: string;
  retentionDays: number;
  retentionTrigger: RetentionTrigger;
  legalBasis: RetentionLegalBasis;
  notes?: string;
}

export interface CreateRetentionHoldDto {
  policyVersion: string;
  categoryId?: string;
  subjectType?: string;
  subjectId?: string;
  reason: string;
  reviewAt: string;
}

export interface ActivateRetentionPolicyDto {
  policyVersion: string;
  reportId: string;
  ownerConfirmed: boolean;
}
