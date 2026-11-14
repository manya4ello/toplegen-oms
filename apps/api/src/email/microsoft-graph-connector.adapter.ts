import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EmailConnectorOwnership,
  EmailConnectorProvider,
} from '@prisma/client';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  SUPPLIER_EVIDENCE_MAX_ARTIFACTS,
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
} from '../procurement/supplier-response-evidence.types';
import {
  EmailConnectorReauthRequiredError,
  type EmailConnectorPreparedCredential,
  type EmailConnectorProviderAdapter,
  type EmailConnectorSyncPage,
} from './email-connector-provider.interface';
import {
  loadEmailSyncCursorKeyring,
  type EmailSyncCursorKeyring,
} from './email-sync-cursor-keyring';
import type {
  IncomingEmailAttachmentContent,
  IncomingEmailAttachmentEnvelope,
  IncomingEmailBodyReader,
  IncomingEmailEnvelope,
} from './email.types';

const GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';
const MICROSOFT_LOGIN_ROOT = 'https://login.microsoftonline.com';
const LEGACY_CURSOR_PREFIX = 'microsoft-graph.v1';
const CURSOR_PREFIX = 'microsoft-graph.v2';
const LEGACY_CURSOR_DOMAIN = 'microsoft-graph-connector-cursor\0';
const CURSOR_DOMAIN = 'microsoft-graph-connector-cursor-v2\0';
const MAX_CURSOR_BYTES = 128 * 1024;
const MAX_PROVIDER_ID_BYTES = 4096;
const MAX_PROVIDER_TOKEN_BYTES = 32 * 1024;
const MAX_CREDENTIAL_BYTES = 16 * 1024;
const MAX_ACCESS_TOKEN_BYTES = 64 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_BODY_JSON_BYTES = 16 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
const BODY_CHUNK_BYTES = 16 * 1024;
const MAX_RETRY_AFTER_MS = 30_000;
const MICROSOFT_TENANT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MESSAGE_METADATA_SELECT =
  'id,conversationId,internetMessageId,from,toRecipients,ccRecipients,internetMessageHeaders,subject,receivedDateTime,hasAttachments';
const ATTACHMENT_MANIFEST_SELECT =
  'id,name,contentType,size,isInline,contentId';

interface GraphRefreshCredential {
  readonly token: string;
}

interface GraphPreparedCredential {
  readonly token: string;
  readonly targetMailboxId: string;
  readonly targetMailboxKind: 'personal' | 'shared';
}

interface GraphContinuation {
  readonly kind: 'next' | 'delta';
  readonly token: string;
}

interface GraphCursor {
  readonly v: 1;
  readonly connectorId: string;
  readonly folderKey: 'INBOX';
  readonly mailboxBinding: string;
  readonly pendingMessageIds: readonly string[];
  readonly continuation: GraphContinuation | null;
}

interface GraphInstallationConfig {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly cursorKeyring: EmailSyncCursorKeyring;
}

interface GraphMessageMetadata {
  readonly id: string;
  readonly conversationId: string | null;
  readonly internetMessageId: string | null;
  readonly fromEmail: string;
  readonly fromName: string | null;
  readonly subject: string;
  readonly receivedAt: string;
  readonly toRecipients: readonly string[];
  readonly ccRecipients: readonly string[];
  readonly autoSubmitted: string | null;
  readonly contentType: string | null;
  readonly inReplyTo: string | null;
  readonly references: readonly string[];
}

class GraphPayloadLimitError extends Error {}

@Injectable()
export class MicrosoftGraphConnectorAdapter implements EmailConnectorProviderAdapter {
  readonly provider = EmailConnectorProvider.MICROSOFT;
  readonly credentialType = 'oauth_token';
  readonly credentialPurpose = 'refresh_token';

  async prepareCredential(input: {
    connectorId: string;
    providerTenantId: string;
    providerMailboxId: string;
    ownership: EmailConnectorOwnership;
    credential: unknown;
  }): Promise<EmailConnectorPreparedCredential> {
    requireSafeText(input.connectorId, 'connectorId', MAX_PROVIDER_ID_BYTES);
    const targetMailboxId = requireSafeText(
      input.providerMailboxId,
      'providerMailboxId',
      MAX_PROVIDER_ID_BYTES,
    );
    const refreshCredential = readRefreshCredential(input.credential);
    const installation = readInstallationConfig();
    const providerTenantId = requireSafeText(
      input.providerTenantId,
      'providerTenantId',
      MAX_PROVIDER_ID_BYTES,
    );
    if (
      providerTenantId.toLowerCase() !== installation.tenantId.toLowerCase()
    ) {
      throw new EmailConnectorReauthRequiredError();
    }
    const refreshed = await refreshAccessToken(
      installation,
      refreshCredential.token,
    );
    return {
      credential: {
        token: refreshed.accessToken,
        targetMailboxId,
        targetMailboxKind:
          input.ownership === EmailConnectorOwnership.PERSONAL
            ? 'personal'
            : 'shared',
      } satisfies GraphPreparedCredential,
      ...(refreshed.replacementRefreshToken === refreshCredential.token
        ? {}
        : {
            replacementCredential: {
              credentialType: this.credentialType,
              purpose: this.credentialPurpose,
              value: { token: refreshed.replacementRefreshToken },
              expiresAt: null,
            },
          }),
    };
  }

