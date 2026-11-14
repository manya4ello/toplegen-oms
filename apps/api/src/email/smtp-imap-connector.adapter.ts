import { Inject, Injectable } from '@nestjs/common';
import {
  EmailConnectorProvider,
  type EmailConnectorOwnership,
  type EmailSmtpImapProfile,
} from '@prisma/client';
import Imap from 'node-imap';
import {
  MailParser,
  type AddressObject,
  type AttachmentStream,
  type Headers,
  type MessageText,
} from 'mailparser';
import { randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Duplex, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { TextDecoder } from 'node:util';
import { PrismaService } from '../database/prisma.service';
import { INBOUND_EMAIL_MAX_BODY_BYTES } from '../inbox/inbound-email-content-safety.service';
import {
  SUPPLIER_EVIDENCE_MAX_ARTIFACTS,
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
} from '../procurement/supplier-response-evidence.types';
import type {
  EmailConnectorProviderAdapter,
  EmailConnectorSyncPage,
} from './email-connector-provider.interface';
import type {
  IncomingEmailAttachmentEnvelope,
  IncomingEmailEnvelope,
} from './email.types';
import {
  MailServerNetworkPolicyService,
  type ApprovedMailServerEndpoint,
} from './mail-server-network-policy.service';

export const SMTP_IMAP_CREDENTIAL_TYPE = 'SMTP_IMAP_PASSWORDS';
export const SMTP_IMAP_CREDENTIAL_PURPOSE = 'mail-access';
export const SMTP_IMAP_MAILBOX_PULLER = Symbol('SMTP_IMAP_MAILBOX_PULLER');

const IMAP_FOLDER = 'INBOX';
const MAX_RAW_MESSAGE_BYTES = 55 * 1024 * 1024;
const IMAP_TIMEOUT_MS = 15_000;

export interface SmtpImapCredentialBundle {
  version: 1;
  smtpPassword: string;
  imapPassword: string;
}

interface PullCursor {
  version: 1;
  uidValidity: string;
  lastUid: number;
}

interface PreparedIncomingMessage {
  message: IncomingEmailEnvelope;
  dispose: () => Promise<void>;
}

export interface SmtpImapMailboxPullerInput {
  connectorId: string;
  profile: EmailSmtpImapProfile;
  endpoint: ApprovedMailServerEndpoint;
  credential: SmtpImapCredentialBundle;
  cursor: string | null;
  limit: number;
}

export interface SmtpImapMailboxPuller {
  pull(input: SmtpImapMailboxPullerInput): Promise<EmailConnectorSyncPage>;
}

@Injectable()
export class SmtpImapConnectorAdapter implements EmailConnectorProviderAdapter {
  readonly provider = EmailConnectorProvider.SMTP_IMAP;
  readonly credentialType = SMTP_IMAP_CREDENTIAL_TYPE;
  readonly credentialPurpose = SMTP_IMAP_CREDENTIAL_PURPOSE;

  constructor(
    private readonly prisma: PrismaService,
    private readonly networkPolicy: MailServerNetworkPolicyService,
    @Inject(SMTP_IMAP_MAILBOX_PULLER)
    private readonly mailboxPuller: SmtpImapMailboxPuller,
  ) {}

  async pullPage(input: {
    tenantId: string;
    connectorId: string;
    providerTenantId: string;
    providerMailboxId: string;
    ownership: EmailConnectorOwnership;
    folderKey: string;
    cursor: string | null;
    credential: unknown;
    credentialGeneration: number;
    lifecycleGeneration: number;
    restoreGeneration: bigint;
    assertCurrent: () => Promise<void>;
    limit: number;
  }): Promise<EmailConnectorSyncPage> {
    if (input.folderKey !== IMAP_FOLDER) {
      throw new Error('SMTP_IMAP_FOLDER_UNSUPPORTED');
    }
    const profile = await this.prisma.emailSmtpImapProfile.findFirst({
      where: {
        tenantId: input.tenantId,
        connectorId: input.connectorId,
        provider: EmailConnectorProvider.SMTP_IMAP,
        connector: {
          is: {
            tenantId: input.tenantId,
            providerTenantId: input.providerTenantId,
            providerMailboxId: input.providerMailboxId,
            ownership: input.ownership,
            credentialGeneration: input.credentialGeneration,
            lifecycleGeneration: input.lifecycleGeneration,
            restoreGeneration: input.restoreGeneration,
            lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
          },
        },
      },
    });
    if (!profile) throw new Error('SMTP_IMAP_PROFILE_NOT_FOUND');
    if (profile.readPollPaused) throw new Error('SMTP_IMAP_READ_PAUSED');
    const credential = requireCredentialBundle(input.credential);
    const endpoint = await this.networkPolicy.resolveForConnection({
      hostname: profile.imapHost,
      port: profile.imapPort,
      purpose: 'imap_implicit_tls',
    });
    // DNS work can take time; fence once more immediately before opening IMAP.
    await input.assertCurrent();
    return this.mailboxPuller.pull({
      ...input,
      profile,
      endpoint,
      credential,
    });
  }
}

/** A fresh, pinned, certificate-verified IMAP session is opened per pull. */
@Injectable()
export class NodeImapMailboxPuller implements SmtpImapMailboxPuller {
  pull(input: SmtpImapMailboxPullerInput): Promise<EmailConnectorSyncPage> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let ready = false;
      const imap = new Imap({
        user: input.profile.imapUser,
        password: input.credential.imapPassword,
        host: input.endpoint.pinnedAddress,
        port: input.endpoint.port,
        tls: true,
        autotls: 'never',
        tlsOptions: {
          servername: input.endpoint.tlsServername,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        },
        connTimeout: IMAP_TIMEOUT_MS,
        authTimeout: IMAP_TIMEOUT_MS,
        socketTimeout: IMAP_TIMEOUT_MS,
      } as unknown as Imap.Config);
      const watchdog = setTimeout(() => {
        finish(new Error('SMTP_IMAP_CONNECTION_TIMEOUT'));
      }, IMAP_TIMEOUT_MS + 1_000);

      const finish = (
        error: Error | null,
        page?: EmailConnectorSyncPage,
      ): void => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        try {
          imap.end();
        } catch {
          // The socket may already be closed.
        }
        if (error) reject(safeImapError(error));
        else if (page) resolve(page);
        else reject(new Error('SMTP_IMAP_PULL_FAILED'));
      };

      imap.once('error', () => finish(new Error('SMTP_IMAP_PULL_FAILED')));
      imap.once('end', () => {
        if (!ready) finish(new Error('SMTP_IMAP_PULL_FAILED'));
      });
      imap.once('ready', () => {
        ready = true;
        imap.openBox(IMAP_FOLDER, true, (openError, box) => {
          if (openError) {
            finish(new Error('SMTP_IMAP_OPEN_FAILED'));
            return;
          }
          const uidValidity = String(box.uidvalidity);
          let parsedCursor: PullCursor | null;
          try {
            parsedCursor = parseCursor(input.cursor);
          } catch {
            finish(new Error('SMTP_IMAP_CURSOR_INVALID'));
            return;
          }
          const lastUid =
            parsedCursor?.uidValidity === uidValidity
              ? parsedCursor.lastUid
              : 0;
          imap.search(
            [['UID', `${lastUid + 1}:*`]],
            (searchError, foundUids) => {
              if (searchError) {
                finish(new Error('SMTP_IMAP_SEARCH_FAILED'));
                return;
              }
              const ordered = [...(foundUids ?? [])]
                .filter((uid) => Number.isSafeInteger(uid) && uid > lastUid)
                .sort((left, right) => left - right);
              const selected = ordered.slice(0, input.limit);
              void fetchMessagesSequentially(imap, {
                connectorId: input.connectorId,
                uidValidity,
                uids: selected,
              })
                .then((items) => {
                  const nextCursor = encodeCursor({
                    version: 1,
                    uidValidity,
                    lastUid: selected.at(-1) ?? lastUid,
                  });
                  finish(null, {
                    items,
                    nextCursor,
                    hasMore: ordered.length > selected.length,
                  });
                })
                .catch(() => finish(new Error('SMTP_IMAP_FETCH_FAILED')));
            },
          );
        });
      });

      try {
        imap.connect();
      } catch {
        finish(new Error('SMTP_IMAP_PULL_FAILED'));
      }
    });
  }
}

