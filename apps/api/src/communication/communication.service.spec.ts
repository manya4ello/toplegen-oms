import type { AuthUser } from '../auth/auth.types';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CommunicationService } from './communication.service';

describe('CommunicationService tenant and audit boundaries', () => {
  const actor: AuthUser = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'tenant-1',
    login: 'approver@example.test',
    displayName: 'Approver',
    roles: ['director'],
    permissions: ['communication.approve', 'settings.manage'],
  };

  it('checks the tenant-scoped thread before approving a draft', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      connectionEnabled: true,
      salesIntakeThread: { findFirst: jest.fn().mockResolvedValue(null) },
      salesIntakeMessage: {
        updateMany,
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: '22222222-2222-4222-8222-222222222222',
          bodyText: 'approved body',
          revision: 1,
          state: 'approved',
          channel: 'email',
          riskLevel: 'normal',
          autonomyMode: 'approval_required',
          preparerType: 'ai_assistant',
          preparerLogin: 'communication-assistant',
          editorLogin: null,
          approverLogin: actor.login,
          approvedAt: new Date(),
          receivedAt: new Date(),
        }),
      },
    };
    const service = new CommunicationService(
      prisma as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      {} as never,
      {} as never,
      { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    );

    await expect(
      service.approveDraft(
        '33333333-3333-4333-8333-333333333333',
        '22222222-2222-4222-8222-222222222222',
        1,
        actor,
      ),
    ).rejects.toThrow('Inbox thread not found');
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('audits transport disablement without deleting communication history', async () => {
    const auditEvent = { id: 'audit-1' };
    const recordEventDurably = jest.fn().mockResolvedValue(auditEvent);
    const rememberEvent = jest.fn();
    const prisma = {
      connectionEnabled: true,
      communicationTransportBinding: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      $transaction: jest.fn(async (work: (tx: unknown) => unknown) => work(prisma)),
    };
    const service = new CommunicationService(
      prisma as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      {} as never,
      {} as never,
      { recordEventDurably, rememberEvent } as never,
    );

    await expect(
      service.disableTransport('44444444-4444-4444-8444-444444444444', actor),
    ).resolves.toEqual({ ok: true });
    expect(recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'communication.transport_disabled',
        actorUserId: actor.id,
      }),
      expect.any(String),
      prisma,
    );
    expect(rememberEvent).toHaveBeenCalledWith(auditEvent);
  });

  it.each([
    ['sms', 'normal', 'Unsupported communication channel'],
    ['email', 'critical', 'Unsupported communication risk level'],
  ])('rejects malformed draft policy input before touching persistence', async (channel, riskLevel, message) => {
    const create = jest.fn();
    const resolve = jest.fn();
    const service = new CommunicationService(
      {
        connectionEnabled: true,
        salesIntakeThread: { findFirst: jest.fn() },
        salesIntakeMessage: { create },
      } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      { resolve } as never,
      {} as never,
      { recordEvent: jest.fn() } as never,
    );

    const promise = service.createDraft(
      '33333333-3333-4333-8333-333333333333',
      {
        channel,
        bodyText: 'Draft body',
        riskLevel,
        source: 'human',
      } as never,
      actor,
    );

    await expect(promise).rejects.toBeInstanceOf(BadRequestException);
    await expect(promise).rejects.toThrow(message);
    expect(resolve).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('never lets a draft-only policy cross the external send boundary', async () => {
    const prepare = jest.fn();
    const service = new CommunicationService(
      {
        connectionEnabled: true,
        salesIntakeThread: {
          findFirst: jest.fn().mockResolvedValue({
            id: '33333333-3333-4333-8333-333333333333',
            tenantId: 'tenant-1',
            subject: 'Draft-only boundary',
            riskLevel: 'normal',
            transportBindings: [],
          }),
        },
        communicationDeliveryAttempt: { findUnique: jest.fn().mockResolvedValue(null) },
      } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      {
        resolve: jest.fn().mockResolvedValue({
          id: 'policy-1',
          autonomyMode: 'draft_only',
          source: 'configured',
        }),
      } as never,
      { prepare } as never,
      { recordEvent: jest.fn() } as never,
    );

    const promise = service.send(
      '33333333-3333-4333-8333-333333333333',
      { channel: 'email', text: 'Prepared only', recipient: 'buyer@example.test' },
      actor,
      'draft-only-send-1',
    );

    await expect(promise).rejects.toBeInstanceOf(ForbiddenException);
    await expect(promise).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'COMMUNICATION_POLICY_DRAFT_ONLY' }),
    });
    expect(prepare).not.toHaveBeenCalled();
  });
});