  async pullPage(input: {
    connectorId: string;
    folderKey: string;
    cursor: string | null;
    credential: unknown;
    limit: number;
  }): Promise<EmailConnectorSyncPage> {
    const connectorId = requireSafeText(
      input.connectorId,
      'connectorId',
      MAX_PROVIDER_ID_BYTES,
    );
    const folderKey = normalizeFolderKey(input.folderKey);
    const limit = requireLimit(input.limit);
    const credential = readPreparedCredential(input.credential);
    const installation = readInstallationConfig();
    const mailboxBinding = bindMailbox(credential.targetMailboxId);
    const legacyMailboxBinding = bindLegacyMailbox(
      credential.targetMailboxId,
      installation.clientSecret,
    );
    let cursor = input.cursor
      ? decodeCursor(
          input.cursor,
          installation.cursorKeyring,
          installation.clientSecret,
          connectorId,
          folderKey,
          mailboxBinding,
          legacyMailboxBinding,
        )
      : initialCursor(connectorId, folderKey, mailboxBinding);

    const accessToken = credential.token;
    const mailboxBase = mailboxResourceBase(credential.targetMailboxId);

    if (cursor.pendingMessageIds.length === 0) {
      cursor = await this.fetchDeltaPage({
        accessToken,
        cursor,
        limit,
        mailboxBase,
      });
    }

    if (cursor.pendingMessageIds.length === 0) {
      return {
        items: [],
        nextCursor: encodeCursor(cursor, installation.cursorKeyring),
        hasMore: cursor.continuation?.kind === 'next',
      };
    }

    // One envelope per adapter page is deliberate. The coordinator can make
    // this message durable (or record one controlled failure) before the next
    // provider message is materialized.
    const messageId = cursor.pendingMessageIds[0]!;
    const checkpoint: GraphCursor = {
      ...cursor,
      pendingMessageIds: cursor.pendingMessageIds.slice(1),
    };
    const checkpointCursor = encodeCursor(
      checkpoint,
      installation.cursorKeyring,
    );
    const message = await this.fetchEnvelope({
      accessToken,
      mailboxBase,
      messageId,
    });

    return {
      items: [{ message, checkpointCursor }],
      nextCursor: checkpointCursor,
      hasMore:
        checkpoint.pendingMessageIds.length > 0 ||
        checkpoint.continuation?.kind === 'next',
    };
  }

  private async fetchDeltaPage(input: {
    accessToken: string;
    cursor: GraphCursor;
    limit: number;
    mailboxBase: string;
  }): Promise<GraphCursor> {
    const url = deltaUrl(input.mailboxBase, input.cursor.continuation);
    let response: Response;
    try {
      response = await graphGet(url, input.accessToken, {
        Prefer: `IdType="ImmutableId", odata.maxpagesize=${Math.min(input.limit, 25)}`,
      });
    } catch (error) {
      if (providerStatus(error) === 410) throw invalidDeltaCursor();
      throw error;
    }
    const payload = await readJsonRecord(response, MAX_JSON_BYTES);
    const messageIds = readDeltaMessageIds(payload.value);
    const continuation = readContinuation(payload, input.mailboxBase);
    return {
      ...input.cursor,
      pendingMessageIds: messageIds,
      continuation,
    };
  }

