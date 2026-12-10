import type { TransactionParticipants } from '../common/transaction-participants';
export interface RfqLine {
  id: string;
  requestedText: string;
  productId: string | null;
  productName: string | null;
  quantity: number | null;
  uom: string;
  targetPrice: string | null;
  requestedDueDate: string | null;
}

export interface ReviewedRfqIntakeLine {
  requestedText: string;
  productId?: string;
  productName?: string | null;
  quantity?: number | null;
  uom: string;
  targetPrice?: string;
  requestedDueDate?: string;
}

export interface ReviewedRfqIntakeCommand {
  requesterCompanyId: string;
  requesterCompanyName?: string | null;
  requesterContactId?: string;
  requesterContactName?: string | null;
  responsibleUserId: string;
  responsibleUserName?: string | null;
  responsibleRoleCode: string;
  nextAction: string;
  targetResponseAt?: string;
  waitingPartyType?: 'customer' | 'supplier' | 'internal' | 'system' | 'other';
  waitingPartyId?: string;
  waitingPartyName?: string;
  waitingReason?: string;
  incotermCode?: string | null;
  incotermPlace?: string | null;
  notes?: string;
  sourceNotes: string;
  /**
   * How the request actually reached the operator. Manual intake used to be
   * hardcoded to `phone`, so an emailed request was filed as a phone lead and
   * there was no way to say otherwise (BUG-208). Ignored by the from-thread
   * flow, where the channel is a fact of the thread rather than a choice.
   */
  sourceChannel?: ManualRfqSourceChannel;
  lines: ReviewedRfqIntakeLine[];
}

/** Channels an operator can pick when entering a request by hand. */
export const MANUAL_RFQ_SOURCE_CHANNELS = ['phone', 'email', 'offline'] as const;

export type ManualRfqSourceChannel =
  (typeof MANUAL_RFQ_SOURCE_CHANNELS)[number];

export interface RfqIntakeIssue {
  field: string;
  code: string;
  message: string;
}

export interface ReviewedRfqIntakeDraft extends ReviewedRfqIntakeCommand {
  requesterCompanyName: string | null;
  requesterContactName: string | null;
  responsibleUserName: string | null;
  source: {
    type:
      | 'phone'
      | 'email'
      | 'messenger'
      | 'mcp'
      | 'portal'
      | 'file'
      | 'offline';
    threadId?: string;
    label: string;
    receivedAt?: string;
  };
  lines: Array<ReviewedRfqIntakeLine & { productName?: string | null }>;
}

export interface RfqIntakePreview {
  status: 'ready' | 'needs_clarification';
  draft: ReviewedRfqIntakeDraft;
  issues: RfqIntakeIssue[];
}

export interface LinkedQuotationSummary {
  id: string;
  quotationNo: string;
  status:
    | 'draft'
    | 'pending_approval'
    | 'approved'
    | 'sent'
    | 'partially_revised'
    | 'accepted'
    | 'expired'
    | 'rejected';
  currentRevisionNo: number;
}

export interface RfqListItem {
  id: string;
  rfqNo: string;
  status: RfqStatus;
  requesterCompanyId: string | null;
  requesterContactId: string | null;
  requesterCompanyName: string;
  requesterContactName: string | null;
  responsibleUser: string;
  assignedPurchaser: string | null;
  receivedAt: string;
  targetResponseAt: string | null;
  incotermCode: string | null;
  incotermPlace: string | null;
  linesCount: number;
}

export type RfqStatus =
  | 'new'
  | 'under_review'
  | 'sourcing'
  | 'in_progress'
  | 'response_received'
  | 'response_sent'
  | 'quoted'
  | 'waiting_customer'
  | 'converted'
  | 'lost'
  | 'closed'
  | 'cancelled'
  | 'unresolved';

export const VALID_RFQ_STATUSES: RfqStatus[] = [
  'new',
  'under_review',
  'sourcing',
  'in_progress',
  'response_received',
  'response_sent',
  'quoted',
  'waiting_customer',
  'converted',
  'lost',
  'closed',
  'cancelled',
  'unresolved',
];

export interface CreateRfqRequest {
  requesterCompanyId?: string;
  requesterContactId?: string;
  requesterCompanyName: string;
  requesterContactName?: string;
  requesterContactEmail?: string;
  responsibleUserId?: string;
  responsibleRoleCode?: string;
  responsibleUser?: string;
  targetResponseAt?: string;
  incotermCode?: string | null;
  incotermPlace?: string | null;
  notes?: string;
  nextAction?: string;
  waitingPartyType?: 'customer' | 'supplier' | 'internal' | 'system' | 'other';
  waitingPartyId?: string;
  waitingPartyName?: string;
  waitingReason?: string;
  lines?: Array<{
    requestedText: string;
    productId?: string;
    productName?: string;
    quantity?: number | null;
    uom?: string;
    targetPrice?: string;
    requestedDueDate?: string;
  }>;
}

export interface UpdateRfqStatusRequest {
  status: RfqStatus;
  notes?: string;
}

export interface UpdateRfqRequest {
  /** Display metadata only; does not create or reassign CRM companies. */
  dealerCompanyName?: string | null;
  endCustomerCompanyName?: string | null;
  responsibleUser?: string;
  assignedPurchaser?: string;
  targetResponseAt?: string;
  incotermCode?: string | null;
  incotermPlace?: string | null;
  notes?: string;
  nextAction?: string;
}

export interface AppendRfqLinesRequest {
  expectedLineCount: number;
  lines: Array<{ requestedText: string; quantity?: number | null; uom: string }>;
}

export interface RfqWorkspace {
  rfq: RfqListItem & {
    reviewedAppendTarget?: { id: string; updatedAt: string; linesHash: string; lineIds: string[] };
    participants?: TransactionParticipants | null;
    participantsVersion?: number;
    dealerCompanyName: string | null;
    endCustomerCompanyId?: string | null;
    endCustomerCompanyName: string | null;
    sourceThreadId: string | null;
    notes: string;
    nextAction: string;
  };
  lines: RfqLine[];
  sourceThread: {
    id: string;
    subject: string;
    sourceType: string;
  } | null;
  sourceCapture: {
    id: string;
    sourceType: string;
  } | null;
  linkedQuotations: LinkedQuotationSummary[];
  timeline: Array<{
    at: string;
    label: string;
    actor: string;
  }>;
}
