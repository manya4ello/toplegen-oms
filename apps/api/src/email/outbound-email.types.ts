export type OutboundEmailProvider = 'gmail' | 'microsoft' | 'smtp';

export type OutboundEmailErrorPhase = 'before_submission' | 'outcome_unknown';

export interface OutboundEmailIdentity {
  id: string;
  provider: OutboundEmailProvider;
  /**
   * Legacy identities use their historical connection ID; registry identities
   * use the immutable EmailConnector ID. The `id` namespace distinguishes the
   * registry providers (`gmail:<legacy id>`, `google:<connector id>`, or
   * `microsoft:<connector id>`).
   */
  connectionId: string;
  actorUserId: string;
  ownership: 'personal' | 'organization' | 'legacy';
  fromEmail: string;
  displayName: string | null;
  /**
   * Persistent identity snapshot. Registry connectors include lifecycle,
   * credential, and restore generations so a reserved send cannot cross a
   * reconnect, disable, or restore boundary.
   */
  version: string;
  /** Hash of provider, connection, tenant, actor, address, name, and version. */
  fingerprint: string;
  /** Actor, role, permission, and effective grant snapshot for this send. */
  authorizationVersion: string;
  authorizationFingerprint: string;
  ready: boolean;
  reason: string | null;
}

export type ExpectedOutboundEmailIdentity = Pick<
  OutboundEmailIdentity,
  | 'provider'
  | 'connectionId'
  | 'fromEmail'
  | 'displayName'
  | 'version'
  | 'fingerprint'
  | 'ownership'
  | 'authorizationVersion'
  | 'authorizationFingerprint'
>;

export interface OutboundEmailSendCommand {
  identityId: string;
  /** Immutable identity snapshot captured with the delivery reservation. */
  expectedIdentity: ExpectedOutboundEmailIdentity;
  to: string;
  subject: string;
  bodyText: string;
  bodyHtml?: string | null;
  attachments?: Array<{
    fileName: string;
    mimeType: string;
    /** Immutable bytes loaded by the server from an authorized artifact. */
    content: Uint8Array;
    sha256: string;
  }>;
  /** Stable RFC 5322 Message-ID, including angle brackets. */
  rfcMessageId: string;
}

export interface OutboundEmailSendEvidence {
  provider: OutboundEmailProvider;
  identityId: string;
  fromEmail: string;
  rfcMessageId: string;
  providerMessageId: string | null;
  acceptedAt: string;
}

export interface OutboundEmailLookupResult {
  status: 'confirmed_delivered' | 'confirmed_not_delivered' | 'unknown';
  providerMessageId: string | null;
}

export class OutboundEmailGatewayError extends Error {
  constructor(
    readonly phase: OutboundEmailErrorPhase,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OutboundEmailGatewayError';
  }
}

export function classifyOutboundEmailError(
  error: unknown,
): OutboundEmailErrorPhase {
  return error instanceof OutboundEmailGatewayError
    ? error.phase
    : 'outcome_unknown';
}
