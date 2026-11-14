import { AuditService } from './audit.service';

describe('AuditService durable events', () => {
  const input = {
    actorUserId: '10000000-0000-0000-0000-000000000001',
    actorLogin: 'sales@example.com',
    action: 'rfq.created_from_reviewed_thread',
    entityType: 'rfq',
    entityId: '20000000-0000-0000-0000-000000000001',
    entityLabel: 'RFQ-2026-0001',
    detail: { threadId: '30000000-0000-0000-0000-000000000001' },
  };
  const eventId = '40000000-0000-0000-0000-000000000001';

  function harness(upsert: jest.Mock) {
    const prisma = {
      connectionEnabled: true,
      authAuditEvent: { upsert },
    };
    const service = new AuditService(
      prisma as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { get: jest.fn().mockReturnValue(undefined) } as never,
    );
    return { service, prisma };
  }

  it('persists ordinary audit events with the tenant captured on the event', async () => {
    const create = jest.fn().mockResolvedValue({});
    const prisma = {
      connectionEnabled: true,
      authAuditEvent: { create },
    };
    const service = new AuditService(
      prisma as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { get: jest.fn().mockReturnValue(undefined) } as never,
    );

    await service.recordEvent(input);

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ tenantId: 'tenant-1' }),
    });
  });

  it('records the session auth source without exposing session security material', async () => {
    const create = jest.fn().mockResolvedValue({});
    const prisma = {
      connectionEnabled: true,
      authAuditEvent: { create },
    };
    const service = new AuditService(
      prisma as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      {
        get: jest.fn().mockReturnValue({
          requestId: 'request-1',
          auth: {
            source: 'session',
            sessionId: 'secret-session-id',
            authorizationEpoch: 7,
          },
        }),
      } as never,
    );

    await service.recordEvent(input);

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        detailJson: {
          ...input.detail,
          requestId: 'request-1',
          authSource: 'session',
        },
      }),
    });
  });

  it('upserts a stable event id through the caller transaction', async () => {
    const createdAt = new Date('2026-07-12T12:00:00.000Z');
    const upsert = jest.fn().mockResolvedValue({
      id: eventId,
      tenantId: 'tenant-1',
      actorUserId: input.actorUserId,
      actorLogin: input.actorLogin,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      detailJson: input.detail,
      createdAt,
    });
    const { service, prisma } = harness(upsert);

    const event = await service.recordEventDurably(
      input,
      eventId,
      prisma as never,
    );

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: eventId },
        create: expect.objectContaining({ id: eventId, tenantId: 'tenant-1' }),
      }),
    );
    expect(event).toMatchObject({ id: eventId, action: input.action });
  });

  it('propagates persistence failure instead of returning a memory-only event', async () => {
    const failure = new Error('audit database unavailable');
    const { service, prisma } = harness(jest.fn().mockRejectedValue(failure));

    await expect(
      service.recordEventDurably(input, eventId, prisma as never),
    ).rejects.toBe(failure);
  });
});