  private async fetchEnvelope(input: {
    accessToken: string;
    mailboxBase: string;
    messageId: string;
  }): Promise<IncomingEmailEnvelope> {
    const messageBase = `${input.mailboxBase}/messages/${encodeURIComponent(input.messageId)}`;
    let metadataResponse: Response;
    try {
      metadataResponse = await graphGet(
        withSelect(messageBase, MESSAGE_METADATA_SELECT),
        input.accessToken,
        { Prefer: 'IdType="ImmutableId"' },
      );
    } catch (error) {
      if (providerStatus(error) === 404) {
        return unavailableMessageEnvelope(input.messageId);
      }
      throw error;
    }
    const metadata = readMessageMetadata(
      await readJsonRecord(metadataResponse, MAX_JSON_BYTES),
      input.messageId,
    );

    // Listing only descriptor fields seals attachment identities and declared
    // sizes without transferring contentBytes or message body content.
    let attachmentResponse: Response;
    try {
      attachmentResponse = await graphGet(
        attachmentManifestUrl(messageBase),
        input.accessToken,
        { Prefer: 'IdType="ImmutableId"' },
      );
    } catch (error) {
      if (providerStatus(error) === 404) {
        return unavailableMessageEnvelope(input.messageId);
      }
      throw error;
    }
    const attachmentPayload = await readJsonRecord(
      attachmentResponse,
      MAX_JSON_BYTES,
    );
    const attachments = readAttachmentManifest(attachmentPayload);
    const manifestIsIncomplete = Object.prototype.hasOwnProperty.call(
      attachmentPayload,
      '@odata.nextLink',
    );

    return {
      providerMessageId: metadata.id,
      providerThreadId: metadata.conversationId,
      rfcMessageId: metadata.internetMessageId,
      fromEmail: metadata.fromEmail,
      fromName: metadata.fromName,
      subject: metadata.subject,
      receivedAt: metadata.receivedAt,
      machineFacts: {
        recipients: {
          to: metadata.toRecipients,
          cc: metadata.ccRecipients,
        },
        autoSubmitted: metadata.autoSubmitted,
        contentType: metadata.contentType,
        reportType: reportTypeFromContentType(metadata.contentType),
        inReplyTo: metadata.inReplyTo,
        references: metadata.references,
      },
      ...(manifestIsIncomplete
        ? {
            observationFailureCode:
              'EMAIL_MICROSOFT_ATTACHMENT_MANIFEST_TRUNCATED',
          }
        : {}),
      attachments,
      attachmentLoader: createAttachmentLoader(
        input.accessToken,
        messageBase,
        attachments,
      ),
      body: createBodyReader(input.accessToken, messageBase, metadata.id),
    };
  }
}

function unavailableMessageEnvelope(
  providerMessageId: string,
): IncomingEmailEnvelope {
  return {
    providerMessageId,
    providerThreadId: null,
    rfcMessageId: null,
    fromEmail: 'unavailable@microsoft.invalid',
    fromName: null,
    subject: '',
    receivedAt: new Date(0).toISOString(),
    observationFailureCode: 'EMAIL_MICROSOFT_MESSAGE_GONE',
    attachments: [],
    body: {
      contentType: 'text/plain',
      async *read(): AsyncIterable<Uint8Array> {
        // The shared safety boundary quarantines this observation before read.
      },
    },
  };
}

function readInstallationConfig(): GraphInstallationConfig {
  const tenantId = requireInstallationEnv('MICROSOFT_TENANT_ID');
  if (!MICROSOFT_TENANT_PATTERN.test(tenantId)) {
    throw providerConfigurationError();
  }
  return {
    tenantId,
    clientId: requireInstallationEnv('MICROSOFT_CLIENT_ID'),
    clientSecret: requireInstallationEnv('MICROSOFT_CLIENT_SECRET'),
    cursorKeyring: loadEmailSyncCursorKeyring(),
  };
}

function requireInstallationEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value || value.length > 2048 || hasAsciiControl(value)) {
    throw providerConfigurationError();
  }
  return value;
}

function providerConfigurationError(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    code: 'EMAIL_MICROSOFT_PROVIDER_NOT_CONFIGURED',
    message: 'Microsoft Graph is not configured for this installation',
  });
}

function readRefreshCredential(value: unknown): GraphRefreshCredential {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'token')) {
    throw invalidCredential();
  }
  const token = boundedText(value.token, MAX_CREDENTIAL_BYTES);
  if (!token) throw invalidCredential();
  return { token };
}

function readPreparedCredential(value: unknown): GraphPreparedCredential {
  if (
    !isRecord(value) ||
    Object.keys(value).some(
      (key) => !['token', 'targetMailboxId', 'targetMailboxKind'].includes(key),
    )
  ) {
    throw invalidCredential();
  }
  const token = boundedText(value.token, MAX_CREDENTIAL_BYTES);
  const targetMailboxId = boundedText(
    value.targetMailboxId,
    MAX_PROVIDER_ID_BYTES,
  );
  if (
    !token ||
    !targetMailboxId ||
    !['personal', 'shared'].includes(String(value.targetMailboxKind))
  ) {
    throw invalidCredential();
  }
  return {
    token,
    targetMailboxId,
    targetMailboxKind: value.targetMailboxKind as 'personal' | 'shared',
  };
}

function invalidCredential(): BadRequestException {
  return new BadRequestException({
    code: 'EMAIL_MICROSOFT_CREDENTIAL_INVALID',
    message: 'The Microsoft refresh-token credential is invalid',
  });
}

