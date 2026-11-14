import type {
  EmailConnectorOwnership,
  EmailConnectorProvider,
} from '@prisma/client';
import type { IncomingEmailEnvelope } from './email.types';

export interface EmailConnectorSyncItem {
  /** Provider payload whose body remains lazy until the safety boundary. */
  message: IncomingEmailEnvelope;
  /** Cursor that is safe to persist only after this exact item is durable. */
  checkpointCursor: string;
  /** Releases provider-local temporary payload custody after durable capture. */
  dispose?: () => Promise<void>;
}

export interface EmailConnectorSyncPage {
  items: readonly EmailConnectorSyncItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface EmailConnectorPreparedCredential {
  /** Ephemeral provider credential passed to pullPage and never persisted. */
  credential: unknown;
  /** Rotating providers return the replacement for generation-CAS custody. */
  replacementCredential?: {
    credentialType: string;
    purpose: string;
    value: unknown;
    expiresAt?: Date | null;
  } | null;
}

export type EmailSyncMode = 'live' | 'history';

/**
 * Provider-neutral signal that a durable OAuth grant can no longer be used.
 * The coordinator owns the lifecycle transition so adapters cannot bypass the
 * connector generation fences or leak provider error details into health.
 */
export class EmailConnectorReauthRequiredError extends Error {
  readonly code = 'EMAIL_CONNECTOR_REAUTH_REQUIRED';

  constructor() {
    super('The email connector requires authorization again');
    this.name = 'EmailConnectorReauthRequiredError';
  }
}

/**
 * Stateless connector adapter contract. Credentials and cursor are supplied on
 * every call; adapters must not own polling timers, grants, or checkpoints.
 */
export interface EmailConnectorProviderAdapter {
  readonly provider: EmailConnectorProvider;
  readonly credentialType: string;
  readonly credentialPurpose: string;
  /**
   * Optional provider preflight executed under the coordinator lease. It may
   * exchange a durable refresh credential for an ephemeral access credential.
   * Any replacement secret is committed by the coordinator through the vault
   * before provider mailbox reads begin.
   */
  prepareCredential?(input: {
    connectorId: string;
    providerTenantId: string;
    providerMailboxId: string;
    ownership: EmailConnectorOwnership;
    credential: unknown;
  }): Promise<EmailConnectorPreparedCredential>;
  pullPage(input: {
    tenantId: string;
    connectorId: string;
    providerTenantId: string;
    providerMailboxId: string;
    ownership: EmailConnectorOwnership;
    folderKey: string;
    mode: EmailSyncMode;
    /** Immutable first-readable-activation boundary for live intake. */
    cutoffAt: Date;
    cursor: string | null;
    credential: unknown;
    credentialGeneration: number;
    lifecycleGeneration: number;
    restoreGeneration: bigint;
    /** Fails closed when reconfiguration/disconnect fenced this pull. */
    assertCurrent: () => Promise<void>;
    limit: number;
  }): Promise<EmailConnectorSyncPage>;
}

export const EMAIL_CONNECTOR_ADAPTERS = Symbol('EMAIL_CONNECTOR_ADAPTERS');
