import {
  BadRequestException,
  ConflictException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { EmailConnectorProvider } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { google, type gmail_v1 } from 'googleapis';
import {
  EmailConnectorReauthRequiredError,
  type EmailConnectorProviderAdapter,
  type EmailConnectorSyncItem,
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

const LEGACY_CURSOR_PREFIX = 'gmail.v1';
const CURSOR_PREFIX = 'gmail.v2';
const LEGACY_CURSOR_DOMAIN = 'gmail-connector-cursor\0';
const CURSOR_DOMAIN = 'gmail-connector-cursor-v2\0';
const MAX_CURSOR_BYTES = 8 * 1024;
const MAX_PROVIDER_TOKEN_BYTES = 4096;
const MAX_PROVIDER_ID_BYTES = 4096;
const MAX_CREDENTIAL_BYTES = 16 * 1024;
const BODY_DECODE_CHUNK_CHARS = 16 * 1024;

const MIME_MANIFEST_LEAF_FIELDS =
  'partId,mimeType,filename,headers(name,value),body(size,attachmentId)';

function nestedMimeManifestFields(depth: number): string {
  return depth === 0
    ? `${MIME_MANIFEST_LEAF_FIELDS},parts(partId)`
    : `${MIME_MANIFEST_LEAF_FIELDS},parts(${nestedMimeManifestFields(depth - 1)})`;
}

/** Partial-response mask deliberately excludes every MIME body.data value. */
export const GMAIL_MANIFEST_FIELDS = `id,payload(${nestedMimeManifestFields(8)})`;

/** Gmail's largest accepted message still has to fit the intake safety envelope. */
export const GMAIL_MAX_MESSAGE_SIZE_BYTES = 50 * 1024 * 1024;

type GmailClient = ReturnType<typeof google.gmail>;

interface SnapshotCursor {
  readonly v: 1;
  readonly connectorId: string;
  readonly folderKey: 'INBOX';
  readonly mode: 'snapshot';
  readonly anchorHistoryId: string;
  /** IDs already observed in the mutable list page but not safely checkpointed. */
  readonly pendingMessageIds: readonly string[];
  readonly pageToken: string | null;
}

interface HistoryCursor {
  readonly v: 1;
  readonly connectorId: string;
  readonly folderKey: 'INBOX';
  readonly mode: 'history';
  readonly startHistoryId: string;
  readonly pageToken: string | null;
  readonly recordOffset: number;
  readonly messageOffset: number;
}

type GmailCursor = SnapshotCursor | HistoryCursor;

interface HistoryMessageRef {
  readonly id: string;
  readonly recordOffset: number;
  readonly messageOffset: number;
}

interface PartLocator {
  readonly path: string;
  readonly mimeType: string;
  readonly declaredSize: number;
  readonly attachmentId: string | null;
}

interface MessageManifest {
  readonly body: PartLocator | null;
  readonly attachments: readonly IncomingEmailAttachmentEnvelope[];
}

@Injectable()
export class GmailConnectorAdapter implements EmailConnectorProviderAdapter {
  readonly provider = EmailConnectorProvider.GOOGLE;
  readonly credentialType = 'oauth_token';
  readonly credentialPurpose = 'refresh_token';

  async pullPage(input: {
    connectorId: string;
    folderKey: string;
    mode: 'live' | 'history';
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
    const installation = readInstallationConfig();
    const refreshToken = readRefreshToken(input.credential);
    const oauth = new google.auth.OAuth2(
      installation.clientId,
      installation.clientSecret,
      installation.redirectUri,
    );
    oauth.setCredentials({ refresh_token: refreshToken });
    const gmail = google.gmail({ version: 'v1', auth: oauth });
    const cursor = input.cursor
      ? decodeCursor(
          input.cursor,
          installation.cursorKeyring,
          installation.clientSecret,
          connectorId,
          folderKey,
        )
      : await this.initialCursor(gmail, connectorId, folderKey, input.mode);

    return cursor.mode === 'snapshot'
      ? this.pullSnapshot(gmail, cursor, limit, installation.cursorKeyring)
      : this.pullHistory(gmail, cursor, limit, installation.cursorKeyring);
  }

  private async initialCursor(
    gmail: GmailClient,
    connectorId: string,
    folderKey: 'INBOX',
    mode: 'live' | 'history',
  ): Promise<GmailCursor> {
    return withGmailReadStage('EMAIL_GMAIL_PROFILE_READ_FAILED', async () => {
      const profile = await withGmailReadRetry(() =>
        gmail.users.getProfile({ userId: 'me' }),
      );
      const historyId = requireHistoryId(profile.data.historyId);
      return mode === 'live'
        ? {
            v: 1,
            connectorId,
            folderKey,
            mode: 'history',
            startHistoryId: historyId,
            pageToken: null,
            recordOffset: 0,
            messageOffset: 0,
          }
        : {
            v: 1,
            connectorId,
            folderKey,
            mode: 'snapshot',
            anchorHistoryId: historyId,
            pendingMessageIds: [],
            pageToken: null,
          };
    });
  }

  private async pullSnapshot(
    gmail: GmailClient,
    cursor: SnapshotCursor,
    limit: number,
    cursorKeyring: EmailSyncCursorKeyring,
  ): Promise<EmailConnectorSyncPage> {
    let pendingMessageIds = [...cursor.pendingMessageIds];
    let continuationToken = cursor.pageToken;
    if (pendingMessageIds.length === 0) {
      const snapshotPage = await withGmailReadStage(
        'EMAIL_GMAIL_MESSAGE_LIST_FAILED',
        async () => {
          const page = await withGmailReadRetry(() =>
            gmail.users.messages.list({
              userId: 'me',
              labelIds: ['INBOX'],
              maxResults: limit,
              ...(cursor.pageToken ? { pageToken: cursor.pageToken } : {}),
            }),
          );
          return {
            messageIds: readSnapshotMessageIds(page.data.messages),
            nextPageToken: optionalProviderToken(page.data.nextPageToken),
          };
        },
      );
      pendingMessageIds = snapshotPage.messageIds;
      continuationToken = snapshotPage.nextPageToken;
    }

    const items: EmailConnectorSyncItem[] = [];
    const seen = new Set<string>();
    let consumed = 0;
    while (consumed < pendingMessageIds.length && items.length < limit) {
      const id = pendingMessageIds[consumed]!;
      consumed += 1;
      if (seen.has(id)) continue;
      seen.add(id);
      const remaining = pendingMessageIds.slice(consumed);
      const checkpoint: SnapshotCursor = {
        ...cursor,
        pendingMessageIds: remaining,
        pageToken: continuationToken,
      };
      const message = await this.fetchEnvelope(gmail, id);
      if (message) {
        items.push({
          message,
          checkpointCursor: encodeCursor(checkpoint, cursorKeyring),
        });
      }
    }

    const remaining = pendingMessageIds.slice(consumed);
    let nextState: GmailCursor;
    let hasMore: boolean;
    if (remaining.length > 0) {
      nextState = {
        ...cursor,
        pendingMessageIds: remaining,
        pageToken: continuationToken,
      };
      hasMore = true;
    } else if (continuationToken) {
      nextState = {
        ...cursor,
        pendingMessageIds: [],
        pageToken: continuationToken,
      };
      hasMore = true;
    } else {
      nextState = {
        v: 1,
        connectorId: cursor.connectorId,
        folderKey: cursor.folderKey,
        mode: 'history',
        startHistoryId: cursor.anchorHistoryId,
        pageToken: null,
        recordOffset: 0,
        messageOffset: 0,
      };
      // Run history once after the anchor-backed snapshot, closing the race
      // between getProfile and messages.list. Duplicates are intentionally safe.
      hasMore = true;
    }

    return {
      items,
      nextCursor: encodeCursor(nextState, cursorKeyring),
      hasMore,
    };
  }

  private async pullHistory(
    gmail: GmailClient,
    cursor: HistoryCursor,
    limit: number,
    cursorKeyring: EmailSyncCursorKeyring,
  ): Promise<EmailConnectorSyncPage> {
    let response: gmail_v1.Schema$ListHistoryResponse;
    try {
      const page = await withGmailReadRetry(() =>
        gmail.users.history.list({
          userId: 'me',
          startHistoryId: cursor.startHistoryId,
          historyTypes: ['messageAdded'],
          labelId: 'INBOX',
          maxResults: limit,
          ...(cursor.pageToken ? { pageToken: cursor.pageToken } : {}),
        }),
      );
      response = page.data;
    } catch (error) {
      if (providerStatus(error) === 404) {
        throw new ConflictException({
          code: 'EMAIL_GMAIL_HISTORY_CURSOR_INVALID',
          message: 'The Gmail history cursor is invalid or has expired',
        });
      }
      throw normalizeGmailReadError(error, 'EMAIL_GMAIL_HISTORY_READ_FAILED');
    }

    const refs = await withGmailReadStage(
      'EMAIL_GMAIL_HISTORY_READ_FAILED',
      () => readHistoryMessageRefs(response.history, cursor),
    );
    const items: EmailConnectorSyncItem[] = [];
    const seen = new Set<string>();
    let consumed = 0;
    while (consumed < refs.length && items.length < limit) {
      const ref = refs[consumed]!;
      consumed += 1;
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      const nextPosition = positionAfter(ref, response.history ?? []);
      const checkpoint: HistoryCursor = {
        ...cursor,
        recordOffset: nextPosition.recordOffset,
        messageOffset: nextPosition.messageOffset,
      };
      const message = await this.fetchEnvelope(gmail, ref.id);
      if (message) {
        items.push({
          message,
          checkpointCursor: encodeCursor(checkpoint, cursorKeyring),
        });
      }
    }

    const remaining = refs.slice(consumed);
    let nextState: HistoryCursor;
    let hasMore: boolean;
    if (remaining.length > 0) {
      const position = {
        recordOffset: remaining[0]!.recordOffset,
        messageOffset: remaining[0]!.messageOffset,
      };
      nextState = { ...cursor, ...position };
      hasMore = true;
    } else {
      const nextPageToken = optionalProviderToken(response.nextPageToken);
      if (nextPageToken) {
        nextState = {
          ...cursor,
          pageToken: nextPageToken,
          recordOffset: 0,
          messageOffset: 0,
        };
        hasMore = true;
      } else {
        nextState = {
          ...cursor,
          startHistoryId: requireHistoryId(response.historyId),
          pageToken: null,
          recordOffset: 0,
          messageOffset: 0,
        };
        hasMore = false;
      }
    }

    return {
      items,
      nextCursor: encodeCursor(nextState, cursorKeyring),
      hasMore,
    };
  }

  private async fetchEnvelope(
    gmail: GmailClient,
    messageId: string,
  ): Promise<IncomingEmailEnvelope | null> {
    const metadata = await withGmailReadStage(
      'EMAIL_GMAIL_METADATA_READ_FAILED',
      async () => {
        const metadataResponse = await readGmailMessageOrMissing(() =>
          gmail.users.messages.get({
            userId: 'me',
            id: messageId,
            format: 'metadata',
            metadataHeaders: [
              'From',
              'To',
              'Cc',
              'Subject',
              'Date',
              'Message-ID',
              'Auto-Submitted',
              'Content-Type',
              'In-Reply-To',
              'References',
            ],
          }),
        );
        if (!metadataResponse) return null;
        const value = metadataResponse.data;
        assertRequestedMessage(value.id, messageId);
        const sizeEstimate = requireSizeEstimate(value.sizeEstimate);
        if (sizeEstimate > GMAIL_MAX_MESSAGE_SIZE_BYTES) {
          throw new ConflictException({
            code: 'EMAIL_GMAIL_MESSAGE_SIZE_LIMIT',
            message: 'The Gmail message exceeds the provider intake size limit',
          });
        }
        return value;
      },
    );
    if (!metadata) return null;

    // Gmail history is an event log, not a snapshot. A message can be reported
    // as added to INBOX and then be moved to Trash before this worker reads it.
    // Such a stale event must advance the durable cursor instead of poisoning
    // every later message (the moved message is no longer part of this Inbox).
    if (!(metadata.labelIds ?? []).includes('INBOX')) return null;

    // Gmail has no MIME-structure-only projection. Fetch the bounded `full`
    // representation to seal descriptors, but discard its body data here;
    // body bytes and attachment bytes are fetched again only by their loaders.
    const manifest = await withGmailReadStage(
      'EMAIL_GMAIL_MANIFEST_READ_FAILED',
      async () => {
        const fullResponse = await readGmailMessageOrMissing(() =>
          gmail.users.messages.get({
            userId: 'me',
            id: messageId,
            format: 'full',
            fields: GMAIL_MANIFEST_FIELDS,
          }),
        );
        if (!fullResponse) return null;
        assertRequestedMessage(fullResponse.data.id, messageId);
        return buildMessageManifest(fullResponse.data.payload);
      },
    );
    if (!manifest) return null;
    const headers = metadata.payload?.headers ?? [];
    const from = parseFromHeader(requireHeader(headers, 'From'));

    return {
      providerMessageId: messageId,
      gmailMessageId: messageId,
      providerThreadId: optionalProviderId(metadata.threadId),
      rfcMessageId: optionalHeader(headers, 'Message-ID'),
      fromEmail: from.email,
      fromName: from.name,
      subject: optionalHeader(headers, 'Subject') ?? '',
      receivedAt: readReceivedAt(metadata, headers),
      machineFacts: {
        recipients: {
          to: parseAddressHeader(optionalHeader(headers, 'To')),
          cc: parseAddressHeader(optionalHeader(headers, 'Cc')),
        },
        autoSubmitted: optionalHeader(headers, 'Auto-Submitted'),
        contentType: optionalHeader(headers, 'Content-Type'),
        reportType: reportTypeFromContentType(
          optionalHeader(headers, 'Content-Type'),
        ),
        inReplyTo: optionalHeader(headers, 'In-Reply-To'),
        references: parseMessageReferences(
          optionalHeader(headers, 'References'),
        ),
      },
      attachments: manifest.attachments,
      attachmentLoader: createAttachmentLoader(
        gmail,
        messageId,
        manifest.attachments,
      ),
      body: createBodyReader(gmail, messageId, manifest.body),
    };
  }
}

function readInstallationConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  cursorKeyring: EmailSyncCursorKeyring;
} {
  const clientId = requireInstallationEnv('GOOGLE_CLIENT_ID');
  const clientSecret = requireInstallationEnv('GOOGLE_CLIENT_SECRET');
  const appUrl = requireInstallationEnv('APP_URL');
  try {
    const parsed = new URL(appUrl);
    if (
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname !== '/' ||
      !['http:', 'https:'].includes(parsed.protocol)
    ) {
      throw new Error('invalid');
    }
    return {
      clientId,
      clientSecret,
      redirectUri: `${parsed.origin}/api/email/oauth/callback/google`,
      cursorKeyring: loadEmailSyncCursorKeyring(),
    };
  } catch {
    throw providerConfigurationError();
  }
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
    code: 'EMAIL_GMAIL_PROVIDER_NOT_CONFIGURED',
    message: 'Gmail is not configured for this installation',
  });
}

