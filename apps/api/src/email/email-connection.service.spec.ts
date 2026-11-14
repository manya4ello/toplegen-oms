import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { EmailConnectorAccessService } from './email-connector-access.service';
import { EmailConnectionService } from './email-connection.service';

// Rules that need a real database (disconnect erasing secrets, offboarding, list visibility,
// concurrent history requests) are proven in email-connection.pg.spec.ts.

const TENANT = 'tenant-a';
const CONNECTOR_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: OWNER_ID, tenantId: TENANT, login: 'oleg@example.com', displayName: 'Oleg', roles: ['sales_manager'],
    permissions: ['inbox.read', 'email.send', 'email.connections.personal.manage'],
    ...overrides,
  };
}
const orgManager = (overrides: Partial<AuthUser> = {}) =>
  actor({ roles: ['director'], permissions: ['email.connections.organization.manage'], ...overrides });

const grant = (overrides: Record<string, unknown> = {}) => ({
  id: 'grant-a', userId: OWNER_ID, roleCode: null, canRead: true, canSend: false, canManage: false, isActive: true, version: 1, ...overrides,
});

function connector(overrides: Record<string, unknown> = {}) {
  return {
    id: CONNECTOR_ID, tenantId: TENANT, provider: 'GOOGLE', canonicalEmail: 'sales@example.com', ownership: 'ORGANIZATION',
    personalOwnerUserId: null as string | null, lifecycle: 'ACTIVE', readHealth: 'HEALTHY', sendHealth: 'HEALTHY', oauthCapability: 'READ_SEND',
    lifecycleGeneration: 1, historySyncState: 'NOT_REQUESTED', inboundCutoffAt: new Date('2026-07-18T00:00:00.000Z'),
    grants: [] as Array<Record<string, unknown>>,
    ...overrides,
  };
}
const personalConnector = (overrides: Record<string, unknown> = {}) =>
  connector({ ownership: 'PERSONAL', personalOwnerUserId: OWNER_ID, ...overrides });

function currentUserRecord(overrides: Record<string, unknown> = {}) {
  return { isActive: true, principalType: 'human', authorizationEpoch: 1, rolesJson: ['system_admin'], ...overrides };
}

