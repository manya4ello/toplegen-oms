/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-redundant-type-constituents, @typescript-eslint/only-throw-error */
import { InboxService } from './inbox.service';
import type { IncomingMessengerMessage } from '../messenger/messenger.interface';
import type { AuthUser } from '../auth/auth.types';
import { InboxMachineMessagePolicyService } from './inbox-machine-message-policy.service';

const inboxActor = {
  id: 'owner-1',
  tenantId: 'tenant-a',
  permissions: ['inbox.read'],
  roles: [],
} as unknown as AuthUser;

const telegramMessage: IncomingMessengerMessage = {
  platform: 'telegram',
  connectorId: 'connector-1',
  channelId: '42',
  externalUpdateId: '1001',
  externalMessageId: '77',
  externalSenderId: '42',
  senderName: 'Ada',
  text: 'Need a quote',
  contentType: 'text',
  isCommand: false,
  receivedAt: '2026-07-11T12:00:00.000Z',
};

function captureItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'capture-1',
    externalRef: '1001',
    primaryEntityType: null,
    primaryEntityId: null,
    controlledTaskId: null,
    disposition: null,
    classificationStatus: 'pending',
    ...overrides,
  } as never;
}

function createHarness(
  options: {
    receiveResult?: Record<string, unknown>;
    persistError?: Error;
    linkedExistingThreadId?: string;
    emailAttachmentResult?: {
      stored: number;
      failed: number;
      replayed: number;
      pending: number;
    };
    outboundMessageId?: string;
  } = {},
) {
  const order: string[] = [];
  const receiveCapture =
    (options.receiveResult?.capture as
      | ReturnType<typeof captureItem>
      | undefined) ?? captureItem();
  const prisma = {
    connectionEnabled: true,
    salesIntakeThread: {
      create: options.persistError
        ? jest.fn(async () => {
            order.push('persist');
            throw options.persistError;
          })
        : jest.fn(async () => {
            order.push('persist');
            return {};
          }),
      findFirst: jest.fn().mockImplementation(async () => {
        const existingId =
          receiveCapture.primaryEntityType === 'inbox_thread' &&
          receiveCapture.primaryEntityId
            ? receiveCapture.primaryEntityId
            : options.linkedExistingThreadId;
        return existingId
          ? { id: existingId, subject: 'Existing thread' }
          : null;
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    salesIntakeMessage: {
      findMany: jest.fn().mockResolvedValue([{ id: 'message-existing' }]),
      findFirst: jest.fn().mockImplementation(async (args?: unknown) => {
        const where = (args as { where?: { direction?: string } })?.where;
        return where?.direction === 'outgoing' && options.outboundMessageId
          ? { id: options.outboundMessageId }
          : null;
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    communicationMessageLink: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    attachment: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    captureRecord: {
      findFirst: jest.fn().mockResolvedValue({
        primaryEntityType: receiveCapture.primaryEntityType,
        primaryEntityId: receiveCapture.primaryEntityId,
        disposition: receiveCapture.disposition,
      }),
    },
    inboxThreadRead: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  Object.assign(prisma, {
    $transaction: jest.fn(async (fn: (tx: typeof prisma) => unknown) =>
      fn(prisma),
    ),
  });
  const capture = {
    receive: jest.fn(async () => {
      order.push('reserve');
      return (
        options.receiveResult ?? {
          capture: captureItem(),
          reserved: true,
          duplicate: false,
          requiresProcessing: true,
        }
      );
    }),
    linkOperational: jest.fn(async () => {
      order.push('link');
      return captureItem({ primaryEntityType: 'inbox_thread' });
    }),
    ensureControlled: jest.fn(async () => {
      order.push('control');
      return captureItem({
        controlledTaskId: 'task-1',
        disposition: 'controlled_new',
      });
    }),
    classify: jest.fn(async () => {
      order.push('classify');
      return captureItem({ classificationStatus: 'succeeded' });
    }),
    resumeDeferredEmailHistory: jest.fn(async () => {
      order.push('resume-history');
      return captureItem({ classificationStatus: 'pending' });
    }),
    markVisibleFailure: jest.fn().mockResolvedValue(captureItem()),
    markReservedVisibleFailure: jest.fn().mockResolvedValue(
      captureItem({
        controlledTaskId: 'task-1',
        disposition: 'clarification_visible',
      }),
    ),
  };
  const classifier = {
    classify: jest.fn().mockResolvedValue({
      status: 'classified',
      intakeType: 'rfq',
      suggestedCompanyName: null,
      urgency: 'normal',
      failureCause: null,
    }),
  };
  const emailAttachments = {
    ingest: jest.fn(async () => {
      order.push('attachments');
      return (
        options.emailAttachmentResult ?? {
          stored: 1,
          failed: 0,
          replayed: 0,
          pending: 0,
        }
      );
    }),
  };
  const sse = { emitInboxNew: jest.fn() };
  const service = new InboxService(
    {} as never,
    prisma as never,
    { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
    { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    classifier as never,
    capture as never,
    undefined,
    sse as never,
    emailAttachments as never,
    undefined,
    {
      filterReadableThreadIds: jest
        .fn()
        .mockImplementation((_actor, ids: string[]) =>
          Promise.resolve(new Set(ids)),
        ),
    } as never,
    new InboxMachineMessagePolicyService(),
  );
  (
    service as unknown as { threadsByTenant: Map<string, Promise<unknown[]>> }
  ).threadsByTenant.set('tenant-1', Promise.resolve([]));
  return { service, prisma, capture, emailAttachments, order, sse };
}

describe('Inbox capture integration', () => {
  it('reserves durably before creating and controlling a Telegram inbox thread', async () => {
    const { service, capture, order } = createHarness();

    await service.createFromMessenger(telegramMessage);

    expect(order).toEqual([
      'reserve',
      'persist',
      'link',
      'classify',
      'control',
    ]);
    expect(capture.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'messenger',
        sourceChannel: 'telegram:connector-1',
        deduplicationKey: 'connector-1:1001',
        externalRef: '1001',
      }),
      expect.objectContaining({ actorType: 'system' }),
    );
  });

  it('stores provider media evidence and links the explicit review task to the durable message', async () => {
    const { service, prisma, capture } = createHarness();
    const mediaMessage = {
      ...telegramMessage,
      externalUpdateId: '1002',
      externalMessageId: '78',
      text: '[Telegram voice message]',
      contentType: 'voice' as const,
      contentMetadata: {
        fileId: 'voice-1',
        fileUniqueId: 'voice-u',
        mimeType: 'audio/ogg',
        fileSize: 3210,
        durationSeconds: 14,
      },
    };

    await service.createFromMessenger(mediaMessage);

    const createData = prisma.salesIntakeThread.create.mock.calls[0]?.[0]?.data;
    expect(createData.messages.create[0]).toEqual(
      expect.objectContaining({
        parsedJson: {
          messengerSource: expect.objectContaining({
            connectorId: 'connector-1',
            externalUpdateId: '1002',
            externalMessageId: '78',
            contentType: 'voice',
            contentMetadata: expect.objectContaining({ fileId: 'voice-1' }),
          }),
        },
      }),
    );
    expect(capture.markVisibleFailure).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({
        reason: expect.stringContaining('voice'),
      }),
      expect.any(Object),
      expect.objectContaining({ durableSourceId: expect.any(String) }),
    );
  });

  it('returns the existing inbox thread for a controlled duplicate', async () => {
    const { service, prisma, capture } = createHarness({
      receiveResult: {
        capture: captureItem({
          disposition: 'controlled_new',
          classificationStatus: 'succeeded',
          controlledTaskId: 'task-1',
          primaryEntityType: 'inbox_thread',
          primaryEntityId: 'thread-existing',
        }),
        reserved: false,
        duplicate: true,
        requiresProcessing: false,
      },
    });

    await expect(service.createFromMessenger(telegramMessage)).resolves.toEqual(
      {
        threadId: 'thread-existing',
      },
    );
    expect(prisma.salesIntakeThread.create).not.toHaveBeenCalled();
    expect(capture.ensureControlled).not.toHaveBeenCalled();
  });

  it('propagates thread persistence failure and does not expose or control a ghost', async () => {
    const failure = new Error('database unavailable');
    const { service, capture } = createHarness({ persistError: failure });

    await expect(service.createFromMessenger(telegramMessage)).rejects.toBe(
      failure,
    );
    expect(capture.linkOperational).not.toHaveBeenCalled();
    expect(capture.ensureControlled).not.toHaveBeenCalled();
  });

  it('uses provider and connector identity in email capture deduplication', async () => {
    const { service, capture } = createHarness();

    await service.createThreadFromEmail(
      {
        gmailMessageId: '<message-1@example.com>',
        provider: 'imap',
        providerMessageId: '<message-1@example.com>',
        connectorId: 'smtp-imap:user-1',
        fromEmail: 'buyer@example.com',
        fromName: 'Buyer',
        subject: 'Quote request',
        bodyText: 'Please quote widgets',
        receivedAt: '2026-07-11T12:00:00.000Z',
      },
      'user-1',
    );

    expect(capture.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'email',
        sourceChannel: 'imap:smtp-imap:user-1',
        deduplicationKey: 'smtp-imap:user-1:<message-1@example.com>',
      }),
      expect.any(Object),
    );
  });

  it('archives a delivery notification locally without calling AI or creating a task', async () => {
    const outboundMessageId = '11111111-1111-4111-8111-111111111111';
    const { service, prisma, capture, order } = createHarness({
      outboundMessageId,
    });

    await service.createThreadFromEmail(
      {
        provider: 'gmail',
        providerMessageId: 'delivery-failure-1',
        connectorId: 'gmail-connection-1',
        fromEmail: 'mailer-daemon@googlemail.com',
        fromName: 'Mail Delivery Subsystem',
        subject: 'Delivery Status Notification (Failure)',
        bodyText: 'Message not delivered.',
        receivedAt: '2026-07-11T12:00:00.000Z',
        machineFacts: {
          recipients: { to: ['store@example.com'], cc: [] },
          autoSubmitted: 'auto-replied',
          contentType: 'multipart/report; report-type=delivery-status',
          reportType: 'delivery-status',
          inReplyTo: `<communication-${outboundMessageId}@northwind.toplegen.com>`,
          references: [],
        },
      },
      'user-1',
    );

    expect(order).toEqual(['reserve', 'persist', 'link', 'attachments', 'classify']);
    expect(capture.classify).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({
        actionability: 'non_actionable',
        status: 'not_required',
        intentCode: 'delivery_status_notification',
      }),
      expect.any(Object),
    );
    expect(capture.ensureControlled).not.toHaveBeenCalled();
    expect(prisma.salesIntakeThread.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'archived', intakeType: 'other' },
      }),
    );
    expect(prisma.communicationMessageLink.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        entityType: 'communication_message',
        entityId: outboundMessageId,
        role: 'delivery_failure',
      }),
    });
    await expect(service.listThreads(inboxActor)).resolves.toEqual([]);
  });

  it('resumes one legacy deferred capture only when history replay reaches it', async () => {
    const deferred = captureItem({
      primaryEntityType: 'inbox_thread',
      primaryEntityId: 'thread-existing',
      classificationStatus: 'deferred',
      disposition: 'history_deferred',
      controlledTaskId: 'task-old',
    });
    const { service, capture, order } = createHarness({
      receiveResult: {
        capture: deferred,
        reserved: false,
        duplicate: true,
        requiresProcessing: false,
      },
      linkedExistingThreadId: 'thread-existing',
    });

    await service.createThreadFromEmail({
      provider: 'gmail',
      providerMessageId: 'old-message-1',
      connectorId: 'gmail-connection-1',
      fromEmail: 'supplier@example.test',
      fromName: 'Supplier',
      subject: 'Old quote request',
      bodyText: 'Please quote old request',
      receivedAt: '2026-06-01T12:00:00.000Z',
    });

    expect(capture.resumeDeferredEmailHistory).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ actorType: 'system' }),
    );
    expect(order.indexOf('resume-history')).toBeLessThan(
      order.indexOf('classify'),
    );
  });

  it('keeps an emoji intact when the inbound preview reaches its limit', async () => {
    const { service, prisma } = createHarness();
    const bodyText = `${'x'.repeat(199)}😀tail`;

    await service.createThreadFromEmail(
      {
        provider: 'gmail',
        providerMessageId: 'gmail-api-unicode-boundary',
        connectorId: 'gmail-connection-1',
        fromEmail: 'supplier@example.test',
        fromName: 'Supplier',
        subject: 'Unicode boundary',
        bodyText,
        receivedAt: '2026-07-11T12:00:00.000Z',
      },
      'user-1',
    );

    const createData = prisma.salesIntakeThread.create.mock.calls[0]?.[0]?.data;
    expect(createData.latestMessagePreview).toBe(`${'x'.repeat(199)}😀`);
    expect(Array.from(createData.latestMessagePreview)).toHaveLength(200);
    expect(createData.messages.create[0].bodyText).toBe(bodyText);
  });

  it('persists the email body before attachment ingestion and keeps the thread when one file fails', async () => {
    const { service, prisma, capture, emailAttachments, order, sse } =
      createHarness({
        emailAttachmentResult: {
          stored: 1,
          failed: 1,
          replayed: 0,
          pending: 0,
        },
      });

    await expect(
      service.createThreadFromEmail(
        {
          gmailMessageId: 'gmail-api-message-1',
          provider: 'gmail',
          providerMessageId: 'gmail-api-message-1',
          rfcMessageId: '<message-1@example.test>',
          connectorId: 'gmail-connection-1',
          fromEmail: 'supplier@example.test',
          fromName: 'Supplier',
          subject: 'Supplier quote',
          bodyText: 'Please see attached',
          receivedAt: '2026-07-11T12:00:00.000Z',
          attachments: [
            {
              providerAttachmentId: 'provider-att-1',
              providerPartPath: 'gmail-part:1',
              ordinal: 0,
              fileName: 'quote.txt',
              mimeType: 'text/plain',
              contentId: null,
              disposition: 'attachment',
              declaredSize: 5,
            },
          ],
          attachmentLoader: async () => ({
            encoding: 'buffer',
            data: Buffer.from('quote'),
          }),
        },
        'user-1',
      ),
    ).resolves.toEqual({ threadId: expect.any(String) });

    expect(order.indexOf('persist')).toBeLessThan(order.indexOf('attachments'));
    expect(emailAttachments.ingest).toHaveBeenCalledWith(
      expect.objectContaining({
        providerMessageId: 'gmail-api-message-1',
        rfcMessageId: '<message-1@example.test>',
      }),
    );
    const persistedMessageId =
      emailAttachments.ingest.mock.calls[0]![0].messageId;
    expect(capture.markReservedVisibleFailure).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ status: 'failed' }),
      expect.not.objectContaining({ durableSourceId: expect.anything() }),
      expect.any(Object),
      expect.objectContaining({ durableSourceId: persistedMessageId }),
    );
    expect(prisma.salesIntakeThread.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          linkedEntityType: 'task',
          linkedEntityId: 'task-1',
        }),
      }),
    );
    await expect(service.listThreads(inboxActor)).resolves.toHaveLength(1);
    expect(sse.emitInboxNew).toHaveBeenCalledTimes(1);
  });

  it('turns a pending attachment intake into the same visible message task', async () => {
    const { service, capture, emailAttachments } = createHarness({
      emailAttachmentResult: { stored: 0, failed: 0, replayed: 0, pending: 1 },
    });

    await service.createThreadFromEmail(
      {
        gmailMessageId: 'gmail-api-message-pending',
        provider: 'gmail',
        providerMessageId: 'gmail-api-message-pending',
        connectorId: 'gmail-connection-1',
        fromEmail: 'supplier@example.test',
        fromName: 'Supplier',
        subject: 'Supplier quote',
        bodyText: 'Please see attached',
        receivedAt: '2026-07-11T12:00:00.000Z',
      },
      'user-1',
    );

    const persistedMessageId =
      emailAttachments.ingest.mock.calls[0]![0].messageId;
    expect(capture.markReservedVisibleFailure).toHaveBeenCalledWith(
      'capture-1',
      expect.any(Object),
      expect.not.objectContaining({ durableSourceId: expect.anything() }),
      expect.any(Object),
      expect.objectContaining({ durableSourceId: persistedMessageId }),
    );
    expect(capture.ensureControlled).not.toHaveBeenCalled();
  });

  it('publishes a persisted thread when attachment ingestion throws', async () => {
    const { service, emailAttachments, sse } = createHarness();
    emailAttachments.ingest.mockRejectedValueOnce(new Error('storage offline'));

    await service.createThreadFromEmail(
      {
        gmailMessageId: 'gmail-api-message-thrown',
        provider: 'gmail',
        providerMessageId: 'gmail-api-message-thrown',
        connectorId: 'gmail-connection-1',
        fromEmail: 'supplier@example.test',
        fromName: 'Supplier',
        subject: 'Supplier quote',
        bodyText: 'Please see attached',
        receivedAt: '2026-07-11T12:00:00.000Z',
      },
      'user-1',
    );

    await expect(service.listThreads(inboxActor)).resolves.toHaveLength(1);
    expect(sse.emitInboxNew).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      failure: 'the durable update throws',
      configure: (updateMany: jest.Mock) =>
        updateMany.mockRejectedValueOnce(new Error('thread link unavailable')),
      expectedError: 'thread link unavailable',
    },
    {
      failure: 'the durable update matches no thread',
      configure: (updateMany: jest.Mock) =>
        updateMany.mockResolvedValueOnce({ count: 0 }),
      expectedError: 'Inbox thread could not be linked to its recovery task',
    },
  ])(
    'does not publish attachment recovery before the task link when $failure',
    async ({ configure, expectedError }) => {
      const { service, prisma, emailAttachments, sse } = createHarness({
        emailAttachmentResult: {
          stored: 0,
          failed: 1,
          replayed: 0,
          pending: 0,
        },
      });
      configure(prisma.salesIntakeThread.updateMany);

      await expect(
        service.createThreadFromEmail(
          {
            gmailMessageId: 'gmail-api-message-link-failure',
            provider: 'gmail',
            providerMessageId: 'gmail-api-message-link-failure',
            connectorId: 'gmail-connection-1',
            fromEmail: 'supplier@example.test',
            fromName: 'Supplier',
            subject: 'Supplier quote',
            bodyText: 'Please see attached',
            receivedAt: '2026-07-11T12:00:00.000Z',
          },
          'user-1',
        ),
      ).rejects.toThrow(expectedError);

      expect(emailAttachments.ingest).toHaveBeenCalledTimes(1);
      await expect(service.listThreads(inboxActor)).resolves.toHaveLength(0);
      expect(sse.emitInboxNew).not.toHaveBeenCalled();
    },
  );

  it('publishes failed-visible attachment recovery without a false task link when task persistence falls back', async () => {
    const { service, prisma, capture, sse } = createHarness({
      emailAttachmentResult: {
        stored: 0,
        failed: 1,
        replayed: 0,
        pending: 0,
      },
    });
    capture.markReservedVisibleFailure.mockResolvedValueOnce(
      captureItem({
        controlledTaskId: null,
        disposition: 'failed_visible',
      }),
    );

    await expect(
      service.createThreadFromEmail(
        {
          gmailMessageId: 'gmail-api-message-task-fallback',
          provider: 'gmail',
          providerMessageId: 'gmail-api-message-task-fallback',
          connectorId: 'gmail-connection-1',
          fromEmail: 'supplier@example.test',
          fromName: 'Supplier',
          subject: 'Supplier quote',
          bodyText: 'Please see attached',
          receivedAt: '2026-07-11T12:00:00.000Z',
        },
        'user-1',
      ),
    ).resolves.toEqual({ threadId: expect.any(String) });

    expect(prisma.salesIntakeThread.updateMany).not.toHaveBeenCalled();
    const threads = await service.listThreads(inboxActor);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.linkedEntityType).toBe('capture');
    expect(threads[0]?.linkedEntityId).toBe('capture-1');
    expect(sse.emitInboxNew).toHaveBeenCalledTimes(1);
  });

  it('coalesces identical concurrent email delivery through one durable and visible pipeline', async () => {
    const { service, prisma, capture, emailAttachments, sse } = createHarness();
    let release!: () => void;
    emailAttachments.ingest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ stored: 1, failed: 0, replayed: 0, pending: 0 });
        }),
    );
    const input = {
      gmailMessageId: 'gmail-api-message-coalesced',
      provider: 'gmail' as const,
      providerMessageId: 'gmail-api-message-coalesced',
      connectorId: 'gmail-connection-1',
      fromEmail: 'supplier@example.test',
      fromName: 'Supplier',
      subject: 'Supplier quote',
      bodyText: 'Please see attached',
      receivedAt: '2026-07-11T12:00:00.000Z',
    };

    const first = service.createThreadFromEmail(input, 'user-1');
    await new Promise((resolve) => setImmediate(resolve));
    const second = service.createThreadFromEmail({ ...input }, 'user-1');
    release();

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(secondResult.threadId).toBe(firstResult.threadId);
    expect(capture.receive).toHaveBeenCalledTimes(1);
    expect(prisma.salesIntakeThread.create).toHaveBeenCalledTimes(1);
    expect(emailAttachments.ingest).toHaveBeenCalledTimes(1);
    await expect(service.listThreads(inboxActor)).resolves.toHaveLength(1);
    expect(sse.emitInboxNew).toHaveBeenCalledTimes(1);
  });

  it('treats rotated provider attachment tokens as the same email request', async () => {
    const { service, capture, emailAttachments } = createHarness();
    let release!: () => void;
    emailAttachments.ingest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ stored: 1, failed: 0, replayed: 0, pending: 0 });
        }),
    );
    const base = {
      gmailMessageId: 'gmail-api-message-token-rotation',
      provider: 'gmail' as const,
      providerMessageId: 'gmail-api-message-token-rotation',
      connectorId: 'gmail-connection-1',
      fromEmail: 'supplier@example.test',
      fromName: 'Supplier',
      subject: 'Supplier quote',
      bodyText: 'Please see attached',
      receivedAt: '2026-07-11T12:00:00.000Z',
    };
    const attachment = {
      providerPartPath: 'gmail-part:1',
      ordinal: 0,
      fileName: 'quote.txt',
      mimeType: 'text/plain',
      contentId: null,
      disposition: 'attachment',
      declaredSize: 5,
    };
    const first = service.createThreadFromEmail({
      ...base,
      attachments: [
        { ...attachment, providerAttachmentId: 'ephemeral-token-a' },
      ],
    });
    await new Promise((resolve) => setImmediate(resolve));
    const replay = service.createThreadFromEmail({
      ...base,
      attachments: [
        { ...attachment, providerAttachmentId: 'ephemeral-token-b' },
      ],
    });
    release();

    const [firstResult, replayResult] = await Promise.all([first, replay]);
    expect(replayResult.threadId).toBe(firstResult.threadId);
    expect(capture.receive).toHaveBeenCalledTimes(1);
  });

  it('rejects concurrent descriptor drift instead of joining the first capture', async () => {
    const { service, emailAttachments } = createHarness();
    let release!: () => void;
    emailAttachments.ingest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({ stored: 1, failed: 0, replayed: 0, pending: 0 });
        }),
    );
    const base = {
      gmailMessageId: 'gmail-api-message-race',
      provider: 'gmail' as const,
      providerMessageId: 'gmail-api-message-race',
      connectorId: 'gmail-connection-1',
      fromEmail: 'supplier@example.test',
      fromName: 'Supplier',
      subject: 'Supplier quote',
      bodyText: 'Please see attached',
      receivedAt: '2026-07-11T12:00:00.000Z',
    };
    const descriptor = {
      providerAttachmentId: 'provider-att-1',
      providerPartPath: 'gmail-part:1',
      ordinal: 0,
      fileName: 'quote.txt',
      mimeType: 'text/plain',
      contentId: null,
      disposition: 'attachment',
      declaredSize: 5,
    };
    const first = service.createThreadFromEmail({
      ...base,
      attachments: [descriptor],
    });
    await new Promise((resolve) => setImmediate(resolve));
    const drifted = service.createThreadFromEmail({
      ...base,
      attachments: [{ ...descriptor, fileName: 'different.txt' }],
    });
    release();

    await expect(drifted).rejects.toThrow(
      'Capture key was already used with a different request',
    );
    await expect(first).resolves.toEqual({ threadId: expect.any(String) });
  });

  it('uses the persisted message id when classifier failure creates recovery work', async () => {
    const { service, capture, emailAttachments, prisma } = createHarness();
    capture.markVisibleFailure.mockResolvedValueOnce(
      captureItem({ controlledTaskId: 'task-review-1' }),
    );
    (
      service as unknown as {
        classifierService: { classify: jest.Mock };
      }
    ).classifierService.classify.mockResolvedValueOnce({
      status: 'failed',
      failureCause: 'provider_unavailable',
      failureMessage: 'classifier offline',
    });

    await service.createThreadFromEmail({
      gmailMessageId: 'gmail-api-message-classifier-failure',
      provider: 'gmail',
      providerMessageId: 'gmail-api-message-classifier-failure',
      connectorId: 'gmail-connection-1',
      fromEmail: 'supplier@example.test',
      fromName: 'Supplier',
      subject: 'Supplier quote',
      bodyText: 'Please quote',
      receivedAt: '2026-07-11T12:00:00.000Z',
    });

    const persistedMessageId =
      emailAttachments.ingest.mock.calls[0]![0].messageId;
    expect(capture.markVisibleFailure).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({
        reason: expect.stringContaining('classifier'),
        title: expect.stringContaining('Supplier'),
        nextAction: expect.stringContaining('no action required'),
      }),
      expect.any(Object),
      expect.objectContaining({ durableSourceId: persistedMessageId }),
    );
    expect(prisma.salesIntakeThread.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 'tenant-1' }),
        data: expect.objectContaining({
          linkedEntityType: 'task',
          linkedEntityId: 'task-review-1',
        }),
      }),
    );
  });

  it('turns an observed IMAP parse failure into a visible clarification task', async () => {
    const { service, capture } = createHarness();

    await service.failObservedEmail({
      connectorId: 'smtp-imap:user-1',
      providerMessageId: 'imap:smtp-imap:user-1:INBOX:7:42',
      sourceRunId: 'source-run-1',
      sourceOccurredAt: '2026-07-11T12:00:00.000Z',
      reasonCode: 'message_parse_failed',
    });

    expect(capture.receive).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: 'email',
        sourceRunId: 'source-run-1',
        sourceOccurredAt: '2026-07-11T12:00:00.000Z',
        deduplicationKey: 'smtp-imap:user-1:imap:smtp-imap:user-1:INBOX:7:42',
      }),
      expect.any(Object),
    );
    expect(capture.classify).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ status: 'failed' }),
      expect.any(Object),
    );
    expect(capture.markVisibleFailure).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ reason: 'IMAP message parsing failed' }),
      expect.any(Object),
    );
  });

  it('converges an in-progress cross-process retry on the thread found after the DB lock', async () => {
    const { service, prisma, capture } = createHarness({
      linkedExistingThreadId: 'thread-created-by-other-worker',
      receiveResult: {
        capture: captureItem({ classificationStatus: 'succeeded' }),
        reserved: false,
        duplicate: true,
        requiresProcessing: true,
      },
    });

    await expect(service.createFromMessenger(telegramMessage)).resolves.toEqual(
      {
        threadId: 'thread-created-by-other-worker',
      },
    );
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(prisma.salesIntakeThread.create).not.toHaveBeenCalled();
    expect(capture.linkOperational).toHaveBeenCalledWith(
      'capture-1',
      expect.objectContaining({ entityId: 'thread-created-by-other-worker' }),
      expect.any(Object),
      prisma,
    );
  });
});