function readRefreshToken(value: unknown): string {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'token')) {
    throw invalidCredential();
  }
  const token = value.token;
  if (
    typeof token !== 'string' ||
    !token.trim() ||
    Buffer.byteLength(token, 'utf8') > MAX_CREDENTIAL_BYTES ||
    hasAsciiControl(token)
  ) {
    throw invalidCredential();
  }
  return token;
}

function invalidCredential(): BadRequestException {
  return new BadRequestException({
    code: 'EMAIL_GMAIL_CREDENTIAL_INVALID',
    message: 'The Gmail refresh-token credential is invalid',
  });
}

function normalizeFolderKey(value: string): 'INBOX' {
  if (value.trim().toUpperCase() !== 'INBOX') {
    throw new BadRequestException({
      code: 'EMAIL_GMAIL_FOLDER_UNSUPPORTED',
      message: 'Only the Gmail Inbox folder is supported',
    });
  }
  return 'INBOX';
}

function requireLimit(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    throw new BadRequestException({
      code: 'EMAIL_GMAIL_PAGE_LIMIT_INVALID',
      message: 'The Gmail page limit must be between 1 and 100',
    });
  }
  return value;
}

function encodeCursor(
  cursor: GmailCursor,
  keyring: EmailSyncCursorKeyring,
): string {
  const payload = Buffer.from(JSON.stringify(cursor), 'utf8').toString(
    'base64url',
  );
  const signature = signCursor(payload, keyring.currentKey, CURSOR_DOMAIN);
  const encoded = `${CURSOR_PREFIX}.${keyring.currentKeyId}.${payload}.${signature}`;
  if (Buffer.byteLength(encoded, 'utf8') > MAX_CURSOR_BYTES) {
    throw invalidCursor();
  }
  return encoded;
}

