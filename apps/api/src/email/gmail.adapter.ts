import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { google, type Auth, type gmail_v1 } from 'googleapis';
type OAuth2Client = Auth.OAuth2Client;
import type { IEmailProvider } from './email-provider.interface';
import type {
  IncomingEmailAttachmentContent,
  IncomingEmailAttachmentEnvelope,
  IncomingEmailData,
} from './email.types';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function getKey(secret: string): Buffer {
  // Accept either 64-char hex (32 bytes) or arbitrary UTF-8; pad/slice to 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(secret)) {
    return Buffer.from(secret, 'hex');
  }
  const buf = Buffer.alloc(32, 0);
  Buffer.from(secret, 'utf8').copy(buf);
  return buf;
}

export function encryptToken(plaintext: string, secret: string): string {
  const key = getKey(secret);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptToken(ciphertext: string, secret: string): string {
  const key = getKey(secret);
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return '';
  const ivHex = parts[0]!;
  const authTagHex = parts[1]!;
  const encryptedHex = parts[2]!;
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted).toString('utf8') + decipher.final('utf8');
}

export interface GmailAdapterConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  accessToken?: string;
  refreshToken?: string;
}

type GmailClient = ReturnType<typeof google.gmail>;

function gmailPartHeader(
  part: gmail_v1.Schema$MessagePart,
  name: string,
): string | null {
  const value = part.headers?.find(
    (header) => header.name?.toLowerCase() === name.toLowerCase(),
  )?.value;
  return value?.trim() || null;
}

function normalizeDisposition(value: string | null): string | null {
  const disposition = value?.split(';', 1)[0]?.trim().toLowerCase();
  return disposition || null;
}

interface GmailAttachmentCollection {
  attachments: readonly IncomingEmailAttachmentEnvelope[];
  inlineDataByPartPath: ReadonlyMap<string, string>;
}

function collectGmailAttachmentParts(
  payload: gmail_v1.Schema$MessagePart | undefined,
): GmailAttachmentCollection {
  if (!payload) {
    return { attachments: [], inlineDataByPartPath: new Map() };
  }
  const collected: IncomingEmailAttachmentEnvelope[] = [];
  const inlineDataByPartPath = new Map<string, string>();

  const visit = (
    part: gmail_v1.Schema$MessagePart,
    fallbackPath: string,
  ): void => {
    const partPath = part.partId?.trim() || fallbackPath;
    const disposition = normalizeDisposition(
      gmailPartHeader(part, 'Content-Disposition'),
    );
    const contentId = gmailPartHeader(part, 'Content-ID');
    const fileName = part.filename?.trim() ?? '';
    const hasAttachmentIdentity = Boolean(
      fileName ||
      part.body?.attachmentId ||
      disposition === 'attachment' ||
      (disposition === 'inline' && contentId),
    );

    if (hasAttachmentIdentity) {
      const providerAttachmentId = part.body?.attachmentId?.trim() || null;
      const providerPartPath = `gmail-part:${partPath}`;
      collected.push({
        providerAttachmentId,
        providerPartPath,
        ordinal: collected.length,
        fileName: fileName || `unnamed-part-${partPath}`,
        mimeType:
          part.mimeType?.trim().toLowerCase() || 'application/octet-stream',
        contentId,
        disposition,
        declaredSize: typeof part.body?.size === 'number' ? part.body.size : 0,
      });
      if (!providerAttachmentId && part.body?.data) {
        inlineDataByPartPath.set(providerPartPath, part.body.data);
      }
    }

    for (const [index, child] of (part.parts ?? []).entries()) {
      visit(child, `${partPath}.${index}`);
    }
  };

  visit(payload, 'root');
  return { attachments: collected, inlineDataByPartPath };
}

/** Collects only stable descriptors; provider bytes are deliberately deferred. */
export function collectGmailIncomingAttachments(
  payload: gmail_v1.Schema$MessagePart | undefined,
): readonly IncomingEmailAttachmentEnvelope[] {
  return collectGmailAttachmentParts(payload).attachments;
}

export class GmailAdapter implements IEmailProvider {
  private readonly oauth2Client: OAuth2Client;

  constructor(private readonly config: GmailAdapterConfig) {
    this.oauth2Client = new google.auth.OAuth2(
      config.clientId,
      config.clientSecret,
      config.redirectUri,
    );

    if (config.accessToken || config.refreshToken) {
      this.oauth2Client.setCredentials({
        access_token: config.accessToken,
        refresh_token: config.refreshToken,
      });
    }
  }

  getAuthUrl(): string {
    return this.oauth2Client.generateAuthUrl({
      access_type: 'offline',
      scope: [
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
      ],
      prompt: 'consent',
    });
  }

