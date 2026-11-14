export interface EmailConnectionRecord {
  id: string;
  accountEmail: string;
  displayName: string | null;
  isActive: boolean;
  tokenExpiresAt: string | null;
}

export interface SendEmailRequest {
  to: string;
  subject: string;
  bodyHtml: string;
  bodyText?: string;
  attachments?: Array<{
    filename: string;
    contentBase64: string;
    mimeType: string;
  }>;
  linkedEntityType?: string;
  linkedEntityId?: string;
  linkedEntityNo?: string;
}

export interface IncomingEmailData {
  /**
   * Provider-native immutable identity. This is the only inbound dedup key;
   * callers must never synthesize a shared fallback such as "unknown".
   */
  providerMessageId: string;
  /** Legacy Gmail compatibility only. New provider-neutral paths do not use it. */
  gmailMessageId?: string;
  /** Provider thread identity when the transport exposes one. */
  providerThreadId?: string | null;
  /** RFC 5322 Message-ID. This is evidence, not the provider dedup key. */
  rfcMessageId?: string | null;
  fromEmail: string;
  fromName: string | null;
  subject: string;
  bodyText: string;
  receivedAt: string;
  /**
   * Bounded, provider-neutral facts used by deterministic intake policy. Raw
   * provider headers are intentionally never exposed past the safety boundary.
   */
  machineFacts?: IncomingEmailMachineFacts;
  /** Durable observation-batch identity when the provider exposes one. */
  sourceRunId?: string;
  attachments?: readonly IncomingEmailAttachmentEnvelope[];
  /** Loads one descriptor only after its immutable manifest has been sealed. */
  attachmentLoader?: IncomingEmailAttachmentLoader;
}

export interface IncomingEmailMachineFacts {
  readonly recipients: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
  };
  readonly autoSubmitted: string | null;
  readonly contentType: string | null;
  readonly reportType: string | null;
  readonly inReplyTo: string | null;
  readonly references: readonly string[];
}

/**
 * Lazy provider body. The provider receives the caller's hard byte ceiling and
 * yields bounded raw chunks; the safety boundary stops reading at the first
 * over-limit chunk, before the whole message can be allocated.
 */
export interface IncomingEmailBodyReader {
  readonly contentType: 'text/plain' | 'text/html';
  read(input: { readonly maxBytes: number }): AsyncIterable<Uint8Array>;
}

/** Provider-neutral metadata plus a lazy raw body for connector sync. */
export interface IncomingEmailEnvelope extends Omit<
  IncomingEmailData,
  'bodyText'
> {
  readonly body: IncomingEmailBodyReader;
  /**
   * Provider observation that cannot be materialized safely but has a stable
   * provider identity. The shared safety boundary records it durably as a
   * controlled failure before any body or attachment reader is invoked.
   */
  readonly observationFailureCode?: string;
}

/** Immutable provider descriptor. It deliberately contains no attachment bytes. */
export interface IncomingEmailAttachmentEnvelope {
  readonly providerAttachmentId: string | null;
  readonly providerPartPath: string;
  readonly ordinal: number;
  readonly fileName: string;
  readonly mimeType: string;
  readonly contentId: string | null;
  readonly disposition: string | null;
  readonly declaredSize: number;
}

export type IncomingEmailAttachmentContent =
  | { readonly encoding: 'buffer'; readonly data: Buffer }
  | { readonly encoding: 'base64url'; readonly data: string };

export type IncomingEmailAttachmentLoader = (
  descriptor: IncomingEmailAttachmentEnvelope,
) => Promise<IncomingEmailAttachmentContent>;