function decodeCursor(
  value: string,
  keyring: EmailSyncCursorKeyring,
  legacyProviderSecret: string,
  connectorId: string,
  folderKey: 'INBOX',
): GmailCursor {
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
    if (cursor.connectorId !== connectorId || cursor.folderKey !== folderKey) {
      throw new Error('binding mismatch');
    }
    return cursor;
  } catch {
    throw invalidCursor();
  }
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

function validateCursor(value: unknown): GmailCursor {
  if (
    !isRecord(value) ||
    value.v !== 1 ||
    value.folderKey !== 'INBOX' ||
    typeof value.connectorId !== 'string'
  ) {
    throw new Error('invalid cursor');
  }
  requireSafeText(value.connectorId, 'connectorId', MAX_PROVIDER_ID_BYTES);
  if (value.mode === 'snapshot') {
    if (!Array.isArray(value.pendingMessageIds)) {
      throw new Error('invalid cursor');
    }
    const pendingMessageIds = value.pendingMessageIds.map((id) =>
      requireProviderId(id),
    );
    if (pendingMessageIds.length > 100) throw new Error('invalid cursor');
    return {
      v: 1,
      connectorId: value.connectorId,
      folderKey: 'INBOX',
      mode: 'snapshot',
      anchorHistoryId: requireHistoryId(value.anchorHistoryId),
      pendingMessageIds,
      pageToken: nullableProviderToken(value.pageToken),
    };
  }
  if (value.mode === 'history') {
    return {
      v: 1,
      connectorId: value.connectorId,
      folderKey: 'INBOX',
      mode: 'history',
      startHistoryId: requireHistoryId(value.startHistoryId),
      pageToken: nullableProviderToken(value.pageToken),
      recordOffset: requireOffset(value.recordOffset),
      messageOffset: requireOffset(value.messageOffset),
    };
  }
  throw new Error('invalid cursor');
}