async function refreshAccessToken(
  installation: GraphInstallationConfig,
  refreshToken: string,
): Promise<{
  accessToken: string;
  replacementRefreshToken: string;
}> {
  const response = await fetch(
    `${MICROSOFT_LOGIN_ROOT}/${encodeURIComponent(installation.tenantId)}/oauth2/v2.0/token`,
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: installation.clientId,
        client_secret: installation.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
    },
  );
  if (!response.ok) {
    const providerError = await readOAuthError(response);
    if (isReauthorizationFailure(response.status, providerError)) {
      throw new EmailConnectorReauthRequiredError();
    }
    throw new ServiceUnavailableException({
      code: 'EMAIL_MICROSOFT_TOKEN_REFRESH_FAILED',
      message: 'Microsoft OAuth token refresh failed',
      providerStatus: response.status,
    });
  }
  const payload = await readJsonRecord(response, MAX_JSON_BYTES);
  const accessToken = boundedText(payload.access_token, MAX_ACCESS_TOKEN_BYTES);
  const replacementRefreshToken = boundedText(
    payload.refresh_token,
    MAX_CREDENTIAL_BYTES,
  );
  if (
    !accessToken ||
    !replacementRefreshToken ||
    typeof payload.token_type !== 'string' ||
    payload.token_type.toLowerCase() !== 'bearer'
  ) {
    throw new ServiceUnavailableException({
      code: 'EMAIL_MICROSOFT_TOKEN_RESPONSE_INVALID',
      message: 'Microsoft OAuth token refresh failed',
    });
  }
  return { accessToken, replacementRefreshToken };
}

async function readOAuthError(response: Response): Promise<{
  code: string | null;
  description: string | null;
}> {
  try {
    const buffer = await readResponseBuffer(response, MAX_ERROR_BYTES);
    const payload: unknown = JSON.parse(buffer.toString('utf8'));
    if (!isRecord(payload)) return { code: null, description: null };
    return {
      code: boundedText(payload.error, 1024),
      description: boundedText(payload.error_description, MAX_ERROR_BYTES),
    };
  } catch {
    await response.body?.cancel().catch(() => undefined);
    return { code: null, description: null };
  }
}

function isReauthorizationFailure(
  status: number,
  error: { code: string | null; description: string | null },
): boolean {
  if (![400, 401, 403].includes(status)) return false;
  const detail = `${error.code ?? ''} ${error.description ?? ''}`.toLowerCase();
  return (
    detail.includes('invalid_grant') ||
    detail.includes('interaction_required') ||
    detail.includes('consent_required') ||
    detail.includes('conditionalaccess') ||
    detail.includes('aadsts53003')
  );
}

function mailboxResourceBase(targetMailboxId: string): string {
  return `${GRAPH_ROOT}/users/${encodeURIComponent(targetMailboxId)}/mailFolders/inbox`;
}

function deltaUrl(
  mailboxBase: string,
  continuation: GraphContinuation | null,
): string {
  const url = new URL(`${mailboxBase}/messages/delta`);
  if (continuation) {
    url.searchParams.set(
      continuation.kind === 'next' ? '$skiptoken' : '$deltatoken',
      continuation.token,
    );
  } else {
    url.searchParams.set('changeType', 'created');
    url.searchParams.set('$select', 'id');
  }
  return url.toString();
}

function withSelect(url: string, fields: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('$select', fields);
  return parsed.toString();
}

function attachmentManifestUrl(messageBase: string): string {
  const parsed = new URL(`${messageBase}/attachments`);
  parsed.searchParams.set('$select', ATTACHMENT_MANIFEST_SELECT);
  // One sentinel descriptor lets the provider-neutral boundary quarantine an
  // over-count message without following or materializing an unbounded list.
  parsed.searchParams.set('$top', String(SUPPLIER_EVIDENCE_MAX_ARTIFACTS + 1));
  return parsed.toString();
}

function initialCursor(
  connectorId: string,
  folderKey: 'INBOX',
  mailboxBinding: string,
): GraphCursor {
  return {
    v: 1,
    connectorId,
    folderKey,
    mailboxBinding,
    pendingMessageIds: [],
    continuation: null,
  };
}

function encodeCursor(
  cursor: GraphCursor,
  keyring: EmailSyncCursorKeyring,
): string {
  const payload = Buffer.from(JSON.stringify(cursor), 'utf8').toString(
    'base64url',
  );
  const signature = signCursor(payload, keyring.currentKey, CURSOR_DOMAIN);
  const encoded = `${CURSOR_PREFIX}.${keyring.currentKeyId}.${payload}.${signature}`;
  if (Buffer.byteLength(encoded, 'utf8') > MAX_CURSOR_BYTES) {
    throw new ConflictException({
      code: 'EMAIL_MICROSOFT_CURSOR_LIMIT',
      message: 'The Microsoft Graph synchronization page is too large',
    });
  }
  return encoded;
}