async function fetchMessagesSequentially(
  imap: Imap,
  input: { connectorId: string; uidValidity: string; uids: readonly number[] },
) {
  return prepareMessagePageSequentially(input, (uid) =>
    fetchOneMessage(imap, {
      connectorId: input.connectorId,
      uidValidity: input.uidValidity,
      uid,
    }),
  );
}

export async function prepareMessagePageSequentially(
  input: { connectorId: string; uidValidity: string; uids: readonly number[] },
  prepare: (uid: number) => Promise<PreparedIncomingMessage>,
) {
  const items: Array<EmailConnectorSyncPage['items'][number]> = [];
  try {
    for (const uid of input.uids) {
      const prepared = await prepare(uid);
      items.push({
        message: prepared.message,
        dispose: prepared.dispose,
        checkpointCursor: encodeCursor({
          version: 1,
          uidValidity: input.uidValidity,
          lastUid: uid,
        }),
      });
    }
    return items;
  } catch (error) {
    await Promise.allSettled(
      items.map((item) => item.dispose?.() ?? Promise.resolve()),
    );
    throw error;
  }
}

function fetchOneMessage(
  imap: Imap,
  input: { connectorId: string; uidValidity: string; uid: number },
): Promise<PreparedIncomingMessage> {
  return new Promise((resolve, reject) => {
    const fetch = imap.fetch([input.uid], { bodies: '', struct: true });
    let resolvedMessage: Promise<PreparedIncomingMessage> | null = null;
    let observedMessages = 0;
    fetch.on('message', (message) => {
      observedMessages += 1;
      let observedUid: number | null = null;
      let parsedBody: Promise<PreparedIncomingMessage> | null = null;
      message.once('attributes', (attributes: { uid?: number }) => {
        observedUid = attributes.uid ?? null;
      });
      message.on('body', (stream) => {
        parsedBody = parseMimeStreamBounded(stream, input);
      });
      resolvedMessage = new Promise((resolveMessage, rejectMessage) => {
        message.once('end', () => {
          if (observedUid !== input.uid || !parsedBody) {
            rejectMessage(new Error('SMTP_IMAP_MESSAGE_ID_INVALID'));
            return;
          }
          void parsedBody.then(resolveMessage, rejectMessage);
        });
      });
    });
    fetch.once('error', () => reject(new Error('SMTP_IMAP_FETCH_FAILED')));
    fetch.once('end', () => {
      if (observedMessages !== 1 || !resolvedMessage) {
        reject(new Error('SMTP_IMAP_FETCH_FAILED'));
        return;
      }
      void resolvedMessage.then(resolve, reject);
    });
  });
}

