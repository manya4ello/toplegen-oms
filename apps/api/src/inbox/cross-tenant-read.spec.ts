/**
 * InboxService: what one tenant and one user can see of the inbox.
 *
 * Threads are loaded per tenant from the database (here a small stand-in that
 * filters rows by the tenant the service asks for), and read state is kept per
 * tenant and user.
 */
import { NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { InboxService } from './inbox.service';

const USER_A = '0000000a-0000-4000-8000-000000000001';
const USER_B = '0000000b-0000-4000-8000-000000000002';

function messageRow(
  overrides: {
    id?: string;
    direction?: 'incoming' | 'outgoing';
    receivedAt?: string;
    persistedAt?: string;
  } = {},
) {
  const receivedAt = overrides.receivedAt ?? '2026-08-27T07:00:00.000Z';
  return {
    id: overrides.id ?? 'msg-1',
    direction: overrides.direction ?? 'incoming',
    senderText: 'sender@x.com',
    bodyText: 'hello',
    receivedAt: new Date(receivedAt),
    persistedAt: new Date(overrides.persistedAt ?? receivedAt),
    parsedJson: null,
    channelId: null,
  };
}

function threadRow(
  id: string,
  options: { status?: string; messages?: ReturnType<typeof messageRow>[] } = {},
) {
  return {
    id,
    piiRevision: 0,
    sourceType: 'email',
    subject: `Thread ${id}`,
    senderText: 'sender@x.com',
    status: options.status ?? 'new',
    assignedUserName: null,
    company: null,
    contact: null,
    companyId: null,
    contactId: null,
    linkedRfqId: null,
    ownerUserId: null,
    createdAt: new Date('2026-08-27T06:00:00.000Z'),
    updatedAt: new Date('2026-08-27T06:00:00.000Z'),
    latestMessagePreview: 'hello',
    messages: options.messages ?? [messageRow()],
  };
}

function user(id: string, tenantId: string): AuthUser {
  return {
    id,
    tenantId,
    login: `${id}@example.com`,
    displayName: id,
    roles: [],
    permissions: ['inbox.read'],
  };
}

function makeInbox(initial: Record<string, ReturnType<typeof threadRow>[]>) {
  const threadsByTenant = { ...initial };
  const receipts: Array<{
    tenantId: string;
    threadId: string;
    userId: string;
    readAt: Date;
  }> = [];
  let currentTenant = 'tenant-a';
  const prisma = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
    salesIntakeThread: {
      findMany: jest.fn(async ({ where }: { where: { tenantId: string } }) =>
        structuredClone(threadsByTenant[where.tenantId] ?? []),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    attachment: { findMany: jest.fn().mockResolvedValue([]) },
    captureRecord: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    inboxThreadRead: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: {
            tenantId: string;
            userId: string;
            threadId: { in: string[] };
          };
        }) =>
          receipts.filter(
            (r) =>
              r.tenantId === where.tenantId &&
              r.userId === where.userId &&
              where.threadId.in.includes(r.threadId),
          ),
      ),
    },
    // The read receipt upsert: values are tenant, thread, user, watermark.
    $executeRaw: jest.fn(async (query: { values: unknown[] }) => {
      const [tenantId, threadId, userId, readAt] = query.values as [
        string,
        string,
        string,
        Date,
      ];
      receipts.push({ tenantId, threadId, userId, readAt });
      return 1;
    }),
  };
  const service = new InboxService(
    {} as never,
    prisma as never,
    { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    { getTenantId: () => currentTenant } as never,
    { classify: jest.fn().mockResolvedValue({}) } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      filterReadableThreadIds: jest.fn(
        async (_actor: unknown, ids: string[]) => new Set(ids),
      ),
      requireThreadCapabilities: jest.fn().mockResolvedValue(undefined),
    } as never,
  );
  return {
    service,
    prisma,
    receipts,
    asTenant: (tenantId: string) => {
      currentTenant = tenantId;
    },
    /** New mail was stored: the committed state changes and the cache is dropped. */
    storeThreads: (tenantId: string, rows: ReturnType<typeof threadRow>[]) => {
      threadsByTenant[tenantId] = rows;
      service.invalidateCommittedThreadCache('any');
    },
  };
}

