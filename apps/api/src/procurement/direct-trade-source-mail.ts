import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { EmailConnectorProvider, Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAILBOX = /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const providers = {
  gmail: EmailConnectorProvider.GOOGLE,
  microsoft: EmailConnectorProvider.MICROSOFT,
  imap: EmailConnectorProvider.SMTP_IMAP,
} as const;

type Provider = keyof typeof providers;
type InboxReference = { kind: 'inbox'; threadId?: string; messageId?: string };
type ProviderReference = { kind: 'provider'; provider: Provider; mailbox: string; externalId: string };
export type DirectTradeSourceMail = InboxReference | ProviderReference;
export type DirectTradeSourceMailView = DirectTradeSourceMail & { threadId?: string; messageId?: string; inboxHref?: string };
export type UpdateDirectTradeSourceMail = { sourceMail: DirectTradeSourceMail; expectedUpdatedAt: string };
type StoredProviderReference = ProviderReference & { connectorId: string | null; recorderId: string };
type SourceRow = { sourceThreadId: string | null; sourceMessageId: string | null; sourceMailJson?: Prisma.JsonValue | null };
type Mailbox = Awaited<ReturnType<EmailConnectorAccessService['findReadableEvidenceMailboxes']>>[number];
type InboxLocation = { threadId: string; messageId?: string };

function invalid(message: string): never {
  throw new BadRequestException({ code: 'INVALID_DIRECT_TRADE_SOURCE_MAIL', message });
}

function identifier(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !UUID.test(value.trim())) invalid(`${field} must be a Toplegen Inbox UUID. For a provider ID, set sourceMail.kind to provider and specify the provider and mailbox.`);
  return value.trim().toLowerCase();
}

export function normalizeDirectTradeSourceMail(raw: unknown): DirectTradeSourceMail {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid('sourceMail must describe an Inbox or provider reference.');
  const value = raw as Record<string, unknown>;
  if (value.kind === 'inbox') {
    if (Object.keys(value).some(key => !['kind', 'threadId', 'messageId'].includes(key))) invalid('Inbox source mail accepts only threadId and messageId.');
    const threadId = identifier(value.threadId, 'sourceMail.threadId');
    const messageId = identifier(value.messageId, 'sourceMail.messageId');
    if (!threadId && !messageId) invalid('Enter a Toplegen Inbox thread ID or message ID.');
    return { kind: 'inbox', ...(threadId && { threadId }), ...(messageId && { messageId }) };
  }
  if (value.kind !== 'provider' || typeof value.provider !== 'string' || !Object.hasOwn(providers, value.provider)) {
    invalid('Select Inbox or a provider: Gmail, Microsoft, or IMAP.');
  }
  if (Object.keys(value).some(key => !['kind', 'provider', 'mailbox', 'externalId'].includes(key))) invalid('Provider source mail accepts only provider, mailbox and externalId.');
  const provider = value.provider as Provider;
  const mailbox = typeof value.mailbox === 'string' ? value.mailbox.trim().toLowerCase() : '';
  const address = MAILBOX.exec(mailbox);
  if (!address || mailbox.length > 254 || address[1]!.length > 64) invalid('Enter the full mailbox email address for this provider ID.');
  let externalId = typeof value.externalId === 'string' ? value.externalId.trim() : '';
  if (provider === 'gmail') {
    if (!/^[a-f0-9]{16}$/i.test(externalId)) invalid('Enter the 16-character hexadecimal Gmail message ID.');
    externalId = externalId.toLowerCase();
  } else if (provider === 'microsoft') {
    if (!/^[A-Za-z0-9+/_-]{16,510}={0,2}$/.test(externalId)) invalid('Enter the Microsoft Graph message ID, including its trailing = if present.');
  } else {
    const parts = imapParts(externalId);
    if (!parts) invalid('Enter the IMAP message ID as INBOX:UIDVALIDITY:UID or the full imap:<connector UUID>:INBOX:UIDVALIDITY:UID.');
    if (parts.connectorId) externalId = `imap:${parts.connectorId}:${parts.identity}`;
  }
  return { kind: 'provider', provider, mailbox, externalId };
}

function imapParts(value: string): { connectorId?: string; identity: string } | null {
  const parts = /^(?:imap:([a-fA-F0-9-]{36}):)?(INBOX:([1-9]\d{0,9}):([1-9]\d{0,9}))$/.exec(value);
  if (!parts || (parts[1] && !UUID.test(parts[1])) || Number(parts[3]) > 4294967295 || Number(parts[4]) > 4294967295) return null;
  return { connectorId: parts[1]?.toLowerCase(), identity: parts[2]! };
}