export async function parseMimeStreamBounded(
  source: NodeJS.ReadableStream,
  identity: { connectorId: string; uidValidity: string; uid: number },
): Promise<PreparedIncomingMessage> {
  const custodyDir = await mkdtemp(join(tmpdir(), 'toplegen-imap-'));
  let disposed = false;
  const dispose = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    await rm(custodyDir, { recursive: true, force: true });
  };
  const parser = createBoundedMailParser();
  let rawBytes = 0;
  const rawLimiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      rawBytes += chunk.length;
      callback(
        rawBytes > MAX_RAW_MESSAGE_BYTES
          ? new Error('SMTP_IMAP_MESSAGE_TOO_LARGE')
          : null,
        rawBytes > MAX_RAW_MESSAGE_BYTES ? undefined : chunk,
      );
    },
  });
  let headers: Headers | null = null;
  let bodyText = '';
  let hasHtml = false;
  let decodedAttachmentBytes = 0;
  let parseFailure: Error | null = null;
  const attachments: IncomingEmailAttachmentEnvelope[] = [];
  const attachmentPathByPart = new Map<string, string>();
  const attachmentTasks: Promise<void>[] = [];

  parser.once('headers', (value: Headers) => {
    headers = value;
  });
  parser.on('data', (value: AttachmentStream | MessageText) => {
    if (value.type === 'text') {
      const html = typeof value.html === 'string' ? value.html : '';
      hasHtml = html.trim().length > 0;
      const selectedBody = hasHtml ? html : (value.text ?? '');
      if (
        Buffer.byteLength(selectedBody, 'utf8') > INBOUND_EMAIL_MAX_BODY_BYTES
      ) {
        parseFailure ??= new Error('SMTP_IMAP_BODY_TOO_LARGE');
        bodyText = '';
      } else {
        bodyText = selectedBody;
      }
      return;
    }
    const ordinal = attachments.length;
    const providerPartPath = `imap-attachment:${ordinal}`;
    const filePath = join(custodyDir, `${ordinal}-${randomUUID()}.payload`);
    const descriptor = {
      providerAttachmentId: null,
      providerPartPath,
      ordinal,
      fileName: value.filename?.trim() || `unnamed-attachment-${ordinal}`,
      mimeType:
        value.contentType?.trim().toLowerCase() || 'application/octet-stream',
      contentId: value.contentId?.trim() || null,
      disposition: value.contentDisposition?.trim().toLowerCase() || null,
      declaredSize: 0,
    };
    attachments.push(descriptor);
    attachmentPathByPart.set(providerPartPath, filePath);
    const task = spoolAttachment(value, filePath, {
      count: attachments.length,
      aggregateBefore: decodedAttachmentBytes,
    })
      .then((size) => {
        decodedAttachmentBytes += size;
        descriptor.declaredSize = size;
      })
      .catch((error: unknown) => {
        parseFailure ??=
          error instanceof Error
            ? error
            : new Error('SMTP_IMAP_ATTACHMENT_INVALID');
      });
    attachmentTasks.push(task);
  });

  try {
    await pipeline(source as Readable, rawLimiter, parser);
    await Promise.all(attachmentTasks);
    if (parseFailure) throw safeImapError(parseFailure as Error);
    if (!headers) throw new Error('SMTP_IMAP_HEADERS_INVALID');
  } catch (error) {
    await dispose();
    throw safeImapError(
      error instanceof Error ? error : new Error('SMTP_IMAP_PARSE_FAILED'),
    );
  }

  const providerMessageId = buildProviderMessageId(identity);
  const from = headerAddress(headers, 'from');
  const subject = headerText(headers, 'subject') ?? '(no subject)';
  const receivedAt = headerDate(headers, 'date') ?? new Date(0);
  const rfcMessageId = headerText(headers, 'message-id');
  const contentType = headerText(headers, 'content-type');
  const message: IncomingEmailEnvelope = {
    providerMessageId,
    providerThreadId: null,
    rfcMessageId: rfcMessageId?.trim() || null,
    fromEmail: from?.address?.trim().toLowerCase() || '',
    fromName: from?.name?.trim() || null,
    subject: subject.trim() || '(no subject)',
    receivedAt: receivedAt.toISOString(),
    machineFacts: {
      recipients: {
        to: headerAddresses(headers, 'to'),
        cc: headerAddresses(headers, 'cc'),
      },
      autoSubmitted: headerText(headers, 'auto-submitted'),
      contentType,
      reportType: reportTypeFromContentType(contentType),
      inReplyTo: headerText(headers, 'in-reply-to'),
      references: parseMessageReferences(headerText(headers, 'references')),
    },
    attachments,
    attachmentLoader: async (descriptor) => {
      const filePath = attachmentPathByPart.get(descriptor.providerPartPath);
      if (!filePath || disposed) {
        return Promise.reject(new Error('SMTP_IMAP_ATTACHMENT_UNAVAILABLE'));
      }
      return {
        encoding: 'buffer' as const,
        data: await readFile(filePath),
      };
    },
    body: {
      contentType: hasHtml ? 'text/html' : 'text/plain',
      async *read({ maxBytes }: { readonly maxBytes: number }) {
        await Promise.resolve();
        const bodyBytes = Buffer.from(bodyText, 'utf8');
        if (bodyBytes.length > maxBytes) {
          yield bodyBytes.subarray(0, maxBytes + 1);
          return;
        }
        yield bodyBytes;
      },
    },
  };
  return { message, dispose };
}

