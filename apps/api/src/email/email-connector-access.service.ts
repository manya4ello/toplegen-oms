import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  type EmailConnector,
  type EmailConnectorGrant,
} from '@prisma/client';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';

export type EmailConnectorCapability = 'read' | 'send' | 'manage';

type ConnectorWithGrants = EmailConnector & {
  grants: EmailConnectorGrant[];
};

interface ThreadAccessDescriptor {
  id: string;
  sourceType: string;
  ownerUserId: string | null;
  connectorRef: string | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONNECTOR_BASE_PERMISSION: Record<
  Exclude<EmailConnectorCapability, 'manage'>,
  PermissionCode
> = {
  read: 'inbox.read',
  send: 'email.send',
};

/**
 * Single ownership/grant boundary for connector records and every Inbox view
 * derived from them. Route permissions remain the first RBAC layer; this
 * service adds the mailbox-specific owner/grant layer and is safe to call from
 * services that do not have an HTTP guard in front of them.
 */
@Injectable()
export class EmailConnectorAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async requireConnectorCapability(
    actor: AuthUser,
    connectorId: string,
    capability: EmailConnectorCapability,
  ): Promise<ConnectorWithGrants> {
    const connector = (await this.prisma.emailConnector.findFirst({
      where: { tenantId: actor.tenantId, id: connectorId },
      include: { grants: true },
    })) as ConnectorWithGrants | null;
    if (!connector) throw new NotFoundException('Email connector not found');
    this.assertConnectorCapability(actor, connector, capability, true);
    return connector;
  }