describe('inbox tenant isolation', () => {
  it("does not show one tenant's threads to another tenant", async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });

    inbox.asTenant('tenant-b');
    await expect(
      inbox.service.listThreads(user(USER_A, 'tenant-b')),
    ).resolves.toEqual([]);

    inbox.asTenant('tenant-a');
    const own = await inbox.service.listThreads(user(USER_A, 'tenant-a'));
    expect(own.map((t) => t.id)).toEqual(['th-a']);
  });

  it("refuses to open another tenant's thread", async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });

    inbox.asTenant('tenant-b');
    await expect(
      inbox.service.getThreadWorkspace('th-a', user(USER_A, 'tenant-b')),
    ).rejects.toThrow(NotFoundException);

    inbox.asTenant('tenant-a');
    const workspace = await inbox.service.getThreadWorkspace(
      'th-a',
      user(USER_A, 'tenant-a'),
    );
    expect(workspace.thread.id).toBe('th-a');
  });

  it("refuses to change another tenant's thread", async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });

    inbox.asTenant('tenant-b');
    await expect(inbox.service.convertToRfq('th-a', 'rfq-1')).rejects.toThrow(
      NotFoundException,
    );
    expect(inbox.prisma.salesIntakeThread.updateMany).not.toHaveBeenCalled();
  });

  it('gives each tenant its own copy of the demo threads when running without a database', async () => {
    let tenant = 'tenant-a';
    const service = new InboxService(
      {} as never,
      { connectionEnabled: false } as never,
      {} as never,
      { getTenantId: () => tenant } as never,
      {} as never,
    );
    const actor = user(USER_A, 'tenant-a');
    const [first] = await service.listThreads(actor);

    await service.convertToRfq(first!.id, 'rfq-1');

    tenant = 'tenant-b';
    const sameThreadForB = (await service.listThreads(actor)).find(
      (t) => t.id === first!.id,
    );
    expect(sameThreadForB?.status).toBe(first!.status);
  });
});

describe('inbox read state without a database', () => {
  it('remembers in memory that the user opened a thread', async () => {
    const service = new InboxService(
      {} as never,
      { connectionEnabled: false } as never,
      {} as never,
      { getTenantId: () => 'tenant-a' } as never,
      {} as never,
    );
    const actor = user(USER_A, 'tenant-a');
    const [first] = await service.listThreads(actor);
    expect(first!.isUnread).toBe(true);

    await service.getThreadWorkspace(first!.id, actor);

    const after = (await service.listThreads(actor)).find(
      (t) => t.id === first!.id,
    );
    expect(after?.isUnread).toBe(false);
  });
});

describe('inbox loading', () => {
  it('loads a cold tenant once however many requests arrive together', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });
    const actor = user(USER_A, 'tenant-a');

    await Promise.all([
      inbox.service.listThreads(actor),
      inbox.service.listThreads(actor),
    ]);

    expect(inbox.prisma.salesIntakeThread.findMany).toHaveBeenCalledTimes(1);
  });

  it('retries after a failed load instead of keeping the failure', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });
    const actor = user(USER_A, 'tenant-a');
    inbox.prisma.salesIntakeThread.findMany.mockRejectedValueOnce(
      new Error('db down'),
    );

    await expect(inbox.service.listThreads(actor)).rejects.toThrow('db down');

    await expect(inbox.service.listThreads(actor)).resolves.toHaveLength(1);
  });

  it('shows newly stored mail after the committed state changes', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-1')] });
    const actor = user(USER_A, 'tenant-a');
    await inbox.service.listThreads(actor);

    inbox.storeThreads('tenant-a', [threadRow('th-1'), threadRow('th-2')]);

    const ids = (await inbox.service.listThreads(actor)).map((t) => t.id);
    expect(ids).toEqual(['th-1', 'th-2']);
  });
});

