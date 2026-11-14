export type EmailOwnership = 'PERSONAL' | 'ORGANIZATION';
export type EmailProvider = 'GOOGLE' | 'MICROSOFT' | 'SMTP_IMAP';
export type EmailLifecycle =
  | 'STAGED'
  | 'REAUTH_REQUIRED'
  | 'ACTIVE'
  | 'DEGRADED'
  | 'LOCALLY_DISABLED'
  | 'REVOCATION_PENDING'
  | 'MANUAL_ACTION_REQUIRED'
  | 'DISCONNECTED';
export type EmailHistorySyncState =
  | 'NOT_REQUESTED'
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED';

export interface EmailGrantView {
  id: string;
  userId: string | null;
  roleCode: string | null;
  canRead: boolean;
  canSend: boolean;
  canManage: boolean;
  isActive: boolean;
  version: number;
  user?: { displayName: string; login: string } | null;
  role?: { displayName: string } | null;
}

export interface EmailConnectorView {
  id: string;
  provider: EmailProvider;
  ownership: EmailOwnership;
  lifecycle: EmailLifecycle;
  canonicalEmail: string;
  oauthCapability: 'SEND_ONLY' | 'READ_SEND' | null;
  readHealth: 'UNKNOWN' | 'HEALTHY' | 'DEGRADED' | 'BLOCKED';
  sendHealth: 'UNKNOWN' | 'HEALTHY' | 'DEGRADED' | 'BLOCKED';
  readHealthCode: string | null;
  sendHealthCode: string | null;
  credentialGeneration: number;
  lifecycleGeneration: number;
  inboundCutoffAt: string;
  historySyncState: EmailHistorySyncState;
  historyRequestedAt: string | null;
  historyStartedAt: string | null;
  historyCompletedAt: string | null;
  historyProcessedCount: number;
  historyFailureCode: string | null;
  updatedAt: string;
  effectiveCapabilities?: {
    read: boolean;
    send: boolean;
    manage: boolean;
  };
  grants?: EmailGrantView[];
}

export interface ManagedUserOption {
  id: string;
  login: string;
  displayName: string;
  isActive: boolean;
}

export interface RoleOption {
  code: string;
  displayName: string;
}