const hiddenSource = () => new NotFoundException({ code: 'DIRECT_TRADE_SOURCE_MAIL_NOT_FOUND', message: 'The Inbox source is unavailable. Check the IDs and your mailbox access.' });
const ambiguous = () => new ConflictException({ code: 'DIRECT_TRADE_SOURCE_MAIL_AMBIGUOUS', message: 'More than one readable Inbox source matches this reference. Use the exact Toplegen message ID.' });
const webPath = ({ threadId }: InboxLocation) => `/app/inbox/${threadId}`;

@Injectable()
export class DirectTradeSourceMailService {
  constructor(private readonly prisma: PrismaService, private readonly access: EmailConnectorAccessService) {}

  async options(actor: AuthUser, kind: string, query = '', threadId?: string, cursorId?: string) {
    if (actor.principalType === 'service' || !actor.permissions.includes('inbox.read')) throw hiddenSource();
    if (!['thread', 'message'].includes(kind) || typeof query !== 'string' || query.length > 250 ||
        (threadId !== undefined && !UUID.test(threadId)) || (cursorId !== undefined && !UUID.test(cursorId))) throw new BadRequestException('Invalid mail search');
    if (threadId && !await this.canReadInbox(actor, threadId)) throw hiddenSource();
    const match = { contains: query.trim(), mode: 'insensitive' as const };
    const items: { value: string; label: string; secondary: string }[] = [];
    let after = cursorId;
    while (items.length < 51) {
      const cursor = after ? { id: { gt: after } } : {};
      if (kind === 'thread') {
        const rows = await this.prisma.salesIntakeThread.findMany({
          where: { tenantId: actor.tenantId, ...cursor, OR: [{ subject: match }, { senderText: match }] },
          select: { id: true, subject: true, senderText: true }, orderBy: { id: 'asc' }, take: 80,
        });
        const readable = await this.access.filterReadableThreadIds(actor, rows.map(row => row.id));
        for (const row of rows) if (readable.has(row.id)) {
          items.push({ value: row.id, label: [row.subject, row.senderText].filter(Boolean).join(' · ') || row.id, secondary: row.id });
        }
        if (rows.length < 80) break;
        after = rows[rows.length - 1]!.id;
      } else {
        const rows = await this.prisma.salesIntakeMessage.findMany({
          where: { thread: { tenantId: actor.tenantId }, ...(threadId && { threadId }), ...cursor,
            OR: [{ senderText: match }, { thread: { subject: match } }] },
          select: { id: true, threadId: true, senderText: true, receivedAt: true, thread: { select: { subject: true } } },
          orderBy: { id: 'asc' }, take: 80,
        });
        const access = await this.readableInboxIds(actor, rows.map(row => ({ sourceThreadId: row.threadId, sourceMessageId: row.id, sourceMailJson: null })));
        for (const row of rows) if (access.messages.has(row.id)) {
          items.push({ value: row.id, label: [row.thread.subject, row.senderText].filter(Boolean).join(' · ') || row.id,
            secondary: [row.receivedAt?.toISOString(), row.id].filter(Boolean).join(' · ') });
        }
        if (rows.length < 80) break;
        after = rows[rows.length - 1]!.id;
      }
    }
    return { items: items.slice(0, 50), nextCursor: items.length > 50 ? items[49]!.value : null };
  }

  async capture(tx: Prisma.TransactionClient, actor: AuthUser, source?: DirectTradeSourceMail) {
    if (!source) return { sourceThreadId: null, sourceMessageId: null };
    if (source.kind === 'inbox') {
      const message = source.messageId ? await tx.salesIntakeMessage.findFirst({
        where: { id: source.messageId, thread: { tenantId: actor.tenantId }, ...(source.threadId && { threadId: source.threadId }) },
        select: { id: true, threadId: true },
      }) : undefined;
      if (source.messageId && !message) throw hiddenSource();
      const threadId = message?.threadId ?? source.threadId!;
      if (!await this.canReadInbox(actor, threadId, message?.id, tx)) throw hiddenSource();
      return { sourceThreadId: threadId, sourceMessageId: message?.id ?? null };
    }
    const mailboxes = await this.mailboxes(actor, source, tx);
    if (mailboxes.length > 1) throw ambiguous();
    const mailbox = mailboxes[0];
    if (mailbox && (await this.matches(actor, source, mailbox, tx)).length > 1) throw ambiguous();
    return { sourceThreadId: null, sourceMessageId: null, sourceMailJson: {
      ...source, recorderId: actor.id, connectorId: mailbox?.id ?? null,
    } satisfies StoredProviderReference };
  }