  async findReadableEvidenceMailboxes(
    actor: AuthUser, provider: EmailConnectorProvider, mailbox: string, id?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<{ id: string; aliases: string[] }[]> {
    if (actor.principalType === 'service' || !actor.permissions.includes('inbox.read')) return [];
    const candidates = await (tx ?? this.prisma).emailConnector.findMany({
      where: { tenantId: actor.tenantId, provider, canonicalEmail: mailbox, ...(id && { id }) },
      include: { grants: true, aliases: { select: { aliasValue: true } } },
    });
    const readable = [];
    for (const connector of candidates) {
      try {
        this.assertConnectorCapability(actor, connector, 'read', false);
      } catch (error) {
        if (error instanceof ForbiddenException || error instanceof NotFoundException) continue;
        throw error;
      }
      readable.push({ id: connector.id, aliases: connector.aliases.map(alias => alias.aliasValue) });
    }
    return readable;
  }

  async requireAliasCapability(
    actor: AuthUser,
    aliasValue: string,
    capability: EmailConnectorCapability,
  ): Promise<ConnectorWithGrants> {
    const alias = await this.prisma.emailConnectorAlias.findFirst({
      where: { tenantId: actor.tenantId, aliasValue },
      include: { connector: { include: { grants: true } } },
    });
    if (!alias) throw new NotFoundException('Email connector not found');
    const connector = alias.connector as ConnectorWithGrants;
    this.assertConnectorCapability(actor, connector, capability, true);
    return connector;
  }

  async requireThreadCapability(
    actor: AuthUser,
    threadId: string,
    capability: EmailConnectorCapability,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    return this.requireThreadCapabilities(actor, threadId, [capability], tx);
  }

  async requireThreadCapabilities(
    actor: AuthUser,
    threadId: string,
    capabilities: readonly EmailConnectorCapability[],
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    for (const capability of capabilities) {
      this.requireInboxBasePermissions(actor, capability);
    }
    if (tx) await this.fenceThreadAuthorityRows(actor, [threadId], tx);
    const descriptors = await this.loadThreadDescriptors(actor, [threadId], tx);
    const descriptor = descriptors.get(threadId);
    if (!descriptor) throw new NotFoundException('Inbox thread not found');
    const connectors = await this.loadConnectorsByReference(
      actor.tenantId,
      descriptor.connectorRef ? [descriptor.connectorRef] : [],
      tx,
    );
    for (const capability of capabilities) {
      this.assertThreadDescriptorWithConnectors(
        actor,
        descriptor,
        capability,
        connectors,
      );
    }
  }

  async filterReadableThreadIds(
    actor: AuthUser,
    threadIds: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<Set<string>> {
    this.requireInboxBasePermissions(actor, 'read');
    if (threadIds.length === 0) return new Set();
    const descriptors = await this.loadThreadDescriptors(actor, threadIds, tx);
    const connectorRefs = Array.from(
      new Set(
        Array.from(descriptors.values())
          .map((descriptor) => descriptor.connectorRef)
          .filter((value): value is string => value !== null),
      ),
    );
    const connectors = await this.loadConnectorsByReference(
      actor.tenantId,
      connectorRefs,
      tx,
    );
    const allowed = new Set<string>();
    for (const descriptor of descriptors.values()) {
      try {
        this.assertThreadDescriptorWithConnectors(
          actor,
          descriptor,
          'read',
          connectors,
        );
        allowed.add(descriptor.id);
      } catch (error) {
        if (
          error instanceof ForbiddenException ||
          error instanceof NotFoundException
        ) {
          continue;
        }
        throw error;
      }
    }
    return allowed;
  }

  async requireMessageCapability(
    actor: AuthUser,
    messageId: string,
    capability: EmailConnectorCapability,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    const message = await (tx ?? this.prisma).salesIntakeMessage.findFirst({
      where: {
        id: messageId,
        thread: { tenantId: actor.tenantId },
      },
      select: { threadId: true },
    });
    if (!message) throw new NotFoundException('Inbox attachment not found');
    await this.requireThreadCapability(actor, message.threadId, capability, tx);
    if (tx && !(await tx.salesIntakeMessage.findFirst({
      where: { id: messageId, threadId: message.threadId, thread: { tenantId: actor.tenantId } },
      select: { id: true },
    }))) throw new NotFoundException('Inbox message authority changed');
  }

  async requireEvidenceMessageRead(actor: AuthUser, threadId: string, messageId: string, tx?: Prisma.TransactionClient): Promise<void> {
    await this.requireThreadCapability(actor, threadId, 'read', tx);
    const readable = await this.filterReadableEvidenceMessages(actor, new Map([[messageId, threadId]]), tx);
    if (!readable.has(messageId)) throw new NotFoundException('Inbox message not found');
  }

  /** Check message-specific connector access after the containing threads were authorized. */
  async filterReadableEvidenceMessages(actor: AuthUser, messages: ReadonlyMap<string, string>, tx?: Prisma.TransactionClient): Promise<Set<string>> {
    if (!messages.size) return new Set();
    this.requireInboxBasePermissions(actor, 'read');
    const rows = await (tx ?? this.prisma).salesIntakeMessage.findMany({
      where: { id: { in: [...messages.keys()] }, thread: { tenantId: actor.tenantId } },
      select: { id: true, threadId: true, channel: true, connectorId: true, thread: { select: { ownerUserId: true } } },
    });
    const refs = [...new Set(rows.flatMap(row => row.channel === 'email' && row.connectorId ? [row.connectorId] : []))];
    const connectors = await this.loadConnectorsByReference(actor.tenantId, refs, tx);
    const readable = new Set<string>();
    for (const row of rows) {
      if (messages.get(row.id) !== row.threadId) continue;
      if (row.channel === 'email' && row.connectorId) {
        const connector = connectors.get(row.connectorId);
        if (!connector && row.thread.ownerUserId !== actor.id) continue;
        if (connector) {
          try { this.assertConnectorCapability(actor, connector, 'read', false); }
          catch (error) {
            if (error instanceof NotFoundException || error instanceof ForbiddenException) continue;
            throw error;
          }
        }
      }
      readable.add(row.id);
    }
    return readable;
  }

  /** A supplied write transaction pins the whole resolution set before reading it.
   * Parent FOR UPDATE also blocks FK inserts/moves of messages and bindings;
   * locking every existing child stops an old row becoming the new first match.
   * Read-only callers without tx retain their ordinary nonlocking behavior. */
  async fenceThreadAuthorityRows(actor: AuthUser, threadIds: readonly string[], tx: Prisma.TransactionClient): Promise<void> {
    const ids = [...new Set(threadIds)].sort();
    if (!ids.length) return;
    const values = Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`));
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM sales_intake_threads WHERE "tenantId" = ${actor.tenantId}
      AND id IN (${values}) ORDER BY id FOR UPDATE`);
    if (rows.length !== ids.length) throw new NotFoundException('Inbox thread not found');
    await tx.$queryRaw(Prisma.sql`SELECT id FROM sales_intake_messages
      WHERE "threadId" IN (${values}) ORDER BY id FOR SHARE`);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM communication_transport_bindings
      WHERE "tenantId" = ${actor.tenantId} AND "threadId" IN (${values}) ORDER BY id FOR SHARE`);
  }

  assertConnectorCapability(
    actor: AuthUser,
    connector: ConnectorWithGrants,
    capability: EmailConnectorCapability,
    requireOperationalReadiness: boolean,
  ): void {
    if (connector.tenantId !== actor.tenantId) {
      throw new NotFoundException('Email connector not found');
    }
    if (
      requireOperationalReadiness &&
      capability !== 'manage' &&
      (!['ACTIVE', 'DEGRADED'].includes(connector.lifecycle) ||
        (capability === 'read' && connector.oauthCapability === 'SEND_ONLY') ||
        (capability === 'read'
          ? connector.readHealth === 'BLOCKED'
          : connector.sendHealth === 'BLOCKED'))
    ) {
      throw new ForbiddenException({
        code: 'EMAIL_CONNECTOR_CAPABILITY_NOT_READY',
        capability,
        message: `The mailbox is not ready for ${capability}`,
      });
    }
    if (connector.ownership === EmailConnectorOwnership.PERSONAL) {
      if (connector.personalOwnerUserId !== actor.id) {
        // Do not reveal another employee's personal connector or its address.
        throw new NotFoundException('Email connector not found');
      }
      if (capability === 'manage') {
        this.requirePermission(actor, 'email.connections.personal.manage');
      } else {
        this.requirePermission(actor, CONNECTOR_BASE_PERMISSION[capability]);
      }
      return;
    }

    if (
      capability === 'manage' &&
      actor.permissions.includes('email.connections.organization.manage')
    ) {
      return;
    }
    if (capability !== 'manage') {
      this.requirePermission(actor, CONNECTOR_BASE_PERMISSION[capability]);
    }
    if (
      !connector.grants.some((grant) =>
        this.grantAllows(grant, actor, capability),
      )
    ) {
      throw new ForbiddenException({
        code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
        capability,
        message: `An active organization mailbox ${capability} grant is required`,
      });
    }
  }

  private assertThreadDescriptorWithConnectors(
    actor: AuthUser,
    descriptor: ThreadAccessDescriptor,
    capability: EmailConnectorCapability,
    connectors: Map<string, ConnectorWithGrants>,
  ): void {
    if (descriptor.sourceType !== 'email' && !descriptor.connectorRef) return;
    const connector = descriptor.connectorRef
      ? connectors.get(descriptor.connectorRef)
      : undefined;
    if (connector) {
      // Historical reads remain available while a connector is degraded or
      // reconnecting; ownership/grants still apply. Provider operations do
      // require live health.
      this.assertConnectorCapability(
        actor,
        connector,
        capability,
        capability === 'send',
      );
      return;
    }

    // Compatibility rows predating the registry remain private when their
    // durable owner snapshot exists. Shared/ownerless email is fail-closed
    // until the U19 alias staging resolves it to one connector.
    if (descriptor.ownerUserId) {
      if (descriptor.ownerUserId !== actor.id) {
        throw new NotFoundException('Inbox thread not found');
      }
      return;
    }
    throw new ForbiddenException({
      code: 'EMAIL_CONNECTOR_ACCESS_UNRESOLVED',
      capability,
      message: 'The inbox item is not bound to an authorized mailbox',
    });
  }

  private async loadThreadDescriptors(
    actor: AuthUser,
    threadIds: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<Map<string, ThreadAccessDescriptor>> {
    if (!this.prisma.connectionEnabled) return new Map();
    const rows = await (tx ?? this.prisma).salesIntakeThread.findMany({
      where: { tenantId: actor.tenantId, id: { in: [...threadIds] } },
      select: {
        id: true,
        sourceType: true,
        ownerUserId: true,
        messages: {
          where: { channel: 'email', connectorId: { not: null } },
          orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
          take: 1,
          select: { connectorId: true },
        },
        transportBindings: {
          where: {
            channel: 'email',
            isActive: true,
            connectorId: { not: null },
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 1,
          select: { connectorId: true },
        },
      },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          sourceType: row.sourceType,
          ownerUserId: row.ownerUserId,
          connectorRef:
            row.messages[0]?.connectorId ??
            row.transportBindings[0]?.connectorId ??
            null,
        },
      ]),
    );
  }

  private async loadConnectorsByReference(
    tenantId: string,
    references: readonly string[],
    tx?: Prisma.TransactionClient,
  ): Promise<Map<string, ConnectorWithGrants>> {
    if (!this.prisma.connectionEnabled || references.length === 0) {
      return new Map();
    }
    const directIds = references.filter((value) => UUID_PATTERN.test(value));
    const aliasValues = Array.from(
      new Set(
        references.flatMap((value) =>
          UUID_PATTERN.test(value) ? [value, `gmail:${value}`] : [value],
        ),
      ),
    );
    if (tx) {
      const lockDirect = () => directIds.length
        ? tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT id FROM email_connectors
            WHERE "tenantId" = ${tenantId} AND id IN (${Prisma.join(directIds.map(id => Prisma.sql`${id}::uuid`))})
            ORDER BY id FOR SHARE`)
        : Promise.resolve([] as Array<{ id: string }>);
      let directRows = await lockDirect();
      // Missing registry UUIDs can otherwise be inserted ahead of a legacy alias.
      // Only this compatibility path needs a relation insertion fence.
      if (directRows.length !== directIds.length) {
        await tx.$executeRaw`LOCK TABLE email_connectors IN SHARE MODE`;
        directRows = await lockDirect();
      }
      const unresolved = references.filter(ref => !directRows.some(row => row.id === ref));
      const wantedAliases = [...new Set(unresolved.flatMap(ref => UUID_PATTERN.test(ref) ? [ref, `gmail:${ref}`] : [ref]))].sort();
      const lockAliases = () => wantedAliases.length
        ? tx.$queryRaw<Array<{ id: string; aliasValue: string; connectorId: string }>>(Prisma.sql`
            SELECT id, "aliasValue", "connectorId" FROM email_connector_aliases WHERE "tenantId" = ${tenantId}
            AND "aliasValue" IN (${Prisma.join(wantedAliases)}) ORDER BY id FOR SHARE`)
        : Promise.resolve([] as Array<{ id: string; aliasValue: string; connectorId: string }>);
      let aliases = await lockAliases();
      // A new higher-priority bare alias must not replace gmail:<id> or owner fallback.
      if (unresolved.some(ref => !aliases.some(alias => alias.aliasValue === ref))) {
        await tx.$executeRaw`LOCK TABLE email_connector_aliases IN SHARE MODE`;
        aliases = await lockAliases();
      }
      const connectorIds = [...new Set([...directRows.map(row => row.id), ...aliases.map(row => row.connectorId)])].sort();
      if (connectorIds.length) {
        const values = Prisma.join(connectorIds.map(id => Prisma.sql`${id}::uuid`));
        await tx.$queryRaw(Prisma.sql`SELECT id FROM email_connectors WHERE "tenantId" = ${tenantId}
          AND id IN (${values}) ORDER BY id FOR SHARE`);
        await tx.$queryRaw(Prisma.sql`SELECT id FROM email_connector_grants WHERE "tenantId" = ${tenantId}
          AND "connectorId" IN (${values}) ORDER BY id FOR SHARE`);
        // Pin the existing set. The ORM read below can discover newer grants;
        // those must also be locked before they can authorize this operation.
      }
    }
    const [direct, aliases] = await Promise.all([
      directIds.length > 0
        ? (tx ?? this.prisma).emailConnector.findMany({
            where: { tenantId, id: { in: directIds } },
            include: { grants: true },
          })
        : Promise.resolve([]),
      (tx ?? this.prisma).emailConnectorAlias.findMany({
        where: { tenantId, aliasValue: { in: aliasValues } },
        include: { connector: { include: { grants: true } } },
      }),
    ]);
    const result = new Map<string, ConnectorWithGrants>();
    for (const connector of direct as ConnectorWithGrants[]) {
      result.set(connector.id, connector);
    }
    const connectorByAlias = new Map(
      aliases.map(
        (alias) =>
          [alias.aliasValue, alias.connector as ConnectorWithGrants] as const,
      ),
    );
    for (const reference of references) {
      // A registry UUID is authoritative. If it is not a registry UUID, the
      // legacy Gmail poller may have persisted the raw EmailConnection.id while
      // cutover deliberately stores the collision-safe `gmail:<id>` alias.
      if (result.has(reference)) continue;
      const connector =
        connectorByAlias.get(reference) ??
        (UUID_PATTERN.test(reference)
          ? connectorByAlias.get(`gmail:${reference}`)
          : undefined);
      if (connector) result.set(reference, connector);
    }
    if (tx) {
      // READ COMMITTED may expose a newly inserted ROLE grant after the first
      // grant lock. Authorize only from this fixed, discovered allow-row set:
      // SELECT FOR SHARE returns the current row after any competing writer,
      // then holds UPDATE/DELETE (including setGrant revocation) until commit.
      // Later inserts are not consulted and cannot become unfenced authority.
      const grantIds = [...new Set([...result.values()].flatMap(connector =>
        connector.grants.filter(grant => grant.isActive).map(grant => grant.id),
      ))].sort();
      const pinned = grantIds.length
        ? await tx.$queryRaw<EmailConnectorGrant[]>(Prisma.sql`
            SELECT * FROM email_connector_grants WHERE "tenantId" = ${tenantId}
            AND id IN (${Prisma.join(grantIds.map(id => Prisma.sql`${id}::uuid`))})
            ORDER BY id FOR SHARE`)
        : [];
      for (const [reference, connector] of result)
        result.set(reference, { ...connector,
          grants: pinned.filter(grant => grant.connectorId === connector.id),
        });
    }
    return result;
  }

  private requireInboxBasePermissions(
    actor: AuthUser,
    capability: EmailConnectorCapability,
  ): void {
    const required: PermissionCode[] =
      capability === 'read'
        ? ['inbox.read']
        : capability === 'send'
          ? ['inbox.write', 'communication.send', 'email.send']
          : ['inbox.write'];
    for (const permission of required)
      this.requirePermission(actor, permission);
  }

  private requirePermission(actor: AuthUser, permission: PermissionCode): void {
    if (!actor.permissions.includes(permission)) {
      throw new ForbiddenException({
        code: 'EMAIL_CONNECTOR_PERMISSION_REQUIRED',
        permission,
        message: `Permission ${permission} is required`,
      });
    }
  }

  private grantAllows(
    grant: Pick<
      EmailConnectorGrant,
      'userId' | 'roleCode' | 'canRead' | 'canSend' | 'canManage' | 'isActive'
    >,
    actor: AuthUser,
    capability: EmailConnectorCapability,
  ): boolean {
    const subjectMatches =
      grant.userId === actor.id ||
      (grant.roleCode !== null && actor.roles.includes(grant.roleCode));
    return (
      grant.isActive &&
      subjectMatches &&
      (capability === 'read'
        ? grant.canRead
        : capability === 'send'
          ? grant.canSend
          : grant.canManage)
    );
  }
}