function decodeCursor(
  value: string,
  keyring: EmailSyncCursorKeyring,
  legacyProviderSecret: string,
  connectorId: string,
  folderKey: 'INBOX',
  mailboxBinding: string,
  legacyMailboxBinding: string,
): GraphCursor {
  if (
    Buffer.byteLength(value, 'utf8') > MAX_CURSOR_BYTES ||
    hasAsciiControl(value)
  ) {
    throw invalidCursor();
  }
  const parts = value.split('.');
  const prefix = `${parts[0]}.${parts[1]}`;
  const isCurrent = parts.length === 5 && prefix === CURSOR_PREFIX;
  const isLegacy =
    parts.length === 4 && prefix === LEGACY_CURSOR_PREFIX;
  if (!isCurrent && !isLegacy) throw invalidCursor();
  const key = isCurrent ? keyring.keys.get(parts[2]!) : legacyProviderSecret;
  if (!key) throw invalidCursor();
  const payload = parts[isCurrent ? 3 : 2]!;
  const suppliedText = parts[isCurrent ? 4 : 3]!;
  const supplied = Buffer.from(suppliedText, 'base64url');
  if (supplied.toString('base64url') !== suppliedText) throw invalidCursor();
  const expected = Buffer.from(
    signCursor(
      payload,
      key,
      isCurrent ? CURSOR_DOMAIN : LEGACY_CURSOR_DOMAIN,
    ),
    'base64url',
  );
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    throw invalidCursor();
  }
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    );
    const cursor = validateCursor(parsed);
    if (
      cursor.connectorId !== connectorId ||
      cursor.folderKey !== folderKey ||
      cursor.mailboxBinding !==
        (isCurrent ? mailboxBinding : legacyMailboxBinding)
    ) {
      throw new Error('cursor binding mismatch');
    }
    return isLegacy ? { ...cursor, mailboxBinding } : cursor;
  } catch {
    throw invalidCursor();
  }
}

function validateCursor(value: unknown): GraphCursor {
  if (
    !isRecord(value) ||
    value.v !== 1 ||
    value.folderKey !== 'INBOX' ||
    !Array.isArray(value.pendingMessageIds)
  ) {
    throw new Error('invalid cursor');
  }
  const connectorId = requireSafeText(
    value.connectorId,
    'connectorId',
    MAX_PROVIDER_ID_BYTES,
  );
  const mailboxBinding = requireSafeText(
    value.mailboxBinding,
    'mailboxBinding',
    128,
  );
  const pendingMessageIds = value.pendingMessageIds.map((id) =>
    requireProviderId(id),
  );
  if (pendingMessageIds.length > 25) throw new Error('invalid cursor');
  return {
    v: 1,
    connectorId,
    folderKey: 'INBOX',
    mailboxBinding,
    pendingMessageIds,
    continuation: readCursorContinuation(value.continuation),
  };
}

function readCursorContinuation(value: unknown): GraphContinuation | null {
  if (value === null) return null;
  if (!isRecord(value) || !['next', 'delta'].includes(String(value.kind))) {
    throw new Error('invalid cursor continuation');
  }
  return {
    kind: value.kind as 'next' | 'delta',
    token: requireSafeText(
      value.token,
      'providerDeltaToken',
      MAX_PROVIDER_TOKEN_BYTES,
    ),
  };
}

function signCursor(
  payload: string,
  secret: string | Buffer,
  domain: string,
): string {
  return createHmac('sha256', secret)
    .update(domain, 'utf8')
    .update(payload, 'utf8')
    .digest('base64url');
}

function bindMailbox(targetMailboxId: string): string {
  return createHash('sha256')
    .update('microsoft-graph-target-mailbox-v2\0', 'utf8')
    .update(targetMailboxId, 'utf8')
    .digest('base64url');
}

function bindLegacyMailbox(targetMailboxId: string, secret: string): string {
  return createHmac('sha256', secret)
    .update('microsoft-graph-target-mailbox\0', 'utf8')
    .update(targetMailboxId, 'utf8')
    .digest('base64url');
}

function invalidCursor(): BadRequestException {
  return new BadRequestException({
    code: 'EMAIL_MICROSOFT_CURSOR_INVALID',
    message: 'The Microsoft Graph synchronization cursor is invalid',
  });
}

function invalidDeltaCursor(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_MICROSOFT_DELTA_CURSOR_INVALID',
    message:
      'The Microsoft Graph delta cursor expired; restart from a safe Inbox snapshot',
    restartRequired: true,
    resetCursor: null,
  });
}

function readDeltaMessageIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new Error('Microsoft Graph delta response is malformed');
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new Error('Microsoft Graph delta entry is malformed');
    }
    if ('@removed' in entry) continue;
    const id = requireProviderId(entry.id);
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function readContinuation(
  payload: Record<string, unknown>,
  mailboxBase: string,
): GraphContinuation {
  const nextLink = payload['@odata.nextLink'];
  const deltaLink = payload['@odata.deltaLink'];
  if ((typeof nextLink === 'string') === (typeof deltaLink === 'string')) {
    throw new Error('Microsoft Graph delta continuation is malformed');
  }
  const kind = typeof nextLink === 'string' ? 'next' : 'delta';
  const rawLink = kind === 'next' ? nextLink : deltaLink;
  const link = parseGraphContinuationUrl(rawLink as string, mailboxBase);
  const parameter = kind === 'next' ? '$skiptoken' : '$deltatoken';
  const token = link.searchParams.get(parameter);
  if (
    !token ||
    Array.from(link.searchParams.keys()).some((key) => key !== parameter)
  ) {
    throw new Error('Microsoft Graph delta continuation is malformed');
  }
  return {
    kind,
    token: requireSafeText(
      token,
      'providerDeltaToken',
      MAX_PROVIDER_TOKEN_BYTES,
    ),
  };
}

function parseGraphContinuationUrl(value: string, mailboxBase: string): URL {
  const link = new URL(value);
  const expected = new URL(`${mailboxBase}/messages/delta`);
  if (
    link.protocol !== 'https:' ||
    link.origin !== expected.origin ||
    link.pathname !== expected.pathname ||
    link.username ||
    link.password ||
    link.hash
  ) {
    throw new Error('Microsoft Graph delta continuation is malformed');
  }
  return link;
}

function readMessageMetadata(
  value: Record<string, unknown>,
  expectedId: string,
): GraphMessageMetadata {
  const id = requireProviderId(value.id);
  if (id !== expectedId) {
    throw new Error('Microsoft Graph returned an unexpected message identity');
  }
  if (!isRecord(value.from) || !isRecord(value.from.emailAddress)) {
    throw new Error('Microsoft Graph message sender is malformed');
  }
  const fromEmail = requireSafeText(
    value.from.emailAddress.address,
    'fromEmail',
    1024,
  );
  const fromName = optionalSafeText(value.from.emailAddress.name, 1024);
  const subject = optionalHeaderText(value.subject) ?? '';
  const receivedAt = requireSafeText(
    value.receivedDateTime,
    'receivedDateTime',
    128,
  );
  if (Number.isNaN(Date.parse(receivedAt))) {
    throw new Error('Microsoft Graph message date is malformed');
  }
  const headers = readInternetMessageHeaders(value.internetMessageHeaders);
  return {
    id,
    conversationId: optionalProviderId(value.conversationId),
    internetMessageId: optionalHeaderText(value.internetMessageId),
    fromEmail,
    fromName,
    subject,
    receivedAt: new Date(receivedAt).toISOString(),
    toRecipients: readGraphRecipients(value.toRecipients),
    ccRecipients: readGraphRecipients(value.ccRecipients),
    autoSubmitted: headers.get('auto-submitted') ?? null,
    contentType: headers.get('content-type') ?? null,
    inReplyTo: headers.get('in-reply-to') ?? null,
    references: parseMessageReferences(headers.get('references') ?? null),
  };
}

function readGraphRecipients(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => {
    if (!isRecord(entry) || !isRecord(entry.emailAddress)) {
      throw new Error('Microsoft Graph message recipient is malformed');
    }
    return requireSafeText(entry.emailAddress.address, 'recipient', 1024)
      .trim()
      .toLowerCase();
  });
}

function readInternetMessageHeaders(value: unknown): Map<string, string> {
  const result = new Map<string, string>();
  if (value === undefined || value === null) return result;
  if (!Array.isArray(value) || value.length > 128) {
    throw new Error('Microsoft Graph message headers are malformed');
  }
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new Error('Microsoft Graph message headers are malformed');
    }
    const name = requireSafeText(entry.name, 'headerName', 128).toLowerCase();
    if (![
      'auto-submitted',
      'content-type',
      'in-reply-to',
      'references',
    ].includes(name)) continue;
    result.set(name, requireSafeText(entry.value, 'headerValue', 16 * 1024));
  }
  return result;
}

function parseMessageReferences(value: string | null): string[] {
  if (!value) return [];
  return value.match(/<[^<>\s]+>/g) ?? [];
}

function reportTypeFromContentType(value: string | null): string | null {
  const match = /(?:^|;)\s*report-type\s*=\s*"?([^;"\s]+)"?/i.exec(
    value ?? '',
  );
  return match?.[1]?.toLowerCase() ?? null;
}

