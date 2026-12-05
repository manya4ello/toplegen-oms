export interface IntakeMessage {
  id: string;
  direction: 'incoming' | 'outgoing' | 'note';
  senderText: string;
  bodyText: string;
  receivedAt: string;
  /** Durable server arrival; provider receivedAt may be older after delayed sync. */
  persistedAt?: string;
  recipients?: { readonly to: readonly string[]; readonly cc: readonly string[] } | null;
  machineReasonCode?: string | null;
  channel?: string | null;
  contentType?: string;
  state?: string;
  preparerType?: string | null;
  preparerLogin?: string | null;
  editorLogin?: string | null;
  approverLogin?: string | null;
  senderLogin?: string | null;
  providerMessageId?: string | null;
  failureCode?: string | null;
  failureDetail?: string | null;
  attachments?: Array<{
    id: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
  }>;
}

export interface CommunicationDraftSummary {
  id: string;
  bodyText: string;
  channel: string | null;
  state: string;
  riskLevel: string | null;
  autonomyMode: string | null;
  revision: number;
  preparerType: string | null;
  preparerLogin: string | null;
  editorLogin: string | null;
  approverLogin: string | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface CommunicationTransportSummary {
  id: string;
  channel: string;
  connectorId: string | null;
  externalThreadRef: string;
  label: string | null;
  isActive: boolean;
  disabledAt: string | null;
}

export interface InboxThreadListItem {
  id: string;
  sourceType: string;
  subject: string;
  senderText: string;
  status: 'new' | 'assigned' | 'linked' | 'converted' | 'archived';
  assignedUser: string | null;
  companyName: string | null;
  contactName: string | null;
  receivedAt: string;
  version?: string;
  latestMessagePreview: string;
  latestDirection?: 'incoming' | 'outgoing' | 'note';
  latestRecipients?: readonly string[];
  /** True until this user has opened the exact thread workspace. */
  isUnread?: boolean;
  linkedEntityType?: string | null;
  linkedEntityId?: string | null;
}

export interface InboxThreadMetrics {
  /** Threads this user has not opened. */
  unread: number;
  /** Threads that do not yet have a triage outcome. */
  untriaged: number;
  /** Active inbox tasks assigned to/created by/executed by this user. */
  actionRequired: number;
}

export interface InboxThreadWorkspace {
  workMatch?: (import('./inbox-work-match').WorkMatch & {applied:boolean;revoked:boolean})|null;
  thread: InboxThreadListItem & {
    externalThreadRef: string;
    riskLevel: 'normal' | 'attention' | 'urgent';
    suggestedCompanyName: string | null;
    intakeType:
      | 'rfq'
      | 'question'
      | 'complaint'
      | 'payment_inquiry'
      | 'other'
      | null;
    linkedEntityType: string | null;
    linkedEntityId: string | null;
    linkedEntityRef: string | null;
  };
  messages: IntakeMessage[];
  availableCompanies: Array<{ id: string; displayName: string }>;
  linkedRfqId: string | null;
  /** Durable recovery/control task derived from the capture relationship. */
  controlledTaskId?: string | null;
  drafts?: CommunicationDraftSummary[];
  transports?: CommunicationTransportSummary[];
  deliveryAttempts?: Array<{
    id: string;
    messageId: string;
    attemptNo: number;
    retryCount: number;
    status: string;
    channel: string;
    recipient: string;
    senderIdentityId: string | null;
    providerMessageId: string | null;
    failureCode: string | null;
    failureDetail: string | null;
    createdAt: string;
    finishedAt: string | null;
  }>;
  lastDelivery?: import('../communication/communication.types').CommunicationSendResult;
}

export interface LinkEntityRequest {
  entityType: 'rfq' | 'sales_order' | 'purchase_order' | 'shipment' | 'claim';
  entityId: string;
  entityRef: string;
}

export interface AssignThreadRequest {
  assignedUser: string;
}

export interface LinkCompanyRequest {
  companyId: string;
}

export interface ReplyRequest {
  text: string;
  /** 'reply' (default) sends outbound + may forward via Telegram/email; 'note' is internal-only */
  kind?: 'reply' | 'note';
  /** Override channel for outbound (defaults to thread.sourceType). Ignored for kind='note'. */
  channel?: string;
  recipient?: string;
  senderIdentityId?: string;
  draftId?: string;
  expectedDraftRevision?: number;
  operationalLinks?: import('../communication/communication.types').CommunicationOperationalLinkInput[];
}

export interface DraftReplyRequest {
  lang?: string;
  channel?: import('../communication/communication.types').CommunicationChannel;
}

export interface DraftReplyResponse {
  draft: string;
  draftId?: string;
  revision?: number;
  state?: string;
  autonomyMode?: string | null;
}

export interface CreateThreadFromEmailInput {
  /** Legacy Gmail compatibility only. */
  gmailMessageId?: string;
  provider?: 'gmail' | 'microsoft' | 'imap';
  providerMessageId: string;
  providerThreadId?: string | null;
  rfcMessageId?: string | null;
  connectorId?: string;
  sourceRunId?: string;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  bodyText: string;
  receivedAt: string;
  machineFacts?: import('../email/email.types').IncomingEmailMachineFacts;
  attachments?: readonly import('../email/email.types').IncomingEmailAttachmentEnvelope[];
  attachmentLoader?: import('../email/email.types').IncomingEmailAttachmentLoader;
}

export type InboxOutcomeCode =
  | 'no_action_required'
  | 'wait_for_information';

export interface SetInboxOutcomeRequest {
  outcome: InboxOutcomeCode;
  expectedVersion: string;
  reasonCode?: string;
  reason?: string;
}

export interface InboxOutcomeResult {
  threadId: string;
  outcome: InboxOutcomeCode;
  threadStatus: 'archived' | 'assigned';
  captureId: string | null;
  canceledTaskId: string | null;
  canceledHandoffIds: string[];
  providerEffect: 'none';
  version: string;
}