  async exchangeCode(code: string): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAt: Date;
    accountEmail: string;
  }> {
    const { tokens } = await this.oauth2Client.getToken(code);
    this.oauth2Client.setCredentials(tokens);

    const oauth2 = google.oauth2({ version: 'v2', auth: this.oauth2Client });
    const userInfo = await oauth2.userinfo.get();

    return {
      accessToken: tokens.access_token ?? '',
      refreshToken: tokens.refresh_token ?? '',
      expiresAt: tokens.expiry_date
        ? new Date(tokens.expiry_date)
        : new Date(Date.now() + 3_600_000),
      accountEmail: userInfo.data.email ?? '',
    };
  }

  async refreshAccessToken(): Promise<{
    accessToken: string;
    expiresAt: Date;
  }> {
    const { credentials } = await this.oauth2Client.refreshAccessToken();
    this.oauth2Client.setCredentials(credentials);
    return {
      accessToken: credentials.access_token ?? '',
      expiresAt: credentials.expiry_date
        ? new Date(credentials.expiry_date)
        : new Date(Date.now() + 3_600_000),
    };
  }

  setTokens(accessToken: string, refreshToken: string): void {
    this.oauth2Client.setCredentials({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
  }

  async sendEmail(
    to: string,
    subject: string,
    bodyHtml: string,
    options?: {
      bodyText?: string;
      attachments?: Array<{
        filename: string;
        contentBase64: string;
        mimeType: string;
      }>;
      messageId?: string;
    },
  ): Promise<{ messageId: string }> {
    const gmail = google.gmail({ version: 'v1', auth: this.oauth2Client });
    const raw = this.buildRawMessage(to, subject, bodyHtml, options);

    const response = await gmail.users.messages.send({
      userId: 'me',
      requestBody: { raw },
    });

    return { messageId: response.data.id ?? '' };
  }

  async findSentByMessageId(
    rfcMessageId: string,
  ): Promise<{ messageId: string } | null> {
    const gmail = google.gmail({ version: 'v1', auth: this.oauth2Client });
    const normalized = rfcMessageId.replace(/^<|>$/g, '');
    const response = await gmail.users.messages.list({
      userId: 'me',
      q: `in:sent rfc822msgid:${normalized}`,
      maxResults: 1,
    });
    const messageId = response.data.messages?.[0]?.id;
    return messageId ? { messageId } : null;
  }

  async getNewMessages(historyId?: string): Promise<IncomingEmailData[]> {
    const messages: IncomingEmailData[] = [];
    await this.forEachNewMessage(historyId, (message) => {
      messages.push(message);
      return Promise.resolve();
    });
    return messages;
  }

  /**
   * Processes one Gmail message at a time so a 50-message poll never retains
   * all message bodies or attachment payloads concurrently.
   */
  async forEachNewMessage(
    historyId: string | undefined,
    handler: (message: IncomingEmailData) => Promise<void>,
  ): Promise<number> {
    const gmail = google.gmail({ version: 'v1', auth: this.oauth2Client });
    let processed = 0;
    const seen = new Set<string>();
    let pageToken: string | undefined;
    do {
      const page = historyId
        ? await gmail.users.history.list({
            userId: 'me',
            startHistoryId: historyId,
            historyTypes: ['messageAdded'],
            labelId: 'INBOX',
            pageToken,
          })
        : await gmail.users.messages.list({
            userId: 'me',
            q: `after:${Math.floor((Date.now() - 86_400_000) / 1000)} in:inbox`,
            maxResults: 50,
            pageToken,
          });
      const ids = historyId
        ? ((page.data as gmail_v1.Schema$ListHistoryResponse).history?.flatMap(
            (item) =>
              (item.messagesAdded ?? [])
                .map((entry) => entry.message?.id)
                .filter((id): id is string => Boolean(id)),
          ) ?? [])
        : ((page.data as gmail_v1.Schema$ListMessagesResponse).messages
            ?.map((message) => message.id)
            .filter((id): id is string => Boolean(id)) ?? []);
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        const data = await this.fetchMessage(gmail, id);
        await handler(data);
        processed += 1;
      }
      pageToken = page.data.nextPageToken ?? undefined;
    } while (pageToken);
    return processed;
  }

  private async fetchMessage(
    gmail: GmailClient,
    messageId: string,
  ): Promise<IncomingEmailData> {
    const msgResponse = await gmail.users.messages.get({
      userId: 'me',
      id: messageId,
      format: 'full',
    });

    const msg = msgResponse.data;
    const headers = msg.payload?.headers ?? [];

    const getHeader = (name: string) =>
      headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())
        ?.value ?? '';

    const fromHeader = getHeader('From');
    const subject = getHeader('Subject');
    const dateStr = getHeader('Date');
    const rfcMessageId = getHeader('Message-ID').trim() || null;

    const fromMatch = fromHeader.match(/^(?:"?(.+?)"?\s+)?<?([^>]+)>?$/);
    const fromName = fromMatch?.[1]?.replace(/^"|"$/g, '') ?? null;
    const fromEmail = fromMatch?.[2] ?? fromHeader;

    const bodyText = this.extractBodyText(msg.payload);
    const attachmentParts = collectGmailAttachmentParts(msg.payload);
    const attachmentLoader = async (
      descriptor: IncomingEmailAttachmentEnvelope,
    ): Promise<IncomingEmailAttachmentContent> => {
      if (descriptor.providerAttachmentId) {
        const response = await gmail.users.messages.attachments.get({
          userId: 'me',
          messageId,
          id: descriptor.providerAttachmentId,
        });
        return { encoding: 'base64url', data: response.data.data ?? '' };
      }
      return {
        encoding: 'base64url',
        data:
          attachmentParts.inlineDataByPartPath.get(
            descriptor.providerPartPath,
          ) ?? '',
      };
    };
    const receivedAt = dateStr
      ? new Date(dateStr).toISOString()
      : new Date().toISOString();

    return {
      gmailMessageId: messageId,
      providerMessageId: messageId,
      providerThreadId: msg.threadId ?? null,
      rfcMessageId,
      fromEmail: fromEmail.trim(),
      fromName: fromName?.trim() ?? null,
      subject,
      bodyText,
      receivedAt,
      attachments: attachmentParts.attachments,
      attachmentLoader,
    };
  }

  private extractBodyText(payload?: gmail_v1.Schema$MessagePart): string {
    if (!payload) return '';

    if (payload.mimeType === 'text/plain' && payload.body?.data) {
      return Buffer.from(payload.body.data, 'base64url').toString('utf8');
    }

    if (payload.mimeType === 'text/html' && payload.body?.data) {
      return Buffer.from(payload.body.data, 'base64url').toString('utf8');
    }

    if (Array.isArray(payload.parts)) {
      // Prefer text/plain over text/html
      for (const part of payload.parts) {
        if (part.mimeType === 'text/plain') {
          const text = this.extractBodyText(part);
          if (text) return text;
        }
      }
      for (const part of payload.parts) {
        const text = this.extractBodyText(part);
        if (text) return text;
      }
    }

    return '';
  }

  private buildRawMessage(
    to: string,
    subject: string,
    bodyHtml: string,
    options?: {
      bodyText?: string;
      attachments?: Array<{
        filename: string;
        contentBase64: string;
        mimeType: string;
      }>;
      messageId?: string;
    },
  ): string {
    const hasAttachments = (options?.attachments?.length ?? 0) > 0;

    let message: string;

    if (hasAttachments) {
      const outerBoundary = `outer_${randomBytes(8).toString('hex')}`;
      const innerBoundary = `inner_${randomBytes(8).toString('hex')}`;

      const lines: string[] = [
        `To: ${to}`,
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
        ...(options?.messageId ? [`Message-ID: ${options.messageId}`] : []),
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${outerBoundary}"`,
        '',
        `--${outerBoundary}`,
        `Content-Type: multipart/alternative; boundary="${innerBoundary}"`,
        '',
      ];

      if (options?.bodyText) {
        lines.push(
          `--${innerBoundary}`,
          'Content-Type: text/plain; charset="utf-8"',
          'Content-Transfer-Encoding: base64',
          '',
          encodeMimeBase64(options.bodyText),
          '',
        );
      }

      lines.push(
        `--${innerBoundary}`,
        'Content-Type: text/html; charset="utf-8"',
        'Content-Transfer-Encoding: base64',
        '',
        encodeMimeBase64(bodyHtml),
        '',
        `--${innerBoundary}--`,
        '',
      );

      for (const att of options!.attachments!) {
        lines.push(
          `--${outerBoundary}`,
          `Content-Type: ${att.mimeType}; name="${att.filename}"`,
          'Content-Transfer-Encoding: base64',
          `Content-Disposition: attachment; filename="${att.filename}"`,
          '',
          att.contentBase64,
          '',
        );
      }

      lines.push(`--${outerBoundary}--`);
      message = lines.join('\r\n');
    } else {
      const lines: string[] = [
        `To: ${to}`,
        `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
        ...(options?.messageId ? [`Message-ID: ${options.messageId}`] : []),
        'MIME-Version: 1.0',
      ];
      if (options?.bodyText) {
        const boundary = `alternative_${randomBytes(8).toString('hex')}`;
        lines.push(
          `Content-Type: multipart/alternative; boundary="${boundary}"`,
          '',
          `--${boundary}`,
          'Content-Type: text/plain; charset="utf-8"',
          'Content-Transfer-Encoding: base64',
          '',
          encodeMimeBase64(options.bodyText),
          '',
          `--${boundary}`,
          'Content-Type: text/html; charset="utf-8"',
          'Content-Transfer-Encoding: base64',
          '',
          encodeMimeBase64(bodyHtml),
          '',
          `--${boundary}--`,
        );
      } else {
        lines.push(
          'Content-Type: text/html; charset="utf-8"',
          'Content-Transfer-Encoding: base64',
          '',
          encodeMimeBase64(bodyHtml),
        );
      }
      message = lines.join('\r\n');
    }

    return Buffer.from(message).toString('base64url');
  }
}

function encodeMimeBase64(value: string): string {
  const encoded = Buffer.from(value, 'utf8').toString('base64');
  return encoded.match(/.{1,76}/g)?.join('\r\n') ?? '';
}