function invalidCursor(): BadRequestException {
  return new BadRequestException({
    code: 'EMAIL_GMAIL_CURSOR_INVALID',
    message: 'The Gmail synchronization cursor is invalid',
  });
}

function readSnapshotMessageIds(
  messages: gmail_v1.Schema$Message[] | null | undefined,
): string[] {
  if (!messages) return [];
  return messages.map((message) => requireProviderId(message.id));
}

function readHistoryMessageRefs(
  history: gmail_v1.Schema$History[] | null | undefined,
  cursor: HistoryCursor,
): HistoryMessageRef[] {
  const records = history ?? [];
  if (cursor.recordOffset > records.length) throw invalidCursor();
  const refs: HistoryMessageRef[] = [];
  for (
    let recordOffset = cursor.recordOffset;
    recordOffset < records.length;
    recordOffset += 1
  ) {
    const record = records[recordOffset]!;
    const messages = record.messagesAdded ?? [];
    const start =
      recordOffset === cursor.recordOffset ? cursor.messageOffset : 0;
    if (start > messages.length) throw invalidCursor();
    for (
      let messageOffset = start;
      messageOffset < messages.length;
      messageOffset += 1
    ) {
      refs.push({
        id: requireProviderId(messages[messageOffset]?.message?.id),
        recordOffset,
        messageOffset,
      });
    }
  }
  return refs;
}