type MailParserNode = {
  contentType?: string;
  disposition?: string;
  charset?: string;
  decoder?: Duplex;
};

/**
 * MailParser streams attachments but normally buffers every decoded inline
 * text part before emitting MessageText. Wrap each inline decoder so the
 * aggregate decoded body budget is enforced before MailParser can accumulate
 * those chunks in memory.
 */
function createBoundedMailParser(): MailParser {
  const parser = new MailParser({
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
    maxHtmlLengthToParse: 0,
  });
  const mutableParser = parser as MailParser & {
    createNode: (value: unknown) => MailParserNode;
    decoder: {
      decodeStream: (charset: string) => Duplex;
    };
  };
  const createNode = mutableParser.createNode.bind(parser);
  const decodeStream = mutableParser.decoder.decodeStream.bind(
    mutableParser.decoder,
  );
  let decodedBodyBytes = 0;
  const accountDecodedBodyBytes = (
    chunk: Buffer,
    callback: (error?: Error | null, data?: Buffer) => void,
  ): void => {
    decodedBodyBytes += chunk.length;
    callback(
      decodedBodyBytes > INBOUND_EMAIL_MAX_BODY_BYTES
        ? new Error('SMTP_IMAP_BODY_TOO_LARGE')
        : null,
      decodedBodyBytes > INBOUND_EMAIL_MAX_BODY_BYTES ? undefined : chunk,
    );
  };
  const decodedBodyLimiter = (): Transform =>
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        accountDecodedBodyBytes(
          Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
          callback,
        );
      },
    });
  const boundedUtf8Decoder = (): Transform => {
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    return new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        try {
          const decoded = utf8.decode(
            Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
            { stream: true },
          );
          accountDecodedBodyBytes(Buffer.from(decoded, 'utf8'), callback);
        } catch {
          callback(new Error('SMTP_IMAP_CHARSET_INVALID'));
        }
      },
      flush(callback) {
        try {
          accountDecodedBodyBytes(Buffer.from(utf8.decode(), 'utf8'), callback);
        } catch {
          callback(new Error('SMTP_IMAP_CHARSET_INVALID'));
        }
      },
    });
  };
  const rejectedCharsetDecoder = (): Duplex =>
    new Transform({
      transform(_chunk, _encoding, callback) {
        callback(new Error('SMTP_IMAP_CHARSET_UNSUPPORTED'));
      },
      flush(callback) {
        callback(new Error('SMTP_IMAP_CHARSET_UNSUPPORTED'));
      },
    });
  // MailParser inserts this charset conversion after createNode(). Bound its
  // UTF-8 output, not merely the smaller source encoding, before accumulation.
  mutableParser.decoder.decodeStream = (charset: string): Duplex => {
    const normalized = charset.toLowerCase().replace(/[^a-z0-9]+/g, '');
    // MailParser's Japanese compatibility decoder buffers the whole part.
    // Unsupported or non-streaming charsets fail closed instead.
    if (/^jis|^iso2022jp|^eucjp/.test(normalized)) {
      return rejectedCharsetDecoder();
    }
    let charsetDecoder: Duplex;
    try {
      charsetDecoder = decodeStream(charset);
    } catch {
      return rejectedCharsetDecoder();
    }
    const limiter = decodedBodyLimiter();
    charsetDecoder.pipe(limiter);
    return Duplex.from({ writable: charsetDecoder, readable: limiter });
  };
  mutableParser.createNode = (value: unknown): MailParserNode => {
    const node = createNode(value);
    const charset = (node.charset ?? 'utf-8')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
    const mailParserWillDecodeCharset = !['ascii', 'usascii', 'utf8'].includes(
      charset,
    );
    if (
      node.decoder &&
      node.disposition === 'inline' &&
      !mailParserWillDecodeCharset &&
      (node.contentType === 'text/plain' ||
        node.contentType === 'text/html' ||
        node.contentType === 'message/delivery-status')
    ) {
      const decoder = node.decoder;
      const limiter = boundedUtf8Decoder();
      decoder.pipe(limiter);
      node.decoder = Duplex.from({ writable: decoder, readable: limiter });
    }
    return node;
  };
  return parser;
}