/** A service over per-table mocks; `connector` is what the connector table currently holds. */
function makeService(options: { requestAuth?: Record<string, unknown>; providerRevocations?: unknown } = {}) {
  const state = { connector: null as ReturnType<typeof connector> | null };
  const prisma = {
    connectionEnabled: true,
    $queryRaw: jest.fn().mockResolvedValue([{ id: OWNER_ID }]),
    emailConnector: {
      create: jest.fn(),
      findMany: jest.fn(),
      // Answers like the table: only a row that matches the tenant, id and ownership asked for.
      findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.connector && Object.entries(where).every(([key, value]) =>
          typeof value !== 'string' || (state.connector as Record<string, unknown>)[key] === value) ? state.connector : null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    emailConnectorAlias: { create: jest.fn(), findFirst: jest.fn() },
    emailConnectorGrant: { create: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    emailConnectorCredential: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    emailSyncCheckpoint: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    authUser: { findFirst: jest.fn().mockResolvedValue(currentUserRecord()) },
    authRole: {
      findFirst: jest.fn().mockResolvedValue({ code: 'director' }),
      findMany: jest.fn().mockResolvedValue([{
        permissionsJson: ['email.connections.personal.manage', 'email.connections.organization.manage'],
      }]),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((work: (client: typeof prisma) => unknown) => work(prisma));
  const audit = {
    recordEvent: jest.fn().mockResolvedValue(undefined),
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-event' }),
    rememberEvent: jest.fn(),
  };
  const service = new EmailConnectionService(
    prisma as never, audit as never, new EmailConnectorAccessService(prisma as never),
    { get: () => (options.requestAuth ? { auth: options.requestAuth } : undefined) } as never,
    options.providerRevocations as never,
  );
  return {
    service, prisma, audit,
    hold: (row: ReturnType<typeof connector>) => { state.connector = row; return row; },
  };
}
type Harness = ReturnType<typeof makeService>;

const durableAuditActions = (audit: Harness['audit']) =>
  audit.recordEventDurably.mock.calls.map(([event]) => (event as { action: string }).action);

describe('creating a connector', () => {
  const identity = {
    provider: 'GOOGLE' as const, providerTenantId: ' Workspace-A ', providerMailboxId: ' Mailbox-123 ', canonicalEmail: ' Sales@Example.COM ',
  };

  it('makes the authenticated user the owner of a personal connector, whatever owner was requested', async () => {
    const { service, prisma } = makeService();
    prisma.emailConnector.create.mockImplementation(async ({ data }: { data: object }) => connector(data));

    await service.createConnector(actor(), { ...identity, ownership: 'PERSONAL', personalOwnerUserId: 'attacker-selected-user' });

    expect(prisma.emailConnector.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: TENANT, ownership: 'PERSONAL', personalOwnerUserId: OWNER_ID, authorizedByUserId: OWNER_ID }),
    });
  });

  it('stores a normalized identity: lower-case tenant and email, trimmed mailbox id, de-duplicated aliases', async () => {
    const { service, prisma } = makeService();
    prisma.emailConnector.create.mockImplementation(async ({ data }: { data: object }) => connector(data));

    await service.createConnector(actor(), {
      ...identity, ownership: 'PERSONAL', verifiedAliases: ['Alias@Example.com', 'alias@example.com ', 'sales@example.com'],
    });

    expect(prisma.emailConnector.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerTenantId: 'workspace-a', providerMailboxId: 'Mailbox-123', canonicalEmail: 'sales@example.com',
        verifiedAliases: ['alias@example.com'],
      }),
    });
  });

  it('leaves an organization connector without a personal owner and audits who connected it', async () => {
    const { service, prisma, audit } = makeService();
    prisma.emailConnector.create.mockImplementation(async ({ data }: { data: object }) => connector({ id: CONNECTOR_ID, ...data }));

    await service.createConnector(orgManager(), { ...identity, ownership: 'ORGANIZATION', personalOwnerUserId: OTHER_USER_ID });

    expect(prisma.emailConnector.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ownership: 'ORGANIZATION', personalOwnerUserId: null }),
    });
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.connector.created', entityId: CONNECTOR_ID, entityLabel: 'sales@example.com' }));
  });

  it.each([
    ['settings.manage is not enough for an organization connector', 'ORGANIZATION', ['settings.manage', 'email.connections.personal.manage']],
    ['a personal-connector manager cannot create an organization connector', 'ORGANIZATION', ['email.connections.personal.manage']],
    ['an organization manager cannot create a personal connector', 'PERSONAL', ['email.connections.organization.manage']],
  ] as const)('refuses: %s', async (_label, ownership, permissions) => {
    const { service, prisma } = makeService();

    await expect(service.createConnector(actor({ permissions: [...permissions] }), { ...identity, ownership }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an email without a domain', { canonicalEmail: 'not-an-email' }],
    ['an email with text in front of it', { canonicalEmail: 'junk sales@example.com' }],
    ['an email with text after it', { canonicalEmail: 'sales@example.com junk' }],
    ['a blank mailbox id', { providerMailboxId: '   ' }],
    ['a control character in the tenant id', { providerTenantId: 'bad\u0000tenant' }],
    ['an over-long mailbox id', { providerMailboxId: 'x'.repeat(513) }],
  ])('refuses %s', async (_label, invalid) => {
    const { service, prisma } = makeService();

    await expect(service.createConnector(actor(), { ...identity, ownership: 'PERSONAL', ...invalid }))
      .rejects.toMatchObject({ status: 400 });
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
  });

  it('accepts a mailbox id of exactly 512 characters', async () => {
    const { service, prisma } = makeService();
    prisma.emailConnector.create.mockImplementation(async ({ data }: { data: object }) => connector(data));

    await expect(service.createConnector(actor(), { ...identity, ownership: 'PERSONAL', providerMailboxId: 'x'.repeat(512) })).resolves.toBeDefined();
  });

  it('reports a mailbox that is already connected as a conflict', async () => {
    const { service, prisma } = makeService();
    const { Prisma } = jest.requireActual('@prisma/client');
    prisma.emailConnector.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' }));

    await expect(service.createConnector(actor(), { ...identity, ownership: 'PERSONAL' }))
      .rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_IDENTITY_EXISTS' } });
  });
});