function readAttachmentManifest(
  payload: Record<string, unknown>,
): readonly IncomingEmailAttachmentEnvelope[] {
  if (!Array.isArray(payload.value)) {
    throw new Error('Microsoft Graph attachment manifest is malformed');
  }
  const ids = new Set<string>();
  return payload.value.map((value, ordinal) => {
    if (!isRecord(value)) {
      throw new Error('Microsoft Graph attachment manifest is malformed');
    }
    const id = requireProviderId(value.id);
    if (ids.has(id)) {
      throw new Error('Microsoft Graph attachment identities are duplicated');
    }
    ids.add(id);
    const declaredSize = requireAttachmentSize(value.size);
    const fileName =
      optionalSafeText(value.name, 1024) ?? `unnamed-attachment-${ordinal}`;
    const mimeType =
      optionalSafeText(value.contentType, 255)?.toLowerCase() ??
      'application/octet-stream';
    const type = optionalSafeText(value['@odata.type'], 255);
    const providerAttachmentId =
      type === '#microsoft.graph.fileAttachment' ||
      type === '#microsoft.graph.itemAttachment'
        ? id
        : null;
    const isInline = value.isInline === true;
    return {
      providerAttachmentId,
      providerPartPath: `microsoft-attachment:${id}`,
      ordinal,
      fileName,
      mimeType,
      contentId: optionalSafeText(value.contentId, 1024),
      disposition: isInline ? 'inline' : 'attachment',
      declaredSize,
    };
  });
}

function createBodyReader(
  accessToken: string,
  messageBase: string,
  messageId: string,
): IncomingEmailBodyReader {
  return {
    contentType: 'text/plain',
    async *read(input: {
      readonly maxBytes: number;
    }): AsyncIterable<Uint8Array> {
      const maxBytes = requireBodyLimit(input.maxBytes);
      try {
        const response = await graphGet(
          withSelect(messageBase, 'id,body'),
          accessToken,
          {
            Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
          },
        );
        const payload = await readJsonRecord(
          response,
          Math.min(MAX_BODY_JSON_BYTES, maxBytes * 6 + 64 * 1024),
        );
        if (payload.id !== messageId || !isRecord(payload.body)) {
          throw new Error('Microsoft Graph message body is malformed');
        }
        const contentType = optionalSafeText(payload.body.contentType, 32);
        const content = payload.body.content;
        if (
          typeof content !== 'string' ||
          (contentType?.toLowerCase() !== 'text' &&
            contentType?.toLowerCase() !== 'text/plain')
        ) {
          throw new Error('Microsoft Graph message body is not plain text');
        }
        yield* yieldUtf8Bounded(content, maxBytes);
      } catch (error) {
        if (error instanceof GraphPayloadLimitError) {
          yield new Uint8Array(maxBytes);
          return;
        }
        throw error;
      }
    },
  };
}

function createAttachmentLoader(
  accessToken: string,
  messageBase: string,
  manifest: readonly IncomingEmailAttachmentEnvelope[],
): (
  descriptor: IncomingEmailAttachmentEnvelope,
) => Promise<IncomingEmailAttachmentContent> {
  const byPath = new Map(
    manifest.map((descriptor) => [descriptor.providerPartPath, descriptor]),
  );
  return async (descriptor) => {
    const captured = byPath.get(descriptor.providerPartPath);
    if (!captured || !sameAttachmentDescriptor(captured, descriptor)) {
      throw new Error(
        'Microsoft Graph attachment descriptor is not part of the captured manifest',
      );
    }
    if (!captured.providerAttachmentId) {
      throw new ConflictException({
        code: 'EMAIL_MICROSOFT_ATTACHMENT_UNSUPPORTED',
        message: 'Microsoft Graph attachment content is unsupported',
      });
    }
    const response = await graphGet(
      `${messageBase}/attachments/${encodeURIComponent(captured.providerAttachmentId)}/$value`,
      accessToken,
      { Prefer: 'IdType="ImmutableId"' },
    );
    const hardLimit = Math.min(
      SUPPLIER_EVIDENCE_MAX_FILE_BYTES + 1,
      captured.declaredSize + 1,
    );
    const data = await readResponseBuffer(response, hardLimit);
    if (data.byteLength !== captured.declaredSize) {
      throw new ConflictException({
        code: 'EMAIL_MICROSOFT_ATTACHMENT_SIZE_MISMATCH',
        message: 'Microsoft Graph attachment size changed after observation',
      });
    }
    return { encoding: 'buffer', data };
  };
}

function sameAttachmentDescriptor(
  left: IncomingEmailAttachmentEnvelope,
  right: IncomingEmailAttachmentEnvelope,
): boolean {
  return (
    left.providerAttachmentId === right.providerAttachmentId &&
    left.providerPartPath === right.providerPartPath &&
    left.ordinal === right.ordinal &&
    left.fileName === right.fileName &&
    left.mimeType === right.mimeType &&
    left.contentId === right.contentId &&
    left.disposition === right.disposition &&
    left.declaredSize === right.declaredSize
  );
}

async function graphGet(
  url: string,
  accessToken: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<Response> {
  const parsed = new URL(url);
  if (parsed.origin !== 'https://graph.microsoft.com') {
    throw new Error('Microsoft Graph request URL is invalid');
  }
  const backoffMs = [100, 400] as const;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(parsed, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...extraHeaders,
      },
    });
    if (response.ok) return response;
    const transient = [408, 425, 429, 500, 502, 503, 504].includes(
      response.status,
    );
    if (transient && attempt < backoffMs.length) {
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      const delay = retryAfter ?? backoffMs[attempt]!;
      if (delay <= MAX_RETRY_AFTER_MS) {
        await discardResponse(response, MAX_ERROR_BYTES);
        await waitForRetry(delay);
        continue;
      }
    }
    await discardResponse(response, MAX_ERROR_BYTES);
    throw graphRequestError(response.status);
  }
}

