import type { AuthUser } from '../auth/auth.types';
import type { OutboundEmailIdentity } from '../email/outbound-email.types';

export const COMMUNICATION_CHANNELS = ['email', 'telegram', 'whatsapp'] as const;
export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

export const COMMUNICATION_RISK_LEVELS = ['normal', 'attention', 'urgent'] as const;
export type CommunicationRiskLevel = (typeof COMMUNICATION_RISK_LEVELS)[number];

export const COMMUNICATION_AUTONOMY_MODES = [
  'read_only',
  'draft_only',
  'approval_required',
  'autonomous',
] as const;
export type CommunicationAutonomyMode = (typeof COMMUNICATION_AUTONOMY_MODES)[number];

export interface CommunicationPolicyInput {
  roleCode: string;
  channel: CommunicationChannel | '*';
  action: 'reply' | 'alert' | 'approval' | 'delegation' | 'capture' | '*';
  riskLevel: CommunicationRiskLevel | '*';
  autonomyMode: CommunicationAutonomyMode;
  isActive?: boolean;
}

export interface ResolvedCommunicationPolicy {
  id: string | null;
  roleCode: string;
  channel: CommunicationChannel | '*';
  action: string;
  riskLevel: CommunicationRiskLevel | '*';
  autonomyMode: CommunicationAutonomyMode;
  source: 'configured' | 'safe_default';
}

export interface CommunicationOperationalLinkInput {
  entityType: string;
  entityId: string;
  entityRef?: string | null;
  role?: string;
}

export interface CreateCommunicationDraftInput {
  channel: CommunicationChannel;
  bodyText: string;
  riskLevel: CommunicationRiskLevel;
  source: 'ai_assistant' | 'human';
}

export interface SendCommunicationInput {
  channel: CommunicationChannel;
  text: string;
  recipient?: string;
  senderIdentityId?: string;
  draftId?: string;
  expectedDraftRevision?: number;
  operationalLinks?: CommunicationOperationalLinkInput[];
}

export interface ComposeOperationalEmailInput {
  recipient: string;
  subject: string;
  text: string;
  senderIdentityId?: string;
  entityType?: string;
  entityId?: string;
  entityRef?: string;
}

export interface ComposeOperationalEmailResult {
  ok: true;
  threadId: string;
  messageId: string;
  state:
    | 'draft'
    | 'approval_required'
    | 'approved'
    | 'sent'
    | 'failed_before_send'
    | 'outcome_unknown';
  sentAt: string | null;
  replayed: boolean;
}

export interface PreparedCommunicationTransport {
  channel: CommunicationChannel;
  connectorId: string | null;
  recipient: string;
  senderIdentityId: string;
  emailIdentity?: OutboundEmailIdentity;
}

export interface CommunicationTransportEvidence {
  provider: string;
  connectorId: string | null;
  senderIdentityId: string;
  providerMessageId: string | null;
  acceptedAt: string;
}

export interface CommunicationSendResult {
  messageId: string;
  threadId: string;
  channel: CommunicationChannel;
  state: 'sent' | 'failed_before_send' | 'outcome_unknown';
  recipient: string;
  providerMessageId: string | null;
  replayed: boolean;
  sentAt: string | null;
}

export type CommunicationPolicyActor = Pick<
  AuthUser,
  'id' | 'tenantId' | 'login' | 'roles'
>;