describe('what a user may do with a connector', () => {
  it('requires both an organization grant and the base permission for the capability', async () => {
    const { service, hold } = makeService();
    hold(connector({ grants: [grant()] }));

    await expect(service.requireCapability(actor({ permissions: ['inbox.read'] }), CONNECTOR_ID, 'read'))
      .resolves.toMatchObject({ id: CONNECTOR_ID });
    await expect(service.requireCapability(actor({ permissions: ['email.send'] }), CONNECTOR_ID, 'read'))
      .rejects.toBeInstanceOf(ForbiddenException);
  });

  it('keeps a personal connector owner-only: another user cannot find it by id', async () => {
    const { service, hold } = makeService();
    hold(personalConnector({ personalOwnerUserId: 'another-user' }));

    await expect(service.requireCapability(actor(), CONNECTOR_ID, 'read')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('resolves a legacy alias only inside the actor organization and rechecks access', async () => {
    const { service, prisma } = makeService();
    const known = { tenantId: TENANT, aliasValue: 'legacy-gmail-id', connector: connector({ grants: [grant({ userId: null, roleCode: 'sales_manager' })] }) };
    prisma.emailConnectorAlias.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
      where.tenantId === known.tenantId && where.aliasValue === known.aliasValue ? known : null);

    await expect(service.resolveAlias(actor(), ' legacy-gmail-id ', 'read')).resolves.toMatchObject({ id: CONNECTOR_ID });
    await expect(service.resolveAlias(actor({ tenantId: 'tenant-b' }), 'legacy-gmail-id', 'read')).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.resolveAlias(actor({ permissions: [] }), 'legacy-gmail-id', 'read')).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('stages a trimmed legacy alias for an organization manager and reports a taken alias as a conflict', async () => {
    const { service, prisma, audit, hold } = makeService();
    hold(connector());
    prisma.emailConnectorAlias.create.mockImplementation(async ({ data }: { data: { aliasValue: string } }) => data);

    await service.stageAlias(orgManager(), CONNECTOR_ID, 'GMAIL_ID' as never, '  gmail:Legacy  ');

    expect(prisma.emailConnectorAlias.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: TENANT, connectorId: CONNECTOR_ID, aliasValue: 'gmail:Legacy' }),
    });
    expect(audit.recordEvent).toHaveBeenCalledWith(expect.objectContaining({ action: 'email.connector.alias_staged' }));

    const { Prisma } = jest.requireActual('@prisma/client');
    prisma.emailConnectorAlias.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' }));
    await expect(service.stageAlias(orgManager(), CONNECTOR_ID, 'GMAIL_ID' as never, 'gmail:legacy'))
      .rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_ALIAS_EXISTS' } });
    await expect(service.stageAlias(actor(), CONNECTOR_ID, 'GMAIL_ID' as never, 'x')).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('listing connectors with the actor\'s effective capabilities', () => {
  const OWNER_GRANT = { userId: null, roleCode: 'sales_manager', canRead: true, canSend: false, canManage: true };
  const orgRow = (overrides: Record<string, unknown> = {}, grants = [grant(OWNER_GRANT)]) => connector({ grants, ...overrides });

  it.each([
    ['read and manage from a role grant, no send without a send grant', orgRow(), actor(), { read: true, send: false, manage: true }],
    ['no read without the base inbox permission', orgRow(), actor({ permissions: ['email.send'] }), { read: false, send: false, manage: true }],
    ['send needs both a send grant and the send permission', orgRow({}, [grant({ ...OWNER_GRANT, canSend: true })]), actor({ permissions: ['inbox.read', 'email.send'] }), { read: true, send: true, manage: true }],
    ['no read from a send-only mailbox', orgRow({ oauthCapability: 'SEND_ONLY' }, [grant({ ...OWNER_GRANT, canSend: true })]), actor({ permissions: ['inbox.read', 'email.send'] }), { read: false, send: true, manage: true }],
    ['nothing operational once the mailbox is disconnected', orgRow({ lifecycle: 'DISCONNECTED' }, [grant({ ...OWNER_GRANT, canSend: true })]), actor({ permissions: ['inbox.read', 'email.send'] }), { read: false, send: false, manage: true }],
    ['a degraded mailbox still works', orgRow({ lifecycle: 'DEGRADED' }), actor(), { read: true, send: false, manage: true }],
    ['no read while reading is blocked', orgRow({ readHealth: 'BLOCKED' }), actor(), { read: false, send: false, manage: true }],
    ['no send while sending is blocked', orgRow({ sendHealth: 'BLOCKED' }, [grant({ ...OWNER_GRANT, canSend: true })]), actor({ permissions: ['inbox.read', 'email.send'] }), { read: true, send: false, manage: true }],
    ['an inactive grant gives nothing', orgRow({}, [grant({ ...OWNER_GRANT, isActive: false })]), actor(), { read: false, send: false, manage: false }],
    ['a grant to a role the user does not hold gives nothing', orgRow({}, [grant({ userId: null, roleCode: 'warehouse', canRead: true, canManage: true })]), actor(), { read: false, send: false, manage: false }],
    ['a grant for someone else gives nothing', orgRow({}, [grant({ userId: OTHER_USER_ID, roleCode: null })]), actor(), { read: false, send: false, manage: false }],
    ['the owner of a personal connector can read, send and manage it', personalConnector(), actor(), { read: true, send: true, manage: true }],
    ['another user\'s personal connector gives nothing', personalConnector({ personalOwnerUserId: OTHER_USER_ID }), actor(), { read: false, send: false, manage: false }],
    ['an organization manager manages without any grant', orgRow({}, []), orgManager({ permissions: ['email.connections.organization.manage'] }), { read: false, send: false, manage: true }],
  ])('reports %s', async (_label, row, user, expected) => {
    const { service, prisma } = makeService();
    prisma.emailConnector.findMany.mockResolvedValue([row]);

    const [listed] = await service.listConnectors(user);

    expect(listed!.effectiveCapabilities).toEqual(expected);
  });

  it('shows grant details only to organization managers', async () => {
    const { service, prisma } = makeService();
    prisma.emailConnector.findMany.mockResolvedValue([orgRow()]);

    const [forMember] = await service.listConnectors(actor());
    const [forManager] = await service.listConnectors(orgManager());

    expect(forMember).not.toHaveProperty('grants');
    expect(forManager!.grants).toHaveLength(1);
  });
});

describe('requesting mailbox history', () => {
  const manager = () => actor({ permissions: ['inbox.read', 'email.connections.organization.manage'] });

  it('queues history once for an explicit manager request and audits it', async () => {
    const { service, prisma, audit, hold } = makeService();
    hold(connector());

    await expect(service.requestHistorySync(manager(), CONNECTOR_ID)).resolves.toEqual({ requested: true, historySyncState: 'QUEUED' });

    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ historySyncState: 'QUEUED', historyRequestedByUserId: OWNER_ID }),
    }));
    expect(durableAuditActions(audit)).toEqual(['email.connector.history_requested']);
    expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it.each(['QUEUED', 'RUNNING', 'COMPLETED'])('does nothing more when history is already %s', async (state) => {
    const { service, prisma, audit, hold } = makeService();
    hold(connector({ historySyncState: state }));

    await expect(service.requestHistorySync(manager(), CONNECTOR_ID)).resolves.toEqual({ requested: false, historySyncState: state });

    expect(prisma.emailConnector.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
    expect(audit.rememberEvent).not.toHaveBeenCalled();
  });

  it('reports the other manager\'s state, without a second audit, when they queued history first', async () => {
    const { service, prisma, audit, hold } = makeService();
    const row = hold(connector());
    prisma.emailConnector.updateMany.mockImplementation(async () => {
      row.historySyncState = 'RUNNING';
      return { count: 0 };
    });

    await expect(service.requestHistorySync(manager(), CONNECTOR_ID)).resolves.toEqual({ requested: false, historySyncState: 'RUNNING' });
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it.each([
    ['a mailbox that is not active', { lifecycle: 'STAGED' }],
    ['a send-only mailbox', { oauthCapability: 'SEND_ONLY' }],
    ['a mailbox whose reading is blocked', { readHealth: 'BLOCKED' }],
  ])('refuses history for %s', async (_label, overrides) => {
    const { service, prisma, hold } = makeService();
    hold(connector(overrides));

    await expect(service.requestHistorySync(manager(), CONNECTOR_ID)).rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_READ_NOT_READY' } });
    expect(prisma.emailConnector.updateMany).not.toHaveBeenCalled();
  });

  it('requires the manage capability on the connector', async () => {
    const { service, hold } = makeService();
    hold(connector({ grants: [grant({ canManage: false })] }));

    await expect(service.requestHistorySync(actor({ permissions: ['inbox.read'] }), CONNECTOR_ID)).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('mailbox grants', () => {
  const input = (overrides: Record<string, unknown> = {}) =>
    ({ subject: { userId: OTHER_USER_ID }, canRead: true, canSend: false, canManage: false, ...overrides }) as Parameters<EmailConnectionService['setGrant']>[2];

  function setup() {
    const harness = makeService({ requestAuth: { source: 'session', sessionId: 'session-a', authorizationEpoch: 1 } });
    harness.hold(connector());
    harness.prisma.authUser.findFirst.mockResolvedValue(currentUserRecord());
    harness.prisma.emailConnectorGrant.findFirst.mockResolvedValue(null);
    harness.prisma.emailConnectorGrant.create.mockImplementation(async ({ data }: { data: object }) => ({ id: 'new-grant', version: 1, ...data }));
    return harness;
  }

  it('creates a new grant and audits it on the same transaction', async () => {
    const { service, prisma, audit } = setup();

    await service.setGrant(orgManager(), CONNECTOR_ID, input({ canSend: true }));

    expect(prisma.emailConnectorGrant.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: TENANT, connectorId: CONNECTOR_ID, userId: OTHER_USER_ID, canRead: true, canSend: true, grantedByUserId: OWNER_ID }),
    });
    expect(audit.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.connector.grant_changed' }), expect.any(String), prisma);
    expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an update with a stale version', { expectedVersion: 3 }, { id: 'grant-a', version: 4 }, { count: 1 }],
    ['an update without a version', {}, { id: 'grant-a', version: 4 }, { count: 1 }],
    ['an update that lost a race after the version check', { expectedVersion: 4 }, { id: 'grant-a', version: 4 }, { count: 0 }],
    ['a new grant that claims an existing version', { expectedVersion: 2 }, null, { count: 1 }],
  ])('rejects lost updates: %s', async (_label, versionInput, existing, written) => {
    const { service, prisma, audit } = setup();
    prisma.emailConnectorGrant.findFirst.mockResolvedValue(existing);
    prisma.emailConnectorGrant.updateMany.mockResolvedValue(written);

    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input(versionInput)))
      .rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_GRANT_VERSION_CONFLICT' } });
    expect(prisma.emailConnectorGrant.create).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('updates an existing grant when the caller holds the current version', async () => {
    const { service, prisma } = setup();
    prisma.emailConnectorGrant.findFirst
      .mockResolvedValueOnce({ id: 'grant-a', version: 4 })
      .mockResolvedValueOnce({ id: 'grant-a', version: 5, canRead: false, canManage: true });

    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input({ expectedVersion: 4, canRead: false, canManage: true })))
      .resolves.toMatchObject({ id: 'grant-a', version: 5 });

    expect(prisma.emailConnectorGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'grant-a', version: 4 }),
      data: expect.objectContaining({ canRead: false, canManage: true, version: { increment: 1 } }),
    }));
  });

  it('requires an active grant to carry at least one capability, but lets an empty one be switched off', async () => {
    const { service, prisma } = setup();

    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input({ canRead: false })))
      .rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_GRANT_EMPTY' } });
    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input({ canRead: false, isActive: false }))).resolves.toBeDefined();
    expect(prisma.emailConnectorGrant.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['both a user and a role', { userId: OTHER_USER_ID, roleCode: 'director' }],
    ['neither a user nor a role', {}],
  ])('requires a grant to target exactly one user or role, not %s', async (_label, subject) => {
    const { service, prisma } = setup();

    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input({ subject }))).rejects.toMatchObject({ status: 400 });
    expect(prisma.emailConnectorGrant.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown or inactive user', 'authUser'],
    ['an unknown role', 'authRole'],
  ] as const)('refuses a grant for %s', async (_label, table) => {
    const { service, prisma } = setup();
    // The actor's own authorization lookup must succeed; only the grant subject lookup fails.
    prisma.authUser.findFirst.mockResolvedValueOnce(currentUserRecord()).mockResolvedValue(null);
    prisma.authRole.findFirst.mockResolvedValue(null);

    const subject = table === 'authUser' ? { userId: OTHER_USER_ID } : { roleCode: 'no-such-role' };
    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input({ subject })))
      .rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_GRANT_SUBJECT_INVALID' } });
    expect(prisma.emailConnectorGrant.create).not.toHaveBeenCalled();
  });

  it('grants only on organization connectors', async () => {
    const { service, prisma, hold } = setup();
    hold(personalConnector());

    await expect(service.setGrant(orgManager(), CONNECTOR_ID, input())).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.emailConnectorGrant.create).not.toHaveBeenCalled();
  });
});