describe('inbox read state', () => {
  const actorA = user(USER_A, 'tenant-a');
  const actorB = user(USER_B, 'tenant-a');
  const isUnread = async (
    inbox: ReturnType<typeof makeInbox>,
    actor: AuthUser,
  ) => (await inbox.service.listThreads(actor))[0]?.isUnread;

  it('starts unread and becomes read once the thread is opened', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });
    await expect(isUnread(inbox, actorA)).resolves.toBe(true);

    const workspace = await inbox.service.getThreadWorkspace('th-a', actorA);

    expect(workspace.thread.isUnread).toBe(false);
    await expect(isUnread(inbox, actorA)).resolves.toBe(false);
  });

  it('is personal: one user opening a thread does not mark it read for another', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });

    await inbox.service.getThreadWorkspace('th-a', actorA);

    await expect(isUnread(inbox, actorB)).resolves.toBe(true);
  });

  it('keeps unread and untriaged as separate counts', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });
    await expect(inbox.service.getThreadMetrics(actorA)).resolves.toEqual({
      unread: 1,
      untriaged: 1,
      actionRequired: 0,
    });

    await inbox.service.getThreadWorkspace('th-a', actorA);

    await expect(inbox.service.getThreadMetrics(actorA)).resolves.toEqual({
      unread: 0,
      untriaged: 1,
      actionRequired: 0,
    });
  });

  it('turns unread again when a later inbound message arrives', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });
    await inbox.service.getThreadWorkspace('th-a', actorA);

    inbox.storeThreads('tenant-a', [
      threadRow('th-a', {
        messages: [
          messageRow({ id: 'msg-1' }),
          messageRow({ id: 'msg-2', receivedAt: '2026-08-27T08:00:00.000Z' }),
        ],
      }),
    ]);

    await expect(isUnread(inbox, actorA)).resolves.toBe(true);
  });

  it('does not turn unread for the reply the user sent', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });
    await inbox.service.getThreadWorkspace('th-a', actorA);

    inbox.storeThreads('tenant-a', [
      threadRow('th-a', {
        messages: [
          messageRow({ id: 'msg-1' }),
          messageRow({
            id: 'msg-2',
            direction: 'outgoing',
            receivedAt: '2026-08-27T08:00:00.000Z',
          }),
        ],
      }),
    ]);

    await expect(isUnread(inbox, actorA)).resolves.toBe(false);
  });

  it('turns unread for mail stored after the read even when the provider time is older', async () => {
    const inbox = makeInbox({
      'tenant-a': [
        threadRow('th-a', {
          messages: [
            messageRow({
              receivedAt: '2026-08-27T07:00:00.000Z',
              persistedAt: '2026-08-27T07:01:00.000Z',
            }),
          ],
        }),
      ],
    });
    await inbox.service.getThreadWorkspace('th-a', actorA);

    inbox.storeThreads('tenant-a', [
      threadRow('th-a', {
        messages: [
          messageRow({
            receivedAt: '2026-08-27T07:00:00.000Z',
            persistedAt: '2026-08-27T07:01:00.000Z',
          }),
          messageRow({
            id: 'msg-delayed',
            receivedAt: '2026-08-27T06:00:00.000Z',
            persistedAt: '2026-08-27T09:00:00.000Z',
          }),
        ],
      }),
    ]);

    await expect(isUnread(inbox, actorA)).resolves.toBe(true);
  });

  it('keeps mail stored while the workspace was loading unread, and does not show it in that workspace', async () => {
    const inbox = makeInbox({
      'tenant-a': [
        threadRow('th-a', {
          messages: [
            messageRow({
              id: 'msg-visible',
              receivedAt: '2026-08-27T07:00:00.000Z',
              persistedAt: '2026-08-27T08:00:00.000Z',
            }),
          ],
        }),
      ],
    });
    // Mail is stored after the thread's messages were read but before the
    // read receipt is written; the attachment lookup is where that can happen.
    inbox.prisma.attachment.findMany.mockImplementationOnce(async () => {
      inbox.storeThreads('tenant-a', [
        threadRow('th-a', {
          messages: [
            messageRow({
              id: 'msg-visible',
              receivedAt: '2026-08-27T07:00:00.000Z',
              persistedAt: '2026-08-27T08:00:00.000Z',
            }),
            messageRow({
              id: 'msg-raced',
              receivedAt: '2026-08-27T06:00:00.000Z',
              persistedAt: '2026-08-27T09:00:00.000Z',
            }),
          ],
        }),
      ]);
      return [];
    });

    const workspace = await inbox.service.getThreadWorkspace('th-a', actorA);

    expect(workspace.messages.map((m) => m.id)).toEqual(['msg-visible']);
    await expect(isUnread(inbox, actorA)).resolves.toBe(true);
  });

  it('records what the user saw, not the time of reading', async () => {
    const inbox = makeInbox({
      'tenant-a': [
        threadRow('th-a', {
          messages: [
            messageRow({
              receivedAt: '2026-08-27T07:00:00.000Z',
              persistedAt: '2026-08-27T08:00:00.000Z',
            }),
          ],
        }),
      ],
    });

    await inbox.service.getThreadWorkspace('th-a', actorA);

    expect(inbox.receipts).toEqual([
      {
        tenantId: 'tenant-a',
        threadId: 'th-a',
        userId: USER_A,
        readAt: new Date('2026-08-27T08:00:00.000Z'),
      },
    ]);
  });

  // The receipt is one upsert; "never move the watermark backwards" and "one
  // row per tenant, thread and user" are properties of its SQL. No PostgreSQL
  // spec covers inbox_thread_reads, so the statement is checked here.
  it('saves the read receipt as a monotonic upsert keyed by tenant, thread and user', async () => {
    const inbox = makeInbox({ 'tenant-a': [threadRow('th-a')] });

    await inbox.service.getThreadWorkspace('th-a', actorA);

    const query = inbox.prisma.$executeRaw.mock.calls[0]![0] as unknown as {
      strings: string[];
    };
    const sql = query.strings.join('?');
    expect(sql).toContain(
      'ON CONFLICT ("tenantId", "threadId", "userId") DO UPDATE',
    );
    expect(sql).toContain(
      'GREATEST("inbox_thread_reads"."readAt", EXCLUDED."readAt")',
    );
  });
});
