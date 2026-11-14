import { InboxService } from './inbox.service';
import type { AuthUser } from '../auth/auth.types';
import type { InboxThreadRecord } from './inbox.seed';

const tenantId = '11111111-1111-4111-8111-111111111111';
const threadId = '22222222-2222-4222-8222-222222222222';
const taskId = '33333333-3333-4333-8333-333333333333';

function actor(id: string): AuthUser {
  return {
    id,
    tenantId,
    login: `${id}@example.test`,
    displayName: id,
    roles: [],
    permissions: ['inbox.read'],
  };
}

function sharedEmailThread(): InboxThreadRecord {
  return {
    thread: {
      id: threadId,
      sourceType: 'email',
      subject: 'Shared organization mailbox request',
      senderText: 'buyer@example.test',
      status: 'new',
      assignedUser: null,
      companyName: null,
      contactName: null,
      receivedAt: '2026-08-27T08:00:00.000Z',
      latestMessagePreview: 'Please quote',
      externalThreadRef: 'provider-thread',
      riskLevel: 'normal',
      suggestedCompanyName: null,
      intakeType: null,
      linkedEntityType: 'rfq',
      linkedEntityId: 'mutable-business-link',
      linkedEntityRef: 'RFQ-1',
    },
    ownerUserId: 'different-mailbox-owner',
    requesterCompanyId: null,
    requesterContactId: null,
    linkedRfqId: null,
    messages: [{
      id: '44444444-4444-4444-8444-444444444444',
      direction: 'incoming',
      senderText: 'buyer@example.test',
      bodyText: 'Please quote',
      receivedAt: '2026-08-27T08:00:00.000Z',
    }],
    availableCompanies: [],
  } as InboxThreadRecord;
}

describe('Inbox metrics for a shared organization mailbox', () => {
  it('keeps read state personal and derives action-required from durable capture control', async () => {
    const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const userB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const prisma = {
      connectionEnabled: true,
      inboxThreadRead: {
        findMany: jest.fn(async ({ where }: { where: { userId: string } }) =>
          where.userId === userA
            ? [{ threadId, readAt: new Date('2026-08-27T09:00:00.000Z') }]
            : [],
        ),
      },
      captureRecord: {
        findMany: jest.fn(async () => [{ controlledTaskId: taskId }]),
      },
      task: {
        count: jest.fn(async ({ where }: { where: { OR: Array<Record<string, string>> } }) =>
          where.OR.some((entry) => Object.values(entry).includes(userA)) ? 1 : 0,
        ),
      },
    };
    const service = new InboxService(
      {} as never,
      prisma as never,
      {} as never,
      { getTenantId: () => tenantId } as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        filterReadableThreadIds: jest.fn(async (_actor, ids: string[]) => new Set(ids)),
      } as never,
    );
    (service as unknown as { threadsByTenant: Map<string, Promise<InboxThreadRecord[]>> })
      .threadsByTenant.set(tenantId, Promise.resolve([sharedEmailThread()]));

    await expect(service.getThreadMetrics(actor(userA))).resolves.toEqual({
      unread: 0,
      untriaged: 1,
      actionRequired: 1,
    });
    await expect(service.getThreadMetrics(actor(userB))).resolves.toEqual({
      unread: 1,
      untriaged: 1,
      actionRequired: 0,
    });
    expect(prisma.captureRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId,
          primaryEntityType: 'inbox_thread',
          primaryEntityId: { in: [threadId] },
        }),
      }),
    );
  });

  it('uses durable persistedAt with Prisma receipts when delayed provider mail arrives', async () => {
    const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const thread = sharedEmailThread();
    thread.messages[0]!.receivedAt = '2026-08-27T07:00:00.000Z';
    thread.messages[0]!.persistedAt = '2026-08-27T10:00:00.000Z';
    const prisma = {
      connectionEnabled: true,
      inboxThreadRead: {
        findMany: jest.fn().mockResolvedValue([
          { threadId, readAt: new Date('2026-08-27T09:00:00.000Z') },
        ]),
      },
      captureRecord: { findMany: jest.fn().mockResolvedValue([]) },
      task: { count: jest.fn().mockResolvedValue(0) },
    };
    const service = new InboxService(
      {} as never,
      prisma as never,
      {} as never,
      { getTenantId: () => tenantId } as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        filterReadableThreadIds: jest.fn(async (_actor, ids: string[]) => new Set(ids)),
      } as never,
    );
    (service as unknown as { threadsByTenant: Map<string, Promise<InboxThreadRecord[]>> })
      .threadsByTenant.set(tenantId, Promise.resolve([thread]));

    await expect(service.getThreadMetrics(actor(userA))).resolves.toEqual({
      unread: 1,
      untriaged: 1,
      actionRequired: 0,
    });
  });
});