describe('a mutation re-checks the user\'s current authorization', () => {
  const operations: Record<string, (h: Harness) => Promise<unknown>> = {
    'granting mailbox access': (h) => h.service.setGrant(orgManager(), CONNECTOR_ID, { subject: { userId: OTHER_USER_ID }, canRead: true, canSend: false, canManage: false }),
    'disconnecting a mailbox': (h) => h.service.disconnectConnector(actor(), CONNECTOR_ID),
    'confirming provider revocation': (h) => h.service.acknowledgeProviderRevocation(actor(), CONNECTOR_ID),
  };
  const changes: Record<string, (h: Harness) => void> = {
    'the user was deactivated': (h) => h.prisma.authUser.findFirst.mockResolvedValue(currentUserRecord({ isActive: false })),
    'the account is not a person any more': (h) => h.prisma.authUser.findFirst.mockResolvedValue(currentUserRecord({ principalType: 'service' })),
    'the session authorization epoch moved on': (h) => h.prisma.authUser.findFirst.mockResolvedValue(currentUserRecord({ authorizationEpoch: 2 })),
    'the user row cannot be locked': (h) => h.prisma.$queryRaw.mockResolvedValue([]),
    'the user lost every role': (h) => h.prisma.authUser.findFirst.mockResolvedValue(currentUserRecord({ rolesJson: [] })),
    'the roles no longer carry the permission': (h) => h.prisma.authRole.findMany.mockResolvedValue([{ permissionsJson: ['inbox.read'] }]),
  };

  describe.each(Object.entries(operations))('%s', (_operation, run) => {
    it.each(Object.entries(changes))('is refused when %s', async (_change, apply) => {
      const harness = makeService({ requestAuth: { source: 'session', sessionId: 'session-a', authorizationEpoch: 1 } });
      harness.hold(personalConnector({ lifecycle: 'MANUAL_ACTION_REQUIRED' }));
      apply(harness);

      await expect(run(harness)).rejects.toBeInstanceOf(ForbiddenException);

      expect(harness.prisma.emailConnector.updateMany).not.toHaveBeenCalled();
      expect(harness.prisma.emailConnectorGrant.create).not.toHaveBeenCalled();
      expect(harness.prisma.emailConnectorCredential.updateMany).not.toHaveBeenCalled();
      expect(harness.audit.recordEventDurably).not.toHaveBeenCalled();
    });
  });

  it('is refused when the request belongs to a different user than the acting one', async () => {
    const harness = makeService({ requestAuth: { actorUserId: OTHER_USER_ID } });
    harness.hold(personalConnector());

    await expect(harness.service.disconnectConnector(actor(), CONNECTOR_ID)).rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.prisma.emailConnector.updateMany).not.toHaveBeenCalled();
  });
});