function positionAfter(
  ref: HistoryMessageRef,
  records: gmail_v1.Schema$History[],
): Pick<HistoryCursor, 'recordOffset' | 'messageOffset'> {
  const currentMessages = records[ref.recordOffset]?.messagesAdded ?? [];
  if (ref.messageOffset + 1 < currentMessages.length) {
    return {
      recordOffset: ref.recordOffset,
      messageOffset: ref.messageOffset + 1,
    };
  }
  return { recordOffset: ref.recordOffset + 1, messageOffset: 0 };
}

function buildMessageManifest(
  payload: gmail_v1.Schema$MessagePart | null | undefined,
): MessageManifest {
  if (!payload) return { body: null, attachments: [] };
  const attachments: IncomingEmailAttachmentEnvelope[] = [];
  const partPaths = new Set<string>();
  const bodyCandidates: PartLocator[] = [];

  const visit = (
    part: gmail_v1.Schema$MessagePart,
    fallbackPath: string,
  ): void => {
    const path = requirePartPath(part.partId?.trim() || fallbackPath);
    if (partPaths.has(path)) {
      throw new Error('Gmail message contains duplicate MIME part identities');
    }
    partPaths.add(path);
    const mimeType = requireMimeType(part.mimeType);
    const disposition = normalizeDisposition(
      partHeader(part, 'Content-Disposition'),
    );
    const contentId = optionalHeader(part.headers ?? [], 'Content-ID');
    const fileName = part.filename?.trim() ?? '';
    const declaredSize = requirePartSize(part.body?.size);
    const attachmentId = optionalProviderId(part.body?.attachmentId);
    const hasAttachmentIdentity = Boolean(
      fileName ||
      attachmentId ||
      disposition === 'attachment' ||
      (disposition === 'inline' && contentId),
    );
    if (hasAttachmentIdentity) {
      attachments.push({
        providerAttachmentId: attachmentId,
        providerPartPath: `gmail-part:${path}`,
        ordinal: attachments.length,
        fileName: fileName || `unnamed-part-${path}`,
        mimeType,
        contentId,
        disposition,
        declaredSize,
      });
    } else if (mimeType === 'text/plain' || mimeType === 'text/html') {
      bodyCandidates.push({ path, mimeType, declaredSize, attachmentId });
    }
    for (const [index, child] of (part.parts ?? []).entries()) {
      visit(child, `${path}.${index}`);
    }
  };
  visit(payload, 'root');
  return {
    body:
      bodyCandidates.find((candidate) => candidate.mimeType === 'text/plain') ??
      bodyCandidates.find((candidate) => candidate.mimeType === 'text/html') ??
      null,
    attachments,
  };
}

