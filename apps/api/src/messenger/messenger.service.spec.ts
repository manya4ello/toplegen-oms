import { MessengerService } from './messenger.service';
import type {
  IMessengerAdapter,
  IncomingMessengerMessage,
} from './messenger.interface';
import { decryptCredentials } from '../integrations/config/credentials.util';

const message: IncomingMessengerMessage = {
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
  receivedAt: new Date().toISOString(),
};

function createHarness(
  createFromMessenger: jest.Mock,
  incomingMessage: IncomingMessengerMessage = message,
  prisma: Record<string, unknown> = { connectionEnabled: false },
  userLinks: unknown[] = [
    {
      id: 'link-1',
      tenantId: 'tenant-1',
      platform: 'telegram',
      platformUserId: '42',
      displayName: null,
      systemUserId: 'user-1',
      isActive: true,
    },
  ],
) {
  const adapter: IMessengerAdapter = {
    platform: 'telegram',
    sendMessage: jest.fn().mockResolvedValue(undefined),
    setWebhook: jest.fn().mockResolvedValue(undefined),
    processWebhookUpdate: jest.fn().mockResolvedValue(incomingMessage),
  };
  const tenantContext = {
    run: jest.fn((_tenantId: string, fn: () => unknown) => fn()),
    runUnscoped: jest.fn((fn: () => unknown) => fn()),
    getTenantId: jest.fn().mockReturnValue('tenant-1'),
  };
  const linkStore = (prisma.messengerUserLink ?? {}) as Record<string, unknown>;
  const prismaForHarness = prisma.connectionEnabled
    ? {
        ...prisma,
        messengerUserLink: {
          ...linkStore,
          findFirst: linkStore.findFirst ?? jest.fn().mockImplementation(async ({ where }: { where: { tenantId?: string; platform: string; platformUserId: string } }) => (userLinks as Array<Record<string, unknown>>).find(link => link.platform === where.platform && link.platformUserId === where.platformUserId && (!where.tenantId || link.tenantId === where.tenantId)) ?? null),
          findMany:
            linkStore.findMany ?? jest.fn().mockResolvedValue(userLinks),
        },
      }
    : prisma;
  const service = new MessengerService(
    prismaForHarness as never,
    { createFromMessenger } as never,
    tenantContext as never,
  );
  (
    service as unknown as { adapters: Map<string, IMessengerAdapter> }
  ).adapters.set('telegram', adapter);
  (service as unknown as { userLinks: unknown[] }).userLinks = userLinks;
  return { service, tenantContext, adapter, prisma: prismaForHarness };
}

