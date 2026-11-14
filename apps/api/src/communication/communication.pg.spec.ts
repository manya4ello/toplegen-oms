import { randomUUID } from 'node:crypto';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { CommunicationPolicyService } from './communication-policy.service';
import { CommunicationService } from './communication.service';
import {
  CommunicationTransportError,
  type CommunicationTransportGateway,
} from './communication-transport.gateway';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U7_COMMUNICATION_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('operational communication PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const threadId = randomUUID();
  const entityId = randomUUID();
  const salesActor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u7.sales@example.test',
    displayName: 'U7 Sales',
    roles: ['sales_manager'],
    permissions: ['communication.send'],
  };
  const approver: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u7.approver@example.test',
    displayName: 'U7 Approver',
    roles: ['director'],
    permissions: ['communication.approve', 'settings.manage'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let service: CommunicationService;
  let connected = false;
  const prepare = jest.fn();
  const send = jest.fn();

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'U7 Communication PG',
        slug: `u7-communication-${randomUUID()}`,
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.createMany({
      data: [salesActor, approver].map((actor) => ({
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      })),
    });
    await prisma.salesIntakeThread.create({
      data: {
        id: threadId,
        tenantId,
        sourceType: 'email',
        externalThreadRef: 'customer@example.test',
        subject: 'U7 linked communication',
        senderText: 'Customer',
        latestMessagePreview: 'Need an update',
        riskLevel: 'normal',
        linkedEntityType: 'rfq',
        linkedEntityId: entityId,
        linkedEntityRef: 'RFQ-U7-1',
        status: 'open',
        transportBindings: {
          create: {
            id: randomUUID(),
            channel: 'email',
            connectorId: 'email-connection',
            externalThreadRef: 'customer@example.test',
            label: 'Customer email',
          },
        },
      },
    });
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    const policies = new CommunicationPolicyService(
      prisma,
      tenantContext as never,
      audit,
    );
    await policies.upsert({
      roleCode: 'sales_manager',
      channel: 'email',
      action: 'reply',
      riskLevel: 'normal',
      autonomyMode: 'approval_required',
    }, approver);
    await policies.upsert({
      roleCode: 'sales_manager',
      channel: 'telegram',
      action: 'reply',
      riskLevel: 'normal',
      autonomyMode: 'autonomous',
    }, approver);
    service = new CommunicationService(
      prisma,
      tenantContext as never,
      policies,
      { prepare, send } as unknown as CommunicationTransportGateway,
      audit,
    );
  });

  beforeEach(() => {
    prepare.mockReset().mockImplementation(async (input: { channel: string; recipient: string }) => ({
      channel: input.channel,
      connectorId: `${input.channel}-connection`,
      recipient: input.recipient,
      senderIdentityId: `${input.channel}:identity:v1`,
    }));
    send.mockReset().mockResolvedValue({
      provider: 'test-provider',
      connectorId: 'email-connection',
      senderIdentityId: 'email:identity:v1',
      providerMessageId: 'provider-message-1',
      acceptedAt: new Date().toISOString(),
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.communicationPolicy.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.salesIntakeThread.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
  });

  it('preserves exact authorship, operational links and idempotency through approval and send', async () => {
    const draft = await service.createDraft(
      threadId,
      {
        channel: 'email',
        bodyText: 'Prepared supplier clarification',
        riskLevel: 'normal',
        source: 'ai_assistant',
      },
      salesActor,
    );
    expect(draft).toEqual(
      expect.objectContaining({ state: 'approval_required', preparerType: 'ai_assistant' }),
    );
    const edited = await service.updateDraft(
      threadId,
      draft.id,
      draft.revision,
      'Prepared and human-edited supplier clarification',
      salesActor,
    );
    expect(edited).toEqual(
      expect.objectContaining({
        state: 'approval_required',
        revision: draft.revision + 1,
        editorLogin: salesActor.login,
      }),
    );
    await service.approveDraft(threadId, draft.id, edited.revision, approver);

    const request = {
      channel: 'email' as const,
      text: edited.bodyText,
      senderIdentityId: 'email:identity:v1',
      draftId: draft.id,
      expectedDraftRevision: edited.revision,
    };
    const first = await service.send(threadId, request, salesActor, 'u7-approved-send-1');
    expect(first).toEqual(expect.objectContaining({ state: 'sent', replayed: false }));
    const replay = await service.send(threadId, request, salesActor, 'u7-approved-send-1');
    expect(replay).toEqual(expect.objectContaining({ state: 'sent', replayed: true }));
    expect(send).toHaveBeenCalledTimes(1);

    const [message, attempts, links, auditEvents] = await Promise.all([
      prisma.salesIntakeMessage.findUniqueOrThrow({ where: { id: draft.id } }),
      prisma.communicationDeliveryAttempt.findMany({ where: { tenantId, threadId } }),
      prisma.communicationMessageLink.findMany({ where: { tenantId, threadId } }),
      prisma.authAuditEvent.findMany({
        where: { tenantId, entityType: 'inbox_thread', entityId: threadId },
        select: { action: true },
      }),
    ]);
    expect(message).toEqual(
      expect.objectContaining({
        direction: 'outgoing',
        state: 'sent',
        preparerType: 'ai_assistant',
        preparerLogin: 'communication-assistant',
        approverLogin: approver.login,
        editorLogin: salesActor.login,
        senderLogin: salesActor.login,
        providerMessageId: 'provider-message-1',
        bodyText: edited.bodyText,
      }),
    );
    expect(attempts).toHaveLength(1);
    expect(links).toEqual([
      expect.objectContaining({
        entityType: 'rfq',
        entityId,
        role: 'thread_context',
      }),
    ]);
    expect(auditEvents.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        'communication.draft_prepared',
        'communication.draft_edited',
        'communication.draft_approved',
        'communication.sent',
      ]),
    );
  });

  it('keeps a before-submission failure retryable without duplicating the draft', async () => {
    const draft = await service.createDraft(
      threadId,
      {
        channel: 'telegram',
        bodyText: 'Retryable prepared message',
        riskLevel: 'normal',
        source: 'human',
      },
      salesActor,
    );
    prepare.mockRejectedValueOnce(
      new CommunicationTransportError(
        'before_submission',
        'TEST_IDENTITY_UNAVAILABLE',
        'Identity unavailable before submission',
      ),
    );
    await expect(
      service.send(
        threadId,
        {
          channel: 'telegram',
          text: draft.bodyText,
          recipient: '123456',
          draftId: draft.id,
          expectedDraftRevision: draft.revision,
        },
        salesActor,
        'u7-before-submission-1',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const failedDraft = await prisma.salesIntakeMessage.findUniqueOrThrow({
      where: { id: draft.id },
    });
    expect(failedDraft).toEqual(
      expect.objectContaining({ direction: 'draft', state: 'failed_before_send', revision: 2 }),
    );
    await expect(
      service.send(
        threadId,
        {
          channel: 'telegram',
          text: draft.bodyText,
          recipient: '123456',
          draftId: draft.id,
          expectedDraftRevision: failedDraft.revision,
        },
        salesActor,
        'u7-before-submission-2',
      ),
    ).resolves.toEqual(expect.objectContaining({ state: 'sent' }));
    expect(await prisma.salesIntakeMessage.count({ where: { id: draft.id } })).toBe(1);
  });

  it('does not resend an outcome-unknown delivery and preserves history after transport replacement', async () => {
    send.mockRejectedValueOnce(
      new CommunicationTransportError(
        'outcome_unknown',
        'TEST_PROVIDER_TIMEOUT',
        'Provider outcome is unknown',
      ),
    );
    const request = {
      channel: 'telegram' as const,
      text: 'Telegram operational update',
      recipient: '123456',
    };
    await expect(
      service.send(threadId, request, salesActor, 'u7-telegram-unknown-1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      service.send(threadId, request, salesActor, 'u7-telegram-unknown-1'),
    ).resolves.toEqual(expect.objectContaining({ state: 'outcome_unknown', replayed: true }));
    expect(send).toHaveBeenCalledTimes(1);

    const stateBeforeDisable = await service.getThreadState(threadId);
    const emailBinding = stateBeforeDisable.transports.find(
      (transport) => transport.channel === 'email',
    );
    expect(emailBinding).toBeDefined();
    await service.disableTransport(emailBinding!.id, approver);
    const stateAfterDisable = await service.getThreadState(threadId);
    expect(stateAfterDisable.transports).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: 'email', isActive: false }),
        expect.objectContaining({ channel: 'telegram', isActive: true }),
      ]),
    );
    expect(await prisma.salesIntakeMessage.count({ where: { threadId } })).toBeGreaterThanOrEqual(3);
  });

  it('turns entity-level email compose into one linked, idempotent approval draft', async () => {
    const composeEntityId = randomUUID();
    const request = {
      recipient: 'operations@example.test',
      subject: 'Order status update',
      text: 'Prepared operational status update',
      senderIdentityId: 'email:identity:v1',
      entityType: 'sales_order',
      entityId: composeEntityId,
      entityRef: 'SO-U7-1',
    };

    const first = await service.composeOperationalEmail(
      request,
      salesActor,
      'u7-operational-compose-1',
    );
    const replay = await service.composeOperationalEmail(
      request,
      salesActor,
      'u7-operational-compose-1',
    );

    expect(first).toEqual(
      expect.objectContaining({ state: 'approval_required', replayed: false }),
    );
    expect(replay).toEqual(
      expect.objectContaining({
        threadId: first.threadId,
        messageId: first.messageId,
        state: 'approval_required',
        replayed: true,
      }),
    );
    expect(
      await prisma.salesIntakeMessage.count({ where: { id: first.messageId } }),
    ).toBe(1);
    expect(
      await prisma.salesIntakeThread.findUniqueOrThrow({ where: { id: first.threadId } }),
    ).toEqual(
      expect.objectContaining({
        linkedEntityType: 'sales_order',
        linkedEntityId: composeEntityId,
        linkedEntityRef: 'SO-U7-1',
        externalThreadRef: 'operations@example.test',
      }),
    );
    await expect(
      service.composeOperationalEmail(
        { ...request, text: 'Conflicting request body' },
        salesActor,
        'u7-operational-compose-1',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('creates an unlinked standalone email thread and replays it by idempotency key', async () => {
    const request = {
      recipient: 'customer@example.test',
      subject: 'Standalone customer update',
      text: 'Prepared without an RFQ or order link',
      senderIdentityId: 'email:identity:v1',
    };

    const first = await service.composeOperationalEmail(
      request,
      salesActor,
      'u7-standalone-compose-1',
    );
    const replay = await service.composeOperationalEmail(
      request,
      salesActor,
      'u7-standalone-compose-1',
    );

    expect(first).toEqual(
      expect.objectContaining({ state: 'approval_required', replayed: false }),
    );
    expect(replay).toEqual(
      expect.objectContaining({
        threadId: first.threadId,
        messageId: first.messageId,
        replayed: true,
      }),
    );
    expect(
      await prisma.salesIntakeThread.findUniqueOrThrow({ where: { id: first.threadId } }),
    ).toEqual(
      expect.objectContaining({
        sourceType: 'operational_email',
        externalThreadRef: 'customer@example.test',
        linkedEntityType: null,
        linkedEntityId: null,
        linkedEntityRef: null,
      }),
    );
  });

  it('rolls back a draft when its durable audit record cannot be written', async () => {
    const before = await prisma.salesIntakeMessage.count({ where: { threadId } });
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION u7_reject_draft_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW."action" = 'communication.draft_prepared' THEN
          RAISE EXCEPTION 'u7 forced audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER u7_reject_draft_audit_trigger
      BEFORE INSERT ON "auth_audit_events"
      FOR EACH ROW EXECUTE FUNCTION u7_reject_draft_audit()
    `);

    try {
      await expect(
        service.createDraft(
          threadId,
          {
            channel: 'email',
            bodyText: 'This draft must not survive without audit',
            riskLevel: 'normal',
            source: 'human',
          },
          salesActor,
        ),
      ).rejects.toThrow('u7 forced audit failure');
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER IF EXISTS u7_reject_draft_audit_trigger ON "auth_audit_events"',
      );
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS u7_reject_draft_audit()');
    }

    await expect(
      prisma.salesIntakeMessage.count({ where: { threadId } }),
    ).resolves.toBe(before);
  });
});