function createBodyReader(
  gmail: GmailClient,
  messageId: string,
  locator: PartLocator | null,
): IncomingEmailBodyReader {
  const contentType =
    locator?.mimeType === 'text/html' ? 'text/html' : 'text/plain';
  return {
    contentType,
    async *read(input: {
      readonly maxBytes: number;
    }): AsyncIterable<Uint8Array> {
      const maxBytes = requireBodyLimit(input.maxBytes);
      if (!locator || locator.declaredSize === 0) return;
      if (locator.declaredSize >= maxBytes) {
        // The caller asks for one sentinel byte beyond its accepted limit.
        // Yielding exactly its hard ceiling proves oversize without fetching or
        // decoding the provider body.
        yield new Uint8Array(maxBytes);
        return;
      }
      const encoded = await loadPartData(gmail, messageId, locator);
      yield* decodeBase64UrlBounded(encoded, maxBytes);
    },
  };
}

function createAttachmentLoader(
  gmail: GmailClient,
  messageId: string,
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
        'Gmail attachment descriptor is not part of the captured manifest',
      );
    }
    if (captured.providerAttachmentId) {
      return withGmailReadStage(
        'EMAIL_GMAIL_ATTACHMENT_READ_FAILED',
        async () => {
          const response = await withGmailReadRetry(() =>
            gmail.users.messages.attachments.get({
              userId: 'me',
              messageId,
              id: captured.providerAttachmentId!,
            }),
          );
          if (typeof response.data.data !== 'string') {
            throw new Error('Gmail attachment content is malformed');
          }
          return { encoding: 'base64url' as const, data: response.data.data };
        },
      );
    }
    const path = captured.providerPartPath.slice('gmail-part:'.length);
    return withGmailReadStage(
      'EMAIL_GMAIL_ATTACHMENT_READ_FAILED',
      async () => {
        const full = await withGmailReadRetry(() =>
          gmail.users.messages.get({
            userId: 'me',
            id: messageId,
            format: 'full',
          }),
        );
        assertRequestedMessage(full.data.id, messageId);
        const part = findPartByPath(full.data.payload, path);
        if (!part || typeof part.body?.data !== 'string') {
          throw new Error('Gmail inline attachment content is malformed');
        }
        return { encoding: 'base64url' as const, data: part.body.data };
      },
    );
  };
}

async function loadPartData(
  gmail: GmailClient,
  messageId: string,
  locator: PartLocator,
): Promise<string> {
  return withGmailReadStage('EMAIL_GMAIL_BODY_READ_FAILED', async () => {
    if (locator.attachmentId) {
      const response = await withGmailReadRetry(() =>
        gmail.users.messages.attachments.get({
          userId: 'me',
          messageId,
          id: locator.attachmentId!,
        }),
      );
      if (typeof response.data.data !== 'string') {
        throw new Error('Gmail body content is malformed');
      }
      return response.data.data;
    }
    const full = await withGmailReadRetry(() =>
      gmail.users.messages.get({
        userId: 'me',
        id: messageId,
        format: 'full',
      }),
    );
    assertRequestedMessage(full.data.id, messageId);
    const part = findPartByPath(full.data.payload, locator.path);
    if (!part || typeof part.body?.data !== 'string') {
      throw new Error('Gmail body content is malformed');
    }
    return part.body.data;
  });
}