describe('MessengerService webhook durability', () => {
  const originalIntegrationSecret = process.env.INTEGRATION_SECRET;
  const originalWebhookUrl = process.env.TELEGRAM_WEBHOOK_URL;

  afterEach(() => {
    if (originalIntegrationSecret === undefined)
      delete process.env.INTEGRATION_SECRET;
    else process.env.INTEGRATION_SECRET = originalIntegrationSecret;
    if (originalWebhookUrl === undefined)
      delete process.env.TELEGRAM_WEBHOOK_URL;
    else process.env.TELEGRAM_WEBHOOK_URL = originalWebhookUrl;
  });

  it('rejects an outbound send when no configured transport exists', async () => {
    const service = new MessengerService(
      { connectionEnabled: false } as never,
      { createFromMessenger: jest.fn() } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    );

    await expect(service.send('telegram', '42', 'hello')).rejects.toThrow(
      'No adapter configured for platform=telegram',
    );
  });

  it('propagates inbox persistence failures for provider retry', async () => {
    const failure = new Error('database unavailable');
    const { service } = createHarness(jest.fn().mockRejectedValue(failure));

    await expect(service.processIncomingWebhook('telegram', {})).rejects.toBe(
      failure,
    );
  });

  it('runs inbox persistence in the linked sender tenant', async () => {
    const createFromMessenger = jest
      .fn()
      .mockResolvedValue({ threadId: 'thread-1' });
    const { service, tenantContext } = createHarness(createFromMessenger);

    await expect(
      service.processIncomingWebhook('telegram', {}),
    ).resolves.toEqual({
      disposition: 'accepted',
      durable: true,
    });
    expect(tenantContext.run).toHaveBeenCalledWith(
      'tenant-1',
      expect.any(Function),
    );
    expect(createFromMessenger).toHaveBeenCalledWith(message);
  });

  it.each([false, true])(
    'rejects a shared-bot sender linked to two tenants before any tenant action (command=%s)',
    async (isCommand) => {
      const incoming: IncomingMessengerMessage = {
        ...message,
        connectorId: 'telegram:env',
        isCommand,
        ...(isCommand ? { command: 'status', commandArgs: 'SO-100' } : {}),
      };
      const links = [
        {
          id: 'link-a',
          tenantId: 'tenant-a',
          platform: 'telegram',
          platformUserId: '42',
          displayName: null,
          systemUserId: 'user-a',
          isActive: true,
        },
        {
          id: 'link-b',
          tenantId: 'tenant-b',
          platform: 'telegram',
          platformUserId: '42',
          displayName: null,
          systemUserId: 'user-b',
          isActive: true,
        },
      ];
      const findMany = jest.fn().mockResolvedValue(links);
      const createFromMessenger = jest.fn();
      const { service, tenantContext, adapter } = createHarness(
        createFromMessenger,
        incoming,
        { connectionEnabled: true, messengerUserLink: { findMany } },
        links,
      );

      await expect(
        service.processIncomingWebhook('telegram', {}),
      ).resolves.toEqual({
        disposition: 'rejected',
        durable: false,
        reason: 'sender_link_ambiguous',
      });
      expect(findMany).toHaveBeenCalledWith({
        where: { platform: 'telegram', platformUserId: '42', isActive: true },
        take: 2,
      });
      expect(tenantContext.runUnscoped).toHaveBeenCalledTimes(1);
      expect(tenantContext.run).not.toHaveBeenCalled();
      expect(createFromMessenger).not.toHaveBeenCalled();
      expect((adapter.sendMessage as jest.Mock).mock.calls[0]![1]).toContain(
        'more than one organization',
      );
    },
  );

  it.each([
    [
      'ru',
      'Аккаунт связан с Toplegen.',
      'Что можно делать:',
      'Когда бот пишет сам:',
    ],
    [
      'en',
      'Your account is linked to Toplegen.',
      'What you can do:',
      'When I send messages:',
    ],
    [
      'he',
      'החשבון שלך מקושר ל־Toplegen.',
      'מה אפשר לעשות:',
      'מתי הבוט ישלח הודעה:',
    ],
  ])(
    'sends /start onboarding in the linked employee language (%s)',
    async (languageCode, ...sections) => {
      const incoming: IncomingMessengerMessage = {
        ...message,
        isCommand: true,
        command: 'start',
      };
      const findEmployee = jest.fn().mockResolvedValue({ languageCode });
      const prisma = {
        connectionEnabled: true,
        authUser: { findFirst: findEmployee },
        tenant: {
          findUnique: jest.fn().mockResolvedValue({ defaultLocale: 'en' }),
        },
      };
      const { service, adapter } = createHarness(jest.fn(), incoming, prisma);

      await service.processIncomingWebhook('telegram', {});

      const reply = (adapter.sendMessage as jest.Mock).mock
        .calls[0]![1] as string;
      expect(reply).toContain(sections[0]);
      expect(reply).toContain(sections[1]);
      expect(reply).toContain(sections[2]);
      expect(reply).toContain('/status');
      expect(reply).not.toContain('Ada');
      expect(reply).not.toContain('tenant-1');
      expect(findEmployee).toHaveBeenCalledWith({
        where: { id: 'user-1', tenantId: 'tenant-1' },
        select: { languageCode: true },
      });
    },
  );

  it('uses the connected tenant locale for a tenant-owned Telegram bot', async () => {
    const incoming: IncomingMessengerMessage = {
      ...message,
      isCommand: true,
      command: 'start',
    };
    const findEmployee = jest.fn().mockResolvedValue({ languageCode: 'ru' });
    const findTenant = jest.fn().mockResolvedValue({ defaultLocale: 'he-IL' });
    const { service, adapter } = createHarness(jest.fn(), incoming, {
      connectionEnabled: true,
      authUser: { findFirst: findEmployee },
      tenant: { findUnique: findTenant },
    });
    (service as unknown as { connections: unknown[] }).connections = [
      {
        id: 'connector-1',
        tenantId: 'tenant-1',
        platform: 'telegram',
        botToken: null,
        webhookUrl: null,
        isActive: true,
      },
    ];

    await service.processIncomingWebhook('telegram', {});

    const reply = (adapter.sendMessage as jest.Mock).mock
      .calls[0]![1] as string;
    expect(reply).toContain('החשבון שלך');
    expect(reply).toContain('מה אפשר לעשות:');
    expect(findTenant).toHaveBeenCalledWith({
      where: { id: 'tenant-1' },
      select: { defaultLocale: true },
    });
    expect(findEmployee).not.toHaveBeenCalled();
  });

  it('uses the same localized help for /help and unknown linked commands', async () => {
    const replies: string[] = [];

    for (const command of ['help', 'unknown']) {
      const incoming: IncomingMessengerMessage = {
        ...message,
        isCommand: true,
        command,
      };
      const { service, adapter } = createHarness(jest.fn(), incoming, {
        connectionEnabled: true,
        authUser: {
          findFirst: jest.fn().mockResolvedValue({ languageCode: 'en' }),
        },
      });

      await service.processIncomingWebhook('telegram', {});
      replies.push(
        (adapter.sendMessage as jest.Mock).mock.calls[0]![1] as string,
      );
    }

    expect(replies[0]).toBe(replies[1]);
    expect(replies[0]).toContain('What you can do:');
    expect(replies[0]).toContain('When I send messages:');
    expect(replies[0]).not.toContain('Welcome');
  });

  it('localizes unlinked-chat feedback by connector tenant and does not reveal identity details', async () => {
    const incoming: IncomingMessengerMessage = {
      ...message,
      channelId: '55',
      externalSenderId: '99',
      senderName: 'Private Sender',
      text: 'private incoming text',
    };
    const createFromMessenger = jest.fn();
    const findLink = jest.fn().mockResolvedValue(null);
    const findTenant = jest.fn().mockResolvedValue({ defaultLocale: 'he' });
    const { service, adapter } = createHarness(
      createFromMessenger,
      incoming,
      {
        connectionEnabled: true,
        messengerUserLink: { findFirst: findLink },
        tenant: { findUnique: findTenant },
      },
      [],
    );
    (service as unknown as { connections: unknown[] }).connections = [
      {
        id: 'connector-1',
        tenantId: 'tenant-private-id',
        platform: 'telegram',
        botToken: null,
        webhookUrl: null,
        isActive: true,
      },
    ];

    await expect(
      service.processIncomingWebhook('telegram', {}),
    ).resolves.toMatchObject({
      disposition: 'rejected',
      reason: 'sender_not_linked',
    });

    const reply = (adapter.sendMessage as jest.Mock).mock
      .calls[0]![1] as string;
    expect(reply).toContain('חשבון הטלגרם הזה אינו מקושר למשתמש Toplegen.');
    expect(reply).toContain('הגדרות');
    expect(reply).not.toContain('Private Sender');
    expect(reply).not.toContain('private incoming text');
    expect(reply).not.toContain('tenant-private-id');
    expect(createFromMessenger).not.toHaveBeenCalled();
    expect(findLink).toHaveBeenCalledWith({
      where: {
        platform: 'telegram',
        platformUserId: '55',
        isActive: true,
        tenantId: 'tenant-private-id',
      },
    });
    expect(findTenant).toHaveBeenCalledWith({
      where: { id: 'tenant-private-id' },
      select: { defaultLocale: true },
    });
  });

  it.each([
    ['ru', 'Этот Telegram-аккаунт не связан'],
    ['en', 'This Telegram account is not linked'],
    ['he-IL', 'חשבון הטלגרם הזה אינו מקושר'],
  ])(
    'uses Telegram profile language for an unlinked global-bot chat (%s)',
    async (senderLanguageCode, expectedStatus) => {
      const incoming: IncomingMessengerMessage = {
        ...message,
        channelId: '55',
        senderLanguageCode,
        text: 'private incoming text',
      };
      const { service, adapter } = createHarness(
        jest.fn(),
        incoming,
        { connectionEnabled: false },
        [],
      );

      await service.processIncomingWebhook('telegram', {});

      const reply = (adapter.sendMessage as jest.Mock).mock
        .calls[0]![1] as string;
      expect(reply).toContain(expectedStatus);
      expect(reply).not.toContain('private incoming text');
    },
  );

  it('tells a linked portal recipient that the shared notification bot is one-way', async () => {
    const incoming: IncomingMessengerMessage = {
      ...message,
      connectorId: 'telegram:env',
      channelId: '55',
      senderName: 'Private Sender',
      text: 'Please change my order',
    };
    const findPortalUsers = jest.fn().mockResolvedValue([{ lang: 'he' }]);
    const { service, adapter, tenantContext } = createHarness(
      jest.fn(),
      incoming,
      {
        connectionEnabled: true,
        messengerUserLink: { findFirst: jest.fn().mockResolvedValue(null) },
        portalUserTenant: { findMany: findPortalUsers },
      },
      [],
    );

    await expect(
      service.processIncomingWebhook('telegram', {}),
    ).resolves.toMatchObject({
      disposition: 'rejected',
      reason: 'portal_notifications_are_one_way',
    });

    const reply = (adapter.sendMessage as jest.Mock).mock
      .calls[0]![1] as string;
    expect(reply).toContain('תשובות כאן אינן מעובדות');
    expect(reply).not.toContain('Settings');
    expect(reply).not.toContain('Private Sender');
    expect(reply).not.toContain('Please change my order');
    expect(findPortalUsers).toHaveBeenCalledWith({
      where: { telegramChatId: '55', status: 'active' },
      select: { lang: true },
    });
    expect(tenantContext.runUnscoped).toHaveBeenCalledWith(
      expect.any(Function),
    );
  });

  it('localizes status command validation and result labels from employee preference', async () => {
    const incoming: IncomingMessengerMessage = {
      ...message,
      isCommand: true,
      command: 'status',
      commandArgs: 'SO-100',
    };
    const { service, adapter } = createHarness(jest.fn(), incoming, {
      connectionEnabled: true,
      authUser: {
        findFirst: jest.fn().mockResolvedValue({ languageCode: 'en' }),
      },
      salesOrder: {
        findFirst: jest.fn().mockResolvedValue({
          orderNo: 'SO-100',
          status: 'confirmed',
          nextAction: 'Prepare shipment',
        }),
      },
      salesRfq: { findFirst: jest.fn() },
    });

    await service.processIncomingWebhook('telegram', {});

    expect((adapter.sendMessage as jest.Mock).mock.calls[0]![1]).toBe(
      'Order SO-100\nStatus: confirmed\nNext action: Prepare shipment',
    );
  });

  it('durably records an unlinked-sender rejection before returning 200 semantics', async () => {
    const adapter: IMessengerAdapter = {
      platform: 'telegram',
      sendMessage: jest.fn().mockResolvedValue(undefined),
      setWebhook: jest.fn().mockResolvedValue(undefined),
      processWebhookUpdate: jest.fn().mockResolvedValue(message),
    };
    const capture = {
      receive: jest.fn().mockResolvedValue({
        capture: { id: 'capture-rejected' },
        reserved: true,
        duplicate: false,
        requiresProcessing: true,
      }),
      classify: jest.fn().mockResolvedValue({ disposition: 'non_actionable' }),
    };
    const tenantContext = {
      run: jest.fn((_tenantId: string, fn: () => unknown) => fn()),
      getTenantId: jest.fn().mockReturnValue('tenant-1'),
    };
    const service = new MessengerService(
      {
        connectionEnabled: true,
        messengerUserLink: { findFirst: jest.fn().mockResolvedValue(null) },
        tenant: {
          findUnique: jest.fn().mockResolvedValue({ defaultLocale: 'ru' }),
        },
      } as never,
      { createFromMessenger: jest.fn() } as never,
      tenantContext as never,
      capture as never,
    );
    (
      service as unknown as { adapters: Map<string, IMessengerAdapter> }
    ).adapters.set('telegram', adapter);
    (service as unknown as { connections: unknown[] }).connections = [
      {
        id: 'connector-1',
        tenantId: 'tenant-1',
        platform: 'telegram',
        botToken: null,
        webhookUrl: null,
        isActive: true,
      },
    ];

    await expect(
      service.processIncomingWebhook('telegram', {}),
    ).resolves.toEqual({
      disposition: 'rejected',
      durable: true,
      reason: 'sender_not_linked',
    });
    expect(capture.classify).toHaveBeenCalledWith(
      'capture-rejected',
      expect.objectContaining({
        actionability: 'non_actionable',
        status: 'not_required',
      }),
      expect.any(Object),
    );
  });

  it('redacts bot credentials from the settings response', () => {
    const service = new MessengerService(
      { connectionEnabled: false } as never,
      { createFromMessenger: jest.fn() } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    );
    (service as unknown as { connections: unknown[] }).connections = [
      {
        id: 'connector-1',
        tenantId: 'tenant-1',
        platform: 'telegram',
        botToken: 'plain-secret-token',
        webhookUrl: 'https://example.test/webhook',
        isActive: true,
      },
    ];

    expect(service.getConnections()).toEqual([
      expect.objectContaining({
        id: 'connector-1',
        platform: 'telegram',
        credentialConfigured: true,
      }),
    ]);
    expect(service.getConnections()[0]).not.toHaveProperty('botToken');
  });

  it('encrypts a configured Telegram token and updates only the active tenant cache', async () => {
    process.env.INTEGRATION_SECRET = 'u7-test-integration-secret';
    const upsert = jest.fn().mockImplementation(async ({ create, update }) => ({
      ...create,
      ...update,
      id: 'connector-tenant-2',
      webhookUrl: null,
    }));
    const tenantContext = {
      getTenantId: jest.fn().mockReturnValue('tenant-2'),
    };
    const service = new MessengerService(
      {
        connectionEnabled: true,
        messengerConnection: {
          upsert,
          update: jest.fn().mockResolvedValue({}),
        },
      } as never,
      { createFromMessenger: jest.fn() } as never,
      tenantContext as never,
    );
    (service as unknown as { connections: unknown[] }).connections = [
      {
        id: 'connector-tenant-1',
        tenantId: 'tenant-1',
        platform: 'telegram',
        botToken: 'tenant-1-token',
        webhookUrl: null,
        isActive: true,
      },
    ];
    jest
      .spyOn(service as never, 'maybeSetWebhook' as never)
      .mockResolvedValue(
        'https://example.test/api/messenger/webhook/telegram' as never,
      );

    await service.configureConnection(
      'telegram',
      'tenant-2-token',
      {} as never,
    );

    const persisted = upsert.mock.calls[0]![0].update.botToken as string;
    expect(persisted).not.toBe('tenant-2-token');
    expect(decryptCredentials<{ botToken: string }>(persisted)).toEqual({
      botToken: 'tenant-2-token',
    });
    expect(
      (service.getAllConnections()[0] as { botToken: string }).botToken,
    ).toBe('tenant-1-token');
    expect(service.getAllConnections()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tenantId: 'tenant-2',
          botToken: 'tenant-2-token',
        }),
      ]),
    );
  });

  it.each([
    ['whatsapp', 'valid-looking-token'],
    ['telegram', '   '],
  ])(
    'rejects unsupported or empty connection input (%s)',
    async (platform, token) => {
      const service = new MessengerService(
        { connectionEnabled: false } as never,
        { createFromMessenger: jest.fn() } as never,
        { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      );

      await expect(
        service.configureConnection(platform, token, {} as never),
      ).rejects.toThrow();
    },
  );

  it('persists the webhook URL only after Telegram accepts its registration', async () => {
    process.env.INTEGRATION_SECRET = 'u7-test-integration-secret';
    process.env.TELEGRAM_WEBHOOK_URL =
      'https://example.test/api/messenger/webhook/telegram';
    const upsert = jest.fn().mockResolvedValue({
      id: 'connector-tenant-1',
      webhookUrl: process.env.TELEGRAM_WEBHOOK_URL,
    });
    const service = new MessengerService(
      {
        connectionEnabled: true,
        messengerConnection: {
          upsert,
        },
      } as never,
      { createFromMessenger: jest.fn() } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    );
    jest
      .spyOn(service as never, 'maybeSetWebhook' as never)
      .mockResolvedValue(process.env.TELEGRAM_WEBHOOK_URL as never);

    await service.configureConnection('telegram', '12345678:test-token', {
      tenantId: 'tenant-1',
    } as never);

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          webhookUrl: process.env.TELEGRAM_WEBHOOK_URL,
        }),
        create: expect.objectContaining({
          webhookUrl: process.env.TELEGRAM_WEBHOOK_URL,
        }),
      }),
    );
    expect(service.getConnections()[0]).toEqual(
      expect.objectContaining({ webhookUrl: process.env.TELEGRAM_WEBHOOK_URL }),
    );
  });

  it('keeps the existing credential when Telegram rejects the new bot registration', async () => {
    process.env.INTEGRATION_SECRET = 'u7-test-integration-secret';
    const upsert = jest.fn();
    const service = new MessengerService(
      {
        connectionEnabled: true,
        messengerConnection: { upsert },
      } as never,
      { createFromMessenger: jest.fn() } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    );
    (
      service as unknown as { connections: Array<Record<string, unknown>> }
    ).connections = [
      {
        id: 'connector-tenant-1',
        tenantId: 'tenant-1',
        platform: 'telegram',
        botToken: 'existing-valid-token',
        webhookUrl: 'https://example.test/api/messenger/webhook/telegram',
        isActive: true,
      },
    ];
    jest
      .spyOn(service as never, 'maybeSetWebhook' as never)
      .mockRejectedValue(new Error('Telegram rejected token') as never);

    await expect(
      service.configureConnection('telegram', 'replacement-invalid-token', {
        tenantId: 'tenant-1',
      } as never),
    ).rejects.toThrow('Telegram rejected token');

    expect(upsert).not.toHaveBeenCalled();
    expect(service.getAllConnections()[0]).toEqual(
      expect.objectContaining({ botToken: 'existing-valid-token' }),
    );
  });

  it('links a Telegram user without mutating an identical user id cached for another tenant', async () => {
    const tenantContext = {
      getTenantId: jest.fn().mockReturnValue('tenant-2'),
    };
    const upsert = jest.fn().mockResolvedValue({ id: 'link-tenant-2' });
    const service = new MessengerService(
      {
        connectionEnabled: true,
        authUser: {
          findFirst: jest
            .fn()
            .mockResolvedValue({ id: '22222222-2222-4222-8222-222222222222' }),
        },
        messengerUserLink: { upsert },
        $transaction: async function<T>(fn: (db: unknown) => Promise<T>) { return fn(this); },
        $queryRaw: jest.fn().mockResolvedValue([{ id: "synthetic" }]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        piiAnonymizationLog: { findFirst: jest.fn().mockResolvedValue(null) },
      } as never,
      { createFromMessenger: jest.fn() } as never,
      tenantContext as never,
    );
    (
      service as unknown as { userLinks: Array<Record<string, unknown>> }
    ).userLinks = [
      {
        id: 'link-tenant-1',
        tenantId: 'tenant-1',
        platform: 'telegram',
        platformUserId: '42',
        displayName: null,
        systemUserId: '11111111-1111-4111-8111-111111111111',
        isActive: true,
      },
    ];

    await service.linkUser(
      'telegram',
      '42',
      '22222222-2222-4222-8222-222222222222',
      { tenantId: 'tenant-2' } as never,
    );

    const links = (
      service as unknown as {
        userLinks: Array<{
          systemUserId: string;
          tenantId: string;
          platformUserId: string;
          id: string;
        }>;
      }
    ).userLinks;
    expect(links[0]!.systemUserId).toBe('11111111-1111-4111-8111-111111111111');
    expect(links).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'link-tenant-2',
          tenantId: 'tenant-2',
          platformUserId: '42',
          systemUserId: '22222222-2222-4222-8222-222222222222',
        }),
      ]),
    );
  });

  it('rejects a link to a user outside the active tenant', async () => {
    const upsert = jest.fn();
    const service = new MessengerService(
      {
        connectionEnabled: true,
        authUser: { findFirst: jest.fn().mockResolvedValue(null) },
        messengerUserLink: { upsert },
        $transaction: async function<T>(fn: (db: unknown) => Promise<T>) { return fn(this); },
        $queryRaw: jest.fn().mockResolvedValue([{ id: "synthetic" }]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        piiAnonymizationLog: { findFirst: jest.fn().mockResolvedValue(null) },
      } as never,
      { createFromMessenger: jest.fn() } as never,
      { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
    );

    await expect(
      service.linkUser(
        'telegram',
        '42',
        '22222222-2222-4222-8222-222222222222',
        { tenantId: 'tenant-1' } as never,
      ),
    ).rejects.toThrow('System user is not active in the current tenant');
    expect(upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['whatsapp', '42'],
    ['telegram', 'not-a-telegram-user-id'],
  ])(
    'rejects unsupported or malformed user links (%s, %s)',
    async (platform, platformUserId) => {
      const service = new MessengerService(
        { connectionEnabled: false } as never,
        { createFromMessenger: jest.fn() } as never,
        { getTenantId: jest.fn().mockReturnValue('tenant-1') } as never,
      );

      await expect(
        service.linkUser(
          platform,
          platformUserId,
          '22222222-2222-4222-8222-222222222222',
          { tenantId: 'tenant-1' } as never,
        ),
      ).rejects.toThrow();
    },
  );
});

it('ignores portal-link start on legacy employee routing before capture or reply', async () => {
  const create = jest.fn();
  const { service, adapter } = createHarness(create, { ...message, isCommand: true, command: 'start', commandArgs: 'portal_synthetic', text: '/start portal_synthetic' });
  expect(await service.processIncomingWebhook('telegram', {})).toMatchObject({ disposition: 'ignored', reason: 'portal_binding_required' });
  expect(create).not.toHaveBeenCalled();
  expect(adapter.sendMessage).not.toHaveBeenCalled();
});

it('keeps bound tenant replies off the global bot even when connector cache is absent', async () => {
  const create = jest.fn();
  const { service, adapter: globalAdapter } = createHarness(create);
  const boundAdapter = { platform: 'telegram', setWebhook: jest.fn(), sendMessage: jest.fn().mockResolvedValue(undefined), processWebhookUpdate: jest.fn().mockResolvedValue({ ...message, connectorId: 'bound-connector', isCommand: true, command: 'help' }) };
  const current = jest.fn().mockResolvedValue({ binding: { id: 'binding', generation: 2 }, connectorId: 'bound-connector', adapter: boundAdapter });
  Object.assign(service, { telegramBindings: { current } });
  const auth = { tenantId: 'tenant-1', connectorId: 'bound-connector', bindingId: 'binding', generation: 2, adapter: boundAdapter };
  expect(await service.processIncomingWebhook('telegram', {}, auth)).toMatchObject({ disposition: 'accepted' });
  expect(boundAdapter.sendMessage).toHaveBeenCalledTimes(1);
  expect(globalAdapter.sendMessage).not.toHaveBeenCalled();
  boundAdapter.processWebhookUpdate.mockResolvedValue({ ...message, connectorId: 'wrong-connector' });
  expect(await service.processIncomingWebhook('telegram', {}, auth)).toMatchObject({ disposition: 'rejected', reason: 'connector_binding_mismatch' });
  expect(boundAdapter.sendMessage).toHaveBeenCalledTimes(1);
  current.mockResolvedValue(null);
  expect(await service.processIncomingWebhook('telegram', {}, auth)).toMatchObject({ disposition: 'rejected', reason: 'connector_binding_changed' });
});