describe('disconnecting a connector', () => {
  it('needs the provider revoked by hand for a hosted mailbox, and finishes at once for IMAP', async () => {
    const hosted = makeService();
    hosted.hold(personalConnector({ provider: 'MICROSOFT' }));
    const imap = makeService();
    imap.hold(personalConnector({ provider: 'SMTP_IMAP' }));

    await expect(hosted.service.disconnectConnector(actor(), CONNECTOR_ID)).resolves.toEqual({
      disconnected: true, providerRevocationRequired: true, lifecycle: 'MANUAL_ACTION_REQUIRED',
    });
    await expect(imap.service.disconnectConnector(actor(), CONNECTOR_ID)).resolves.toEqual({
      disconnected: true, providerRevocationRequired: false, lifecycle: 'DISCONNECTED',
    });
    expect(durableAuditActions(hosted.audit)).toEqual(['email.connector.disconnected']);
    expect(hosted.audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('hands a Google mailbox to the revocation service and keeps its credentials until revoked', async () => {
    const providerRevocations = { prepareGoogleDisconnect: jest.fn().mockResolvedValue({ lifecycle: 'REVOCATION_PENDING', count: 1 }) };
    const { service, prisma, hold } = makeService({ providerRevocations });
    hold(personalConnector({ provider: 'GOOGLE' }));

    await expect(service.disconnectConnector(actor(), CONNECTOR_ID)).resolves.toMatchObject({
      disconnected: true, providerRevocationRequired: true, lifecycle: 'REVOCATION_PENDING',
    });
    expect(prisma.emailConnectorCredential.updateMany).not.toHaveBeenCalled();
  });

  it('does nothing and audits nothing for a mailbox that is already disconnected', async () => {
    const { service, prisma, audit, hold } = makeService();
    hold(personalConnector({ lifecycle: 'DISCONNECTED' }));

    await expect(service.disconnectConnector(actor(), CONNECTOR_ID)).resolves.toEqual({
      disconnected: false, providerRevocationRequired: true, lifecycle: 'DISCONNECTED',
    });
    expect(prisma.emailConnector.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();

    hold(personalConnector({ lifecycle: 'DISCONNECTED', provider: 'SMTP_IMAP' }));
    await expect(service.disconnectConnector(actor(), CONNECTOR_ID)).resolves.toMatchObject({ providerRevocationRequired: false });
  });

  it('does not reveal or disconnect another employee\'s personal connector', async () => {
    const { service, prisma, hold } = makeService();
    hold(personalConnector({ personalOwnerUserId: OTHER_USER_ID }));

    await expect(service.disconnectConnector(actor(), CONNECTOR_ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.emailConnector.updateMany).not.toHaveBeenCalled();
  });

  it('needs the organization permission to disconnect an organization connector', async () => {
    const { service, prisma, hold } = makeService();
    hold(connector());
    prisma.authRole.findMany.mockResolvedValue([{ permissionsJson: ['email.connections.personal.manage'] }]);

    await expect(service.disconnectConnector(actor(), CONNECTOR_ID)).rejects.toMatchObject({
      response: { code: 'EMAIL_CONNECTOR_PERMISSION_REQUIRED' },
    });
    expect(prisma.emailConnector.updateMany).not.toHaveBeenCalled();
  });

  it('reports a conflict, and audits nothing, when the connector changed since it was read', async () => {
    const { service, prisma, audit, hold } = makeService();
    hold(personalConnector());
    prisma.emailConnector.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.disconnectConnector(actor(), CONNECTOR_ID)).rejects.toBeInstanceOf(ConflictException);
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });
});

describe('acknowledging a manual provider revocation', () => {
  it('finishes the disconnect once the owner confirmed the provider access was revoked', async () => {
    const { service, audit, hold } = makeService();
    hold(personalConnector({ lifecycle: 'MANUAL_ACTION_REQUIRED' }));

    await expect(service.acknowledgeProviderRevocation(actor(), CONNECTOR_ID)).resolves.toEqual({ acknowledged: true, lifecycle: 'DISCONNECTED' });
    expect(durableAuditActions(audit)).toEqual(['email.connector.provider_revocation_acknowledged']);
    expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('is a no-op for an already disconnected mailbox and a conflict for any other state', async () => {
    const done = makeService();
    done.hold(personalConnector({ lifecycle: 'DISCONNECTED' }));
    const active = makeService();
    active.hold(personalConnector({ lifecycle: 'ACTIVE' }));

    await expect(done.service.acknowledgeProviderRevocation(actor(), CONNECTOR_ID)).resolves.toMatchObject({ acknowledged: false });
    expect(done.audit.recordEventDurably).not.toHaveBeenCalled();
    await expect(active.service.acknowledgeProviderRevocation(actor(), CONNECTOR_ID))
      .rejects.toMatchObject({ response: { code: 'EMAIL_CONNECTOR_REVOCATION_ACK_INVALID' } });
  });

  it('does not reveal another employee\'s personal connector', async () => {
    const { service, hold } = makeService();
    hold(personalConnector({ lifecycle: 'MANUAL_ACTION_REQUIRED', personalOwnerUserId: OTHER_USER_ID }));

    await expect(service.acknowledgeProviderRevocation(actor(), CONNECTOR_ID)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reports a conflict when the connector changed since it was read', async () => {
    const { service, prisma, hold } = makeService();
    hold(personalConnector({ lifecycle: 'MANUAL_ACTION_REQUIRED' }));
    prisma.emailConnector.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.acknowledgeProviderRevocation(actor(), CONNECTOR_ID)).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('offboarding an employee', () => {
  const usersManager = () => actor({ roles: ['user_admin'], permissions: ['users.manage'] });
  const mailboxAdmin = () => actor({ roles: ['system_admin'], permissions: ['users.manage', 'email.connections.organization.manage'] });

  it('reports how many personal connectors and grants were removed, and audits it', async () => {
    const { service, prisma, audit } = makeService();
    prisma.emailConnector.findMany.mockResolvedValue([{ id: CONNECTOR_ID, canonicalEmail: 'personal@example.com' }]);
    prisma.emailConnector.updateMany.mockResolvedValue({ count: 1 });
    prisma.emailConnectorGrant.updateMany.mockResolvedValue({ count: 2 });

    await expect(service.disableConnectionsForUser(mailboxAdmin(), OTHER_USER_ID)).resolves.toEqual({ personalConnectors: 1, revokedGrants: 2 });

    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.connector.user_offboarded', entityId: OTHER_USER_ID, detail: { personalConnectors: 1, revokedGrants: 2 } }));
  });

  it('keeps the public mailbox path privileged while the authorized user-lifecycle path needs only users.manage', async () => {
    const { service, prisma } = makeService();
    prisma.emailConnector.findMany.mockResolvedValue([]);
    prisma.emailConnector.updateMany.mockResolvedValue({ count: 0 });
    prisma.emailConnectorGrant.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.disableConnectionsForUser(usersManager(), OTHER_USER_ID)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.offboardAuthorizedUser(usersManager(), OTHER_USER_ID)).resolves.toEqual({ personalConnectors: 0, revokedGrants: 1 });
    await expect(service.offboardAuthorizedUser(actor(), OTHER_USER_ID)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('locks the employee before running the caller\'s security mutation', async () => {
    const { service, prisma } = makeService();
    const order: string[] = [];
    prisma.$queryRaw.mockImplementation(async () => { order.push('lock'); return [{ id: OTHER_USER_ID }]; });
    prisma.emailConnector.findMany.mockResolvedValue([]);
    prisma.emailConnector.updateMany.mockResolvedValue({ count: 0 });
    prisma.emailConnectorGrant.updateMany.mockResolvedValue({ count: 0 });

    await service.offboardAuthorizedUser(usersManager(), OTHER_USER_ID, async () => { order.push('mutation'); });

    expect(order).toEqual(['lock', 'mutation']);
  });

  it('reports an honest zero result, and still audits, when the connector registry is disabled', async () => {
    const { service, prisma, audit } = makeService();
    prisma.connectionEnabled = false;

    await expect(service.disableConnectionsForUser(mailboxAdmin(), OTHER_USER_ID)).resolves.toEqual({ personalConnectors: 0, revokedGrants: 0 });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'email.connector.user_offboarded', detail: { personalConnectors: 0, revokedGrants: 0 } }));
  });
});
