import type { EntityResolutionCandidate } from './api-entity-resolution.types';
import type { RfqWorkspace } from '../rfqs/rfqs.types';
import type { ReviewedRfqIntakeLine } from '../rfqs/rfqs.types';

export interface ApiActionRfqLineInput {
  requestedText: string;
  productId?: string;
  quantity?: number | null;
  uom?: string;
  targetPrice?: string;
  requestedDueDate?: string;
}

export interface PrepareCreateRfqRequest {
  requesterCompanyId?: string;
  requesterCompanyName?: string;
  requesterContactName?: string;
  requesterContactEmail?: string;
  requesterContactId?: string;
  responsibleUserId?: string;
  responsibleRoleCode?: string;
  responsibleUser?: string;
  nextAction?: string;
  targetResponseAt?: string;
  notes?: string;
  lines?: ApiActionRfqLineInput[];
}

export interface ConfirmCreateRfqRequest extends PrepareCreateRfqRequest {
  confirmed?: boolean;
}

export interface PreparedRfqPlan {
  action: 'rfq.create';
  requesterCompanyId: string;
  requesterCompanyName: string;
  requesterContactName?: string;
  requesterContactEmail?: string;
  requesterContactId?: string;
  responsibleUserId: string;
  responsibleRoleCode: string;
  responsibleUser?: string;
  nextAction: string;
  targetResponseAt?: string;
  notes?: string;
  lines: ReviewedRfqIntakeLine[];
  effects: string[];
}

export interface PrepareCreateRfqResponse {
  action: 'rfq.create';
  status: 'needs_confirmation' | 'needs_clarification';
  code:
    | 'NEEDS_CONFIRMATION'
    | 'COMPANY_NOT_FOUND'
    | 'AMBIGUOUS_MATCH'
    | 'CONTACT_NOT_FOUND'
    | 'AMBIGUOUS_CONTACT'
    | 'VALIDATION_ERROR';
  message: string;
  confirmationRequired: boolean;
  resolved: { company: EntityResolutionCandidate } | null;
  candidates: EntityResolutionCandidate[];
  suggestedActions: string[];
  plan: PreparedRfqPlan | null;
  confirmEndpoint: '/api/v1/actions/rfqs/confirm';
}

export interface ConfirmCreateRfqResponse {
  status: 'created';
  idempotentReplay?: boolean;
  item: RfqWorkspace['rfq'];
  workspace: RfqWorkspace;
}