  async view(actor: AuthUser | undefined, row: SourceRow): Promise<DirectTradeSourceMailView | null> {
    if (!actor || actor.principalType === 'service') return null;
    if (row.sourceThreadId) {
      if (!await this.canReadInbox(actor, row.sourceThreadId, row.sourceMessageId ?? undefined)) return null;
      const location = { threadId: row.sourceThreadId, ...(row.sourceMessageId && { messageId: row.sourceMessageId }) };
      return { kind: 'inbox', ...location, inboxHref: webPath(location) };
    }
    if (!row.sourceMailJson) return null;
    const { connectorId, recorderId, ...source } = row.sourceMailJson as StoredProviderReference;
    const mailboxes = await this.mailboxes(actor, source, undefined, connectorId);
    const mailbox = mailboxes.length === 1 ? mailboxes[0] : undefined;
    if (connectorId && !mailbox) return null;
    const matches = mailbox ? await this.matches(actor, source, mailbox) : [];
    if (actor.id !== recorderId && matches.length !== 1) return null;
    const location = matches.length === 1 ? matches[0] : undefined;
    return { ...source, ...(location && { ...location, inboxHref: webPath(location) }) };
  }

  async readableInboxIds(actor: AuthUser | undefined, rows: SourceRow[], tx?: Prisma.TransactionClient) {
    if (!actor || actor.principalType === 'service' || !actor.permissions?.includes('inbox.read')) {
      return { threads: new Set<string>(), messages: new Set<string>() };
    }
    const threadIds = [...new Set(rows.flatMap(row => row.sourceThreadId ? [row.sourceThreadId] : []))];
    const threads = await this.access.filterReadableThreadIds(actor, threadIds, tx);
    const messageThreads = new Map<string, string>();
    for (const row of rows) {
      if (row.sourceThreadId && row.sourceMessageId && threads.has(row.sourceThreadId)) {
        messageThreads.set(row.sourceMessageId, row.sourceThreadId);
      }
    }
    return { threads, messages: await this.access.filterReadableEvidenceMessages(actor, messageThreads, tx) };
  }

  private async mailboxes(actor: AuthUser, source: ProviderReference, tx?: Prisma.TransactionClient, boundId?: string | null) {
    const connectorId = boundId ?? (source.provider === 'imap' ? imapParts(source.externalId)?.connectorId : undefined);
    return this.access.findReadableEvidenceMailboxes(actor, providers[source.provider], source.mailbox, connectorId, tx);
  }

  private async matches(actor: AuthUser, source: ProviderReference, mailbox: Mailbox, tx?: Prisma.TransactionClient): Promise<InboxLocation[]> {
    const connectors = [mailbox.id, ...mailbox.aliases];
    const imap = source.provider === 'imap' ? imapParts(source.externalId) : null;
    const ids = imap ? [source.externalId, ...connectors.map(connector => `imap:${connector}:${imap.identity}`)] : [source.externalId];
    const candidates = await (tx ?? this.prisma).salesIntakeMessage.findMany({
      where: { channel: 'email', connectorId: { in: connectors }, externalMessageId: { in: ids }, thread: { tenantId: actor.tenantId } },
      orderBy: { id: 'asc' },
      take: 3,
      select: { id: true, threadId: true },
    });
    const readable = [];
    for (const candidate of candidates) {
      if (await this.canReadInbox(actor, candidate.threadId, candidate.id, tx)) readable.push({ threadId: candidate.threadId, messageId: candidate.id });
    }
    // A saturated candidate window cannot establish a unique visible match.
    return candidates.length === 3 && readable.length < 2 ? [] : readable;
  }

  private async canReadInbox(actor: AuthUser, id: string, messageId?: string, tx?: Prisma.TransactionClient): Promise<boolean> {
    try {
      if (messageId) await this.access.requireEvidenceMessageRead(actor, id, messageId, tx);
      else await this.access.requireThreadCapability(actor, id, 'read', tx);
      return true;
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof ForbiddenException) return false;
      throw error;
    }
  }
}