function* decodeBase64UrlBounded(
  encoded: string,
  maxBytes: number,
): Iterable<Uint8Array> {
  let emitted = 0;
  for (let offset = 0; offset < encoded.length && emitted < maxBytes; ) {
    let end = Math.min(encoded.length, offset + BODY_DECODE_CHUNK_CHARS);
    if (end < encoded.length) end -= (end - offset) % 4;
    if (end <= offset) end = encoded.length;
    const decoded = Buffer.from(encoded.slice(offset, end), 'base64url');
    const remaining = maxBytes - emitted;
    const chunk =
      decoded.byteLength > remaining ? decoded.subarray(0, remaining) : decoded;
    if (chunk.byteLength > 0) {
      emitted += chunk.byteLength;
      yield chunk;
    }
    offset = end;
  }
}

function findPartByPath(
  payload: gmail_v1.Schema$MessagePart | null | undefined,
  wantedPath: string,
): gmail_v1.Schema$MessagePart | null {
  if (!payload) return null;
  let found: gmail_v1.Schema$MessagePart | null = null;
  const visit = (
    part: gmail_v1.Schema$MessagePart,
    fallbackPath: string,
  ): void => {
    if (found) return;
    const path = part.partId?.trim() || fallbackPath;
    if (path === wantedPath) {
      found = part;
      return;
    }
    for (const [index, child] of (part.parts ?? []).entries()) {
      visit(child, `${path}.${index}`);
    }
  };
  visit(payload, 'root');
  return found;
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

function readReceivedAt(
  message: gmail_v1.Schema$Message,
  headers: gmail_v1.Schema$MessagePartHeader[],
): string {
  if (
    typeof message.internalDate === 'string' &&
    /^\d{1,17}$/.test(message.internalDate)
  ) {
    const milliseconds = Number(message.internalDate);
    const date = new Date(milliseconds);
    if (Number.isSafeInteger(milliseconds) && !Number.isNaN(date.getTime())) {
      return date.toISOString();
    }
  }
  const dateHeader = requireHeader(headers, 'Date');
  const date = new Date(dateHeader);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Gmail message date is malformed');
  }
  return date.toISOString();
}

function parseFromHeader(value: string): {
  email: string;
  name: string | null;
} {
  const normalized = value.trim();
  const angle = /^(.*)<([^<>]+)>$/.exec(normalized);
  const email = (angle?.[2] ?? normalized).trim();
  const name = angle?.[1]?.trim().replace(/^"|"$/g, '') || null;
  if (
    !email ||
    hasAsciiControl(email) ||
    (name !== null && hasAsciiControl(name))
  ) {
    throw new Error('Gmail From header is malformed');
  }
  return { email, name };
}

function parseAddressHeader(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(',')
    .map((entry) => parseFromHeader(entry).email.trim().toLowerCase())
    .filter(Boolean);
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

function requireHeader(
  headers: gmail_v1.Schema$MessagePartHeader[],
  name: string,
): string {
  const value = optionalHeader(headers, name);
  if (value === null) throw new Error(`Gmail ${name} header is missing`);
  return value;
}

function optionalHeader(
  headers: gmail_v1.Schema$MessagePartHeader[],
  name: string,
): string | null {
  const value = headers.find(
    (header) => header.name?.toLowerCase() === name.toLowerCase(),
  )?.value;
  if (value === null || value === undefined) return null;
  const normalized = value.trim();
  if (
    Buffer.byteLength(normalized, 'utf8') > 16 * 1024 ||
    hasHeaderControls(normalized)
  ) {
    throw new Error(`Gmail ${name} header is malformed`);
  }
  return normalized || null;
}

function partHeader(
  part: gmail_v1.Schema$MessagePart,
  name: string,
): string | null {
  return optionalHeader(part.headers ?? [], name);
}

function normalizeDisposition(value: string | null): string | null {
  const disposition = value?.split(';', 1)[0]?.trim().toLowerCase();
  return disposition || null;
}

function requireHistoryId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,64}$/.test(value)) {
    throw new Error('Gmail history identity is malformed');
  }
  return value;
}

