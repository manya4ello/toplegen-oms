/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import {
  OutboundEmailGatewayError,
  type OutboundEmailIdentity,
} from '../email/outbound-email.types';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { SupplierInquiryDeliveryService } from './supplier-inquiry-delivery.service';

jest.setTimeout(120_000);

const describePostgres =
  process.env.U14_SUPPLIER_DELIVERY_PG_TESTS === 'true' &&
  process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('supplier inquiry delivery PostgreSQL contract', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u14-delivery-pg@example.test',
    displayName: 'U14 Delivery User',
    roles: ['purchaser'],
    permissions: [
      'purchase_order.read',
      'purchase_order.write',
      'companies.read',
      'email.send',
      'tasks.write',
    ],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const identity: OutboundEmailIdentity = {
    id: `gmail:${randomUUID()}`,
    provider: 'gmail',
    connectionId: randomUUID(),
    actorUserId: actor.id,
    ownership: 'personal',
    fromEmail: 'buyer@delta.test',
    displayName: 'Delta Buyer',
    version: '2026-07-12T00:00:00.000Z',
    fingerprint: 'a'.repeat(64),
    authorizationVersion: 'auth-v1',
    authorizationFingerprint: 'b'.repeat(64),
    ready: true,
    reason: null,
  };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;
  let tasks: TasksService;
  let service: SupplierInquiryDeliveryService;
  let gateway: {
    listIdentities: jest.Mock;
    resolveIdentity: jest.Mock;
    send: jest.Mock;
    findSentByMessageId: jest.Mock;
  };
  let connected = false;
  const send = jest.fn();

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Delta Delivery PG',
        slug: `u14-delivery-${tenantId}`,
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    tasks = new TasksService(prisma, tenantContext as never, audit, {
      cancelPendingForEntity: jest.fn().mockResolvedValue(undefined),
    } as never);
    gateway = {
      listIdentities: jest.fn().mockResolvedValue([identity]),
      resolveIdentity: jest.fn().mockResolvedValue(identity),
      send,
      findSentByMessageId: jest.fn().mockResolvedValue({
        status: 'unknown',
        providerMessageId: null,
      }),
    };
    service = new SupplierInquiryDeliveryService(
      prisma,
      tenantContext as never,
      gateway as never,
      tasks,
      audit,
      { reloadFromDb: jest.fn().mockResolvedValue(undefined) } as never,
    );
  });

  afterEach(() => send.mockReset());

  afterAll(async () => {
    try {
      if (!connected) return;
      await prisma.procSupplierInquiry.updateMany({
        where: { tenantId },
        data: { currentDeliveryId: null },
      });
      await prisma.procSupplierInquiryDeliveryOperation.deleteMany({
        where: { tenantId },
      });
      await prisma.procSupplierInquiryDeliveryAttempt.deleteMany({
        where: { tenantId },
      });
      await prisma.procSupplierInquiryDelivery.deleteMany({
        where: { tenantId },
      });
      await prisma.task.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.salesRfq.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      if (connected) await prisma.$disconnect();
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
    }
  });

  async function fixture() {
    const suffix = randomUUID();
    const supplierId = randomUUID();
    const rfqId = randomUUID();
    const groupId = randomUUID();
    const inquiryId = randomUUID();
    const channelId = randomUUID();
    await prisma.crmCompany.create({
      data: {
        id: supplierId,
        tenantId,
        legalName: `Supplier ${suffix}`,
        displayName: `Supplier ${suffix}`,
        communicationLanguage: 'en',
        roles: { create: { roleType: 'supplier' } },
        channels: {
          create: {
            id: channelId,
            tenantId,
            platform: 'email',
            externalId: `rfq-${suffix}@supplier.test`,
            label: 'Supplier RFQ',
            capabilities: ['supplier_inquiry'],
          },
        },
      },
    });
    await prisma.salesRfq.create({
      data: {
        id: rfqId,
        tenantId,
        rfqNo: `RFQ-${suffix}`,
        requesterCompanyName: 'Customer',
        responsibleUserName: actor.displayName,
        status: 'qualified',
        receivedAt: new Date(),
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: groupId,
        tenantId,
        label: `Demand ${suffix}`,
        deadlineAt: new Date('2026-08-01T00:00:00.000Z'),
        sourceRfqId: rfqId,
      },
    });
    await prisma.procSupplierInquiry.create({
      data: {
        id: inquiryId,
        tenantId,
        inquiryNo: `INQ-${suffix}`,
        status: 'draft',
        supplierCompanyId: supplierId,
        supplierCompanyName: `Supplier ${suffix}`,
        sourceRfqId: rfqId,
        demandGroupId: groupId,
        linkedOrderNo: `RFQ-${suffix}`,
        responsibleUser: actor.displayName,
        requestedAt: new Date(),
        linesCount: 2,
        lines: {
          create: [1, 2].map((lineNo) => ({
            tenantId,
            lineNo,
            requestedText: `Requested item ${lineNo}`,
            quantity: lineNo * 5,
            uom: 'pcs',
            supplierProductCode: `SUP-${lineNo}`,
          })),
        },
      },
    });
    const inquiry = await prisma.procSupplierInquiry.findUniqueOrThrow({
      where: { id: inquiryId },
    });
    return {
      inquiryId,
      channelId,
      expectedVersion: inquiry.updatedAt.toISOString(),
      body: {
        expectedVersion: inquiry.updatedAt.toISOString(),
        recipientCandidateId: `channel:${channelId}`,
        senderIdentityId: identity.id,
        language: 'en' as const,
        note: 'Please quote all lines.',
      },
    };
  }

  function acceptedEvidence(command: { rfcMessageId: string }) {
    return {
      provider: 'gmail' as const,
      identityId: identity.id,
      fromEmail: identity.fromEmail,
      rfcMessageId: command.rfcMessageId,
      providerMessageId: `gmail-${randomUUID()}`,
      acceptedAt: new Date().toISOString(),
    };
  }

  it('sends once, replays exactly, and atomically creates waiting Task + audit', async () => {
    const f = await fixture();
    send.mockImplementation(async (command) => acceptedEvidence(command));
    const first = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'same-key',
    );
    const replay = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'same-key',
    );
    expect(first.status).toBe('sent');
    expect(replay).toMatchObject({
      deliveryId: first.deliveryId,
      replayed: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    const [inquiry, deliveryCount, attemptCount, tasksFound, auditCount] =
      await Promise.all([
        prisma.procSupplierInquiry.findUniqueOrThrow({
          where: { id: f.inquiryId },
        }),
        prisma.procSupplierInquiryDelivery.count({
          where: { supplierInquiryId: f.inquiryId },
        }),
        prisma.procSupplierInquiryDeliveryAttempt.count({
          where: { delivery: { supplierInquiryId: f.inquiryId } },
        }),
        prisma.task.findMany({
          where: { tenantId, sourceType: 'email', sourceId: f.inquiryId },
        }),
        prisma.authAuditEvent.count({
          where: { tenantId, entityId: f.inquiryId },
        }),
      ]);
    expect(inquiry).toMatchObject({ status: 'sent', deliveryState: 'sent' });
    expect(deliveryCount).toBe(1);
    expect(attemptCount).toBe(1);
    expect(tasksFound).toHaveLength(1);
    expect(tasksFound[0]).toMatchObject({
      status: 'waiting',
      waitingPartyType: 'supplier',
      processKey: 'procurement_supplier_inquiry',
    });
    expect(auditCount).toBeGreaterThanOrEqual(1);
  });

  it('serializes different keys so only one provider call starts', async () => {
    const f = await fixture();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    send.mockImplementation(async (command) => {
      await gate;
      return acceptedEvidence(command);
    });
    const leader = service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'leader-key',
    );
    while (send.mock.calls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await expect(
      service.createDelivery(f.inquiryId, f.body, actor, 'loser-key'),
    ).rejects.toBeInstanceOf(ConflictException);
    release();
    await leader;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps transport exceptions unknown, replays without resend, and requires resolution before retry', async () => {
    const f = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_TIMEOUT',
        'SMTP result unknown',
      ),
    );
    const unknown = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'unknown-key',
    );
    expect(unknown.status).toBe('outcome_unknown');
    const replay = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'unknown-key',
    );
    expect(replay).toMatchObject({
      deliveryId: unknown.deliveryId,
      status: 'outcome_unknown',
      replayed: true,
    });
    expect(send).toHaveBeenCalledTimes(1);
    const resolved = await service.resolveUnknown(
      unknown.deliveryId,
      {
        decision: 'confirmed_not_delivered',
        evidenceNote: 'Supplier confirmed no message was received.',
      },
      actor,
      'resolve-key',
    );
    expect(resolved.status).toBe('confirmed_not_delivered');
    const context = await service.getContext(f.inquiryId, actor, 'en');
    send.mockImplementation(async (command) => acceptedEvidence(command));
    await expect(
      service.createDelivery(
        f.inquiryId,
        { ...f.body, expectedVersion: context.inquiry.updatedAt },
        actor,
        'retry-without-lineage',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DELIVERY_RETRY_LINEAGE_REQUIRED',
      }),
    });
    expect(send).toHaveBeenCalledTimes(1);
    const retried = await service.createDelivery(
      f.inquiryId,
      {
        ...f.body,
        expectedVersion: context.inquiry.updatedAt,
        retryOfDeliveryId: unknown.deliveryId,
        confirmDuplicateRisk: true,
      },
      actor,
      'retry-key',
    );
    expect(retried.status).toBe('sent');
    expect(send).toHaveBeenCalledTimes(2);
    expect(
      await prisma.procSupplierInquiryDelivery.count({
        where: { supplierInquiryId: f.inquiryId },
      }),
    ).toBe(2);
    expect(
      await prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: f.inquiryId },
      }),
    ).toBe(1);
  });

  it('rolls back a failed sent finalizer, publishes no phantom audit, and recovers without a second provider call', async () => {
    const f = await fixture();
    send.mockImplementation(async (command) => acceptedEvidence(command));
    let failOnce = true;
    const failingAudit = {
      recordEventDurably: jest.fn(async (...args) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('durable delivery audit unavailable');
        }
        return audit.recordEventDurably(
          ...(args as Parameters<AuditService['recordEventDurably']>),
        );
      }),
      rememberEvent: jest.fn((event) => audit.rememberEvent(event)),
    };
    const failingService = new SupplierInquiryDeliveryService(
      prisma,
      tenantContext as never,
      gateway as never,
      tasks,
      failingAudit as never,
      { reloadFromDb: jest.fn().mockResolvedValue(undefined) } as never,
    );
    await expect(
      failingService.createDelivery(
        f.inquiryId,
        f.body,
        actor,
        'audit-fail-key',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DELIVERY_OUTCOME_UNKNOWN' }),
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(failingAudit.rememberEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'procurement.supplier_inquiry_sent' }),
    );
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: f.inquiryId,
          action: 'procurement.supplier_inquiry_sent',
        },
      }),
    ).toBe(0);
    const afterFailure = await prisma.procSupplierInquiry.findUniqueOrThrow({
      where: { id: f.inquiryId },
      include: { currentDelivery: true },
    });
    expect(afterFailure).toMatchObject({
      status: 'draft',
      deliveryState: 'outcome_unknown',
      currentDelivery: { status: 'outcome_unknown' },
    });
    const recovered = await service.resolveUnknown(
      afterFailure.currentDeliveryId!,
      {
        decision: 'confirmed_delivered',
        evidenceNote:
          'Provider accepted the stable Message-ID before finalizer rollback.',
      },
      actor,
      'audit-recovery-key',
    );
    expect(recovered).toMatchObject({
      status: 'confirmed_delivered',
      inquiryStatus: 'sent',
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      await prisma.task.count({
        where: { tenantId, sourceType: 'email', sourceId: f.inquiryId },
      }),
    ).toBe(1);
  });

  it('serializes concurrent human resolution so one decision owns Task, audit and active-slot release', async () => {
    const f = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'SMTP_TIMEOUT',
        'SMTP result unknown',
      ),
    );
    const unknown = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'resolution-race-send',
    );
    const decisions = await Promise.allSettled([
      service.resolveUnknown(
        unknown.deliveryId,
        {
          decision: 'confirmed_not_delivered',
          evidenceNote: 'Supplier mailbox administrator confirmed no receipt.',
        },
        actor,
        'resolution-race-a',
      ),
      service.resolveUnknown(
        unknown.deliveryId,
        {
          decision: 'confirmed_not_delivered',
          evidenceNote: 'Supplier mailbox administrator confirmed no receipt.',
        },
        actor,
        'resolution-race-b',
      ),
    ]);
    expect(
      decisions.filter((item) => item.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(decisions.filter((item) => item.status === 'rejected')).toHaveLength(
      1,
    );
    const delivery = await prisma.procSupplierInquiryDelivery.findUniqueOrThrow(
      {
        where: { id: unknown.deliveryId },
      },
    );
    expect(delivery).toMatchObject({
      status: 'confirmed_not_delivered',
      activeSlot: null,
    });
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: f.inquiryId,
          action: 'procurement.supplier_inquiry_delivery_resolved',
        },
      }),
    ).toBe(1);
    expect(
      await prisma.procSupplierInquiryDeliveryOperation.count({
        where: {
          tenantId,
          supplierInquiryId: f.inquiryId,
          kind: 'resolve',
          status: 'completed',
        },
      }),
    ).toBe(1);
  });

  it('does not leave waiting work when a supplier response wins the provider/finalizer race', async () => {
    const f = await fixture();
    send.mockImplementation(async (command) => {
      await prisma.procSupplierInquiry.update({
        where: { id: f.inquiryId },
        data: { status: 'answered' },
      });
      return acceptedEvidence(command);
    });
    const result = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'answered-race-key',
    );
    expect(result).toMatchObject({ status: 'sent', inquiryStatus: 'answered' });
    const task = await prisma.task.findFirstOrThrow({
      where: { tenantId, sourceType: 'email', sourceId: f.inquiryId },
    });
    expect(task.status).toBe('done');
  });

  it('uses reviewed response as resolution authority before human unknown resolution', async () => {
    const f = await fixture();
    send.mockRejectedValueOnce(
      new OutboundEmailGatewayError('outcome_unknown', 'TIMEOUT', 'Unknown'),
    );
    const unknown = await service.createDelivery(
      f.inquiryId,
      f.body,
      actor,
      'reviewed-resolution-send',
    );
    await prisma.procSupplierInquiry.update({
      where: { id: f.inquiryId },
      data: { status: 'answered' },
    });
    const before = await prisma.authAuditEvent.count({
      where: {
        tenantId,
        entityId: f.inquiryId,
        action: 'procurement.supplier_inquiry_delivery_resolved',
      },
    });
    await expect(
      service.resolveUnknown(
        unknown.deliveryId,
        {
          decision: 'confirmed_not_delivered',
          evidenceNote: 'Contradictory claim.',
        },
        actor,
        'reviewed-resolution-reject',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DELIVERY_RESOLUTION_CONTRADICTS_RESPONSE',
      }),
    });
    expect(
      await prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: f.inquiryId,
          action: 'procurement.supplier_inquiry_delivery_resolved',
        },
      }),
    ).toBe(before);
    expect(
      await prisma.procSupplierInquiryDelivery.findUniqueOrThrow({
        where: { id: unknown.deliveryId },
      }),
    ).toMatchObject({ status: 'outcome_unknown', activeSlot: 'initial' });
    const delivered = await service.resolveUnknown(
      unknown.deliveryId,
      {
        decision: 'confirmed_delivered',
        evidenceNote: 'Reviewed supplier response proves delivery.',
      },
      actor,
      'reviewed-resolution-delivered',
    );
    expect(delivered.inquiryStatus).toBe('answered');
    expect(
      await prisma.task.findFirstOrThrow({
        where: { tenantId, sourceType: 'email', sourceId: f.inquiryId },
      }),
    ).toMatchObject({ status: 'done' });
  });
});