function graphRequestError(status: number): Error {
  if (status === 401 || status === 403) {
    return new EmailConnectorReauthRequiredError();
  }
  const error = new ServiceUnavailableException({
    code: 'EMAIL_MICROSOFT_PROVIDER_REQUEST_FAILED',
    message: 'Microsoft Graph request failed',
    providerStatus: status,
  });
  return error;
}

function providerStatus(error: unknown): number | null {
  if (!isRecord(error)) return null;
  const response = error.response;
  return isRecord(response) && typeof response.providerStatus === 'number'
    ? response.providerStatus
    : null;
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const normalized = value.trim();
  if (/^\d{1,6}$/.test(normalized)) {
    return Number(normalized) * 1000;
  }
  const absolute = Date.parse(normalized);
  return Number.isNaN(absolute) ? null : Math.max(0, absolute - Date.now());
}

async function waitForRetry(milliseconds: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function readJsonRecord(
  response: Response,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const buffer = await readResponseBuffer(response, maxBytes);
  try {
    const parsed: unknown = JSON.parse(buffer.toString('utf8'));
    if (!isRecord(parsed)) throw new Error('not an object');
    return parsed;
  } catch {
    throw new Error('Microsoft Graph returned malformed JSON');
  }
}

async function discardResponse(
  response: Response,
  maxBytes: number,
): Promise<void> {
  try {
    await readResponseBuffer(response, maxBytes);
  } catch {
    await response.body?.cancel().catch(() => undefined);
  }
}

async function readResponseBuffer(
  response: Response,
  maxBytes: number,
): Promise<Buffer> {
  const contentLength = response.headers.get('content-length');
  if (
    contentLength &&
    /^\d+$/.test(contentLength) &&
    Number(contentLength) > maxBytes
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new GraphPayloadLimitError('Microsoft Graph payload is too large');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new GraphPayloadLimitError(
          'Microsoft Graph payload is too large',
        );
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function* yieldUtf8Bounded(
  value: string,
  maxBytes: number,
): Iterable<Uint8Array> {
  const encoded = Buffer.from(value, 'utf8');
  const limit = Math.min(encoded.byteLength, maxBytes);
  for (let offset = 0; offset < limit; offset += BODY_CHUNK_BYTES) {
    yield encoded.subarray(offset, Math.min(limit, offset + BODY_CHUNK_BYTES));
  }
}

function normalizeFolderKey(value: string): 'INBOX' {
  if (value.trim().toUpperCase() !== 'INBOX') {
    throw new BadRequestException({
      code: 'EMAIL_MICROSOFT_FOLDER_UNSUPPORTED',
      message: 'Only the Microsoft Inbox folder is supported',
    });
  }
  return 'INBOX';
}

function requireLimit(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new BadRequestException({
      code: 'EMAIL_MICROSOFT_PAGE_LIMIT_INVALID',
      message: 'The Microsoft Graph page limit must be between 1 and 100',
    });
  }
  return value;
}

function requireBodyLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 4 * 1024 * 1024) {
    throw new Error('Microsoft Graph body byte limit is invalid');
  }
  return value;
}

function requireAttachmentSize(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error('Microsoft Graph attachment size is malformed');
  }
  return value as number;
}

function requireProviderId(value: unknown): string {
  return requireSafeText(value, 'providerMessageId', MAX_PROVIDER_ID_BYTES);
}

function optionalProviderId(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return requireProviderId(value);
}

function optionalHeaderText(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const normalized = requireSafeText(value, 'messageHeader', 16 * 1024);
  if (hasHeaderControls(normalized)) {
    throw new Error('Microsoft Graph message header is malformed');
  }
  return normalized;
}

function optionalSafeText(value: unknown, maxBytes: number): string | null {
  if (value === null || value === undefined || value === '') return null;
  return requireSafeText(value, 'providerValue', maxBytes);
}

function boundedText(value: unknown, maxBytes: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized &&
    Buffer.byteLength(normalized, 'utf8') <= maxBytes &&
    !hasAsciiControl(normalized)
    ? normalized
    : null;
}

function requireSafeText(
  value: unknown,
  label: string,
  maxBytes: number,
): string {
  const normalized = boundedText(value, maxBytes);
  if (!normalized) throw new Error(`${label} is malformed`);
  return normalized;
}

function hasHeaderControls(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code === 0 || code === 10 || code === 13;
  });
}

function hasAsciiControl(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