function requireProviderId(value: unknown): string {
  return requireSafeText(value, 'providerMessageId', MAX_PROVIDER_ID_BYTES);
}

function optionalProviderId(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return requireProviderId(value);
}

function optionalProviderToken(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return requireSafeText(value, 'providerPageToken', MAX_PROVIDER_TOKEN_BYTES);
}

function nullableProviderToken(value: unknown): string | null {
  if (value === null) return null;
  return optionalProviderToken(value);
}

function requireSafeText(
  value: unknown,
  label: string,
  maxBytes: number,
): string {
  if (typeof value !== 'string') throw new Error(`${label} is malformed`);
  const normalized = value.trim();
  if (
    !normalized ||
    Buffer.byteLength(normalized, 'utf8') > maxBytes ||
    hasAsciiControl(normalized)
  ) {
    throw new Error(`${label} is malformed`);
  }
  return normalized;
}

function requireOffset(value: unknown): number {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) > 1_000_000
  ) {
    throw new Error('Gmail cursor offset is malformed');
  }
  return value as number;
}

function requireSizeEstimate(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error('Gmail message size estimate is malformed');
  }
  return value as number;
}

function requirePartSize(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error('Gmail MIME part size is malformed');
  }
  return value as number;
}

function requirePartPath(value: string): string {
  return requireSafeText(value, 'providerPartPath', MAX_PROVIDER_ID_BYTES);
}

function requireMimeType(value: unknown): string {
  return requireSafeText(value, 'mimeType', 255).toLowerCase();
}

function requireBodyLimit(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > GMAIL_MAX_MESSAGE_SIZE_BYTES + 1
  ) {
    throw new Error('Gmail body byte limit is invalid');
  }
  return value;
}

function assertRequestedMessage(actual: unknown, expected: string): void {
  if (actual !== null && actual !== undefined && actual !== expected) {
    throw new Error('Gmail returned an unexpected message identity');
  }
}

function providerStatus(error: unknown): number | null {
  if (!isRecord(error)) return null;
  if (typeof error.code === 'number') return error.code;
  const response = error.response;
  return isRecord(response) && typeof response.status === 'number'
    ? response.status
    : null;
}

function normalizeGmailReadError(error: unknown, code: string): Error {
  if (
    error instanceof ConflictException ||
    error instanceof EmailConnectorReauthRequiredError
  ) {
    return error;
  }
  const status = providerStatus(error);
  if (status === 401 || isInvalidGrant(error)) {
    return new EmailConnectorReauthRequiredError();
  }
  if (status !== null && [408, 425, 429, 500, 502, 503, 504].includes(status)) {
    return error instanceof Error ? error : new Error('Gmail read failed');
  }
  return new ConflictException({
    code,
    message: 'Gmail mailbox data could not be read',
  });
}

function isInvalidGrant(error: unknown): boolean {
  if (!isRecord(error)) return false;
  if (error.code === 'invalid_grant') return true;
  const response = error.response;
  if (!isRecord(response) || !isRecord(response.data)) return false;
  const providerError = response.data.error;
  return (
    providerError === 'invalid_grant' ||
    (isRecord(providerError) && providerError.status === 'UNAUTHENTICATED')
  );
}

async function withGmailReadStage<T>(
  code: string,
  operation: () => T | Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw normalizeGmailReadError(error, code);
  }
}

async function readGmailMessageOrMissing<T>(
  operation: () => Promise<T>,
): Promise<T | null> {
  try {
    return await withGmailReadRetry(operation);
  } catch (error) {
    if (providerStatus(error) === 404) return null;
    throw error;
  }
}

async function withGmailReadRetry<T>(operation: () => Promise<T>): Promise<T> {
  const backoffMs = [100, 400] as const;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const status = providerStatus(error);
      const transient =
        status !== null && [408, 425, 429, 500, 502, 503, 504].includes(status);
      if (!transient || attempt >= backoffMs.length) throw error;
      await waitForRetry(backoffMs[attempt]!);
    }
  }
}

async function waitForRetry(milliseconds: number): Promise<void> {
  if (process.env.NODE_ENV === 'test') return;
  await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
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