async function spoolAttachment(
  attachment: AttachmentStream,
  filePath: string,
  budget: { count: number; aggregateBefore: number },
): Promise<number> {
  try {
    if (budget.count > SUPPLIER_EVIDENCE_MAX_ARTIFACTS) {
      throw new Error('SMTP_IMAP_ATTACHMENT_COUNT_LIMIT');
    }
    const handle = await open(filePath, 'wx', 0o600);
    let size = 0;
    try {
      for await (const value of attachment.content as Readable) {
        const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
        size += chunk.length;
        if (size > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
          throw new Error('SMTP_IMAP_ATTACHMENT_FILE_LIMIT');
        }
        if (
          budget.aggregateBefore + size >
          SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES
        ) {
          throw new Error('SMTP_IMAP_ATTACHMENT_TOTAL_LIMIT');
        }
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    return size;
  } finally {
    attachment.release();
  }
}

function headerText(headers: Headers, key: string): string | null {
  const value = headers.get(key);
  return typeof value === 'string' ? value : null;
}

function headerDate(headers: Headers, key: string): Date | null {
  const value = headers.get(key);
  return value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
}

function headerAddress(
  headers: Headers,
  key: string,
): AddressObject['value'][number] | null {
  const value = headers.get(key);
  if (!value || typeof value !== 'object' || !('value' in value)) return null;
  const address = (value as AddressObject).value[0];
  return address ?? null;
}

function headerAddresses(headers: Headers, key: string): string[] {
  const value = headers.get(key);
  if (!value || typeof value !== 'object' || !('value' in value)) return [];
  return (value as AddressObject).value
    .map((entry) => entry.address?.trim().toLowerCase() ?? '')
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

export function collectBounded(
  stream: NodeJS.ReadableStream,
  maxBytes: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failure: Error | null = null;
    stream.on('data', (value: Buffer | string) => {
      if (failure) return;
      const chunkBytes = Buffer.isBuffer(value)
        ? value.length
        : Buffer.byteLength(value);
      if (size + chunkBytes > maxBytes) {
        chunks.length = 0;
        failure = new Error('SMTP_IMAP_MESSAGE_TOO_LARGE');
        return;
      }
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += chunk.length;
      chunks.push(chunk);
    });
    stream.once('error', () => reject(new Error('SMTP_IMAP_FETCH_FAILED')));
    stream.once('end', () => {
      if (failure) reject(failure);
      else resolve(Buffer.concat(chunks, size));
    });
  });
}

export function buildProviderMessageId(input: {
  connectorId: string;
  uidValidity: string;
  uid: number;
}): string {
  return `imap:${input.connectorId}:${IMAP_FOLDER}:${input.uidValidity}:${input.uid}`;
}

export function encodeCursor(cursor: PullCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function parseCursor(value: string | null): PullCursor | null {
  if (value === null) return null;
  if (!value || value.length > 1024 || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error('SMTP_IMAP_CURSOR_INVALID');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
  } catch {
    throw new Error('SMTP_IMAP_CURSOR_INVALID');
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    (parsed as { version?: unknown }).version !== 1 ||
    typeof (parsed as { uidValidity?: unknown }).uidValidity !== 'string' ||
    !(parsed as { uidValidity: string }).uidValidity.trim() ||
    (parsed as { uidValidity: string }).uidValidity.length > 128 ||
    !Number.isSafeInteger((parsed as { lastUid?: unknown }).lastUid) ||
    Number((parsed as { lastUid: number }).lastUid) < 0
  ) {
    throw new Error('SMTP_IMAP_CURSOR_INVALID');
  }
  return parsed as PullCursor;
}

function requireCredentialBundle(value: unknown): SmtpImapCredentialBundle {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    (value as { version?: unknown }).version !== 1 ||
    !validPassword((value as { smtpPassword?: unknown }).smtpPassword) ||
    !validPassword((value as { imapPassword?: unknown }).imapPassword)
  ) {
    throw new Error('SMTP_IMAP_CREDENTIAL_INVALID');
  }
  return value as SmtpImapCredentialBundle;
}

function validPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096;
}

function safeImapError(error: Error): Error {
  return error.message.startsWith('SMTP_IMAP_')
    ? error
    : new Error('SMTP_IMAP_PULL_FAILED');
}
