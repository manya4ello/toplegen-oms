import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { InboxCleanupService } from './inbox-cleanup.service';

const manager = {
  id: 'user-1', tenantId: 'tenant-1', login: 'manager', displayName: 'Manager',
  roles: ['system_admin'], permissions: ['inbox.read', 'inbox.write', 'tasks.oversee'],
} as AuthUser;

describe('InboxCleanupService', () => {
  it('previews deterministic candidates and excludes protected work', async () => {
    const now = new Date('2026-08-15T09:00:00.000Z');
    const threads = [
      {
        id: '11111111-1111-4111-8111-111111111111', tenantId: 'tenant-1', status: 'new',
        subject: 'Delivery Status Notification (Failure)', senderText: 'mailer-daemon@example.com',
        linkedEntityType: null, updatedAt: now, createdAt: now,
        messages: [{ senderText: 'mailer-daemon@example.com', parsedJson: {
          machineFacts: { recipients: { to: [], cc: [] }, reportType: 'delivery-status', references: [] },
        } }],
      },
      {
        id: '22222222-2222-4222-8222-222222222222', tenantId: 'tenant-1', status: 'new',
        subject: 'Classifier failed', senderText: 'customer@example.com',
        linkedEntityType: 'rfq', updatedAt: now, createdAt: now,
        messages: [{ senderText: 'customer@example.com', parsedJson: {} }],
      },
    ];
    const prisma = {
      connectionEnabled: true,
      salesIntakeThread: { findMany: jest.fn(async () => threads) },
      captureRecord: { findMany: jest.fn(async () => [{
        id: 'capture-2', primaryEntityId: threads[1].id, classificationStatus: 'failed',
        ambiguityJson: { failureCause: 'provider_error' },
        disposition: 'controlled_new', version: 1, controlledTaskId: null, controlledTask: null,
      }]) },
      $transaction: jest.fn(async (fn) => fn({
        inboxCleanupRun: { create: jest.fn(async ({ data }) => ({ id: 'run-1', ...data })) },
        inboxCleanupItem: { createMany: jest.fn(async () => ({ count: 2 })) },
      })),
    };
    const policy = {
      classify: jest.fn(({ machineFacts }) => machineFacts?.reportType === 'delivery-status'
        ? { kind: 'machine_notification', reasonCode: 'delivery_status_notification', correlationReferences: [] }
        : { kind: 'ordinary' }),
    };
    const service = new InboxCleanupService(
      prisma as never, { getTenantId: () => 'tenant-1' } as never,
      policy as never, {} as never,
    );

    const result = await service.preview({}, manager);

    expect(result.eligibleCount).toBe(1);
    expect(result.excludedCount).toBe(1);
    expect(result.samples).toEqual(expect.arrayContaining([
      expect.objectContaining({ reasonCode: 'delivery_status_notification', status: 'eligible' }),
      expect.objectContaining({ reasonCode: 'historical_classifier_failure', exclusionReason: 'thread_business_linked' }),
    ]));
  });

  it('requires tasks.oversee for preview', async () => {
    const service = new InboxCleanupService(
      { connectionEnabled: true } as never, { getTenantId: () => 'tenant-1' } as never,
      {} as never, {} as never,
    );
    await expect(service.preview({}, { ...manager, permissions: ['inbox.write'] })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.preview({}, { ...manager, permissions: ['tasks.oversee'] })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects malformed cleanup input before querying Prisma', async () => {
    const prisma = { connectionEnabled: true, salesIntakeThread: { findMany: jest.fn() } };
    const service = new InboxCleanupService(
      prisma as never, { getTenantId: () => 'tenant-1' } as never,
      {} as never, {} as never,
    );

    await expect(service.preview({ limit: '50' } as never, manager)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.apply('run-1', { previewToken: 42 } as never, manager)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.salesIntakeThread.findMany).not.toHaveBeenCalled();
  });

  it('counts only eligible pending items as remaining during apply', async () => {
    const prisma = {
      connectionEnabled: true,
      inboxCleanupRun: {
        findFirst: jest.fn(async () => ({
          id: 'run-1', tenantId: 'tenant-1', createdByUserId: manager.id,
          previewTokenHash: '3c469e9d6c5875d37a43f353d4f88e61fcf812c66eee3457465a40b0da4153e0',
          previewExpiresAt: new Date('2099-01-01T00:00:00.000Z'), status: 'previewed', lastCursor: null,
        })),
        update: jest.fn(async () => ({})),
      },
      inboxCleanupItem: {
        findMany: jest.fn(async () => [{
          id: 'item-1', threadId: 'thread-1', reasonCode: 'delivery_status_notification',
          previewVersion: new Date('2026-08-15T09:00:00.000Z'),
        }]),
        update: jest.fn(async () => ({})),
        groupBy: jest.fn(async () => [
          { applyStatus: 'applied', _count: { _all: 1 } },
          { applyStatus: 'pending', _count: { _all: 3 } },
        ]),
        count: jest.fn(async () => 0),
      },
    };
    const outcomes = { setOutcome: jest.fn(async () => ({ status: 'archived' })) };
    const service = new InboxCleanupService(
      prisma as never,
      { getTenantId: () => 'tenant-1' } as never,
      {} as never,
      outcomes as never,
    );

    const result = await service.apply('run-1', { previewToken: 'token' }, manager);

    expect(prisma.inboxCleanupItem.count).toHaveBeenCalledWith({
      where: {
        tenantId: 'tenant-1', runId: 'run-1', previewStatus: 'eligible', applyStatus: 'pending',
      },
    });
    expect(result.remainingCount).toBe(0);
    expect(result.nextCursor).toBeNull();
  });
});
