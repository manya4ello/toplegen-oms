import { BadRequestException, ConflictException } from '@nestjs/common';
import { EmailConnectorReauthRequiredError } from './email-connector-provider.interface';
import { EmailSyncCoordinatorService } from './email-sync-coordinator.service';

const connector = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId: 'tenant-a',
  provider: 'GOOGLE',
  providerTenantId: 'provider-tenant-id',
  providerMailboxId: 'provider-mailbox-id',
  lifecycle: 'ACTIVE',
  readHealth: 'HEALTHY',
  ownership: 'PERSONAL',
  personalOwnerUserId: '11111111-1111-4111-8111-111111111111',
  credentialGeneration: 3,
  lifecycleGeneration: 7,
  restoreGeneration: BigInt(2),
  oauthCapability: 'READ_SEND',
  inboundCutoffAt: new Date('2026-07-18T00:00:00.000Z'),
};

interface ConnectorUpdateInput {
  where: {
    tenantId: string;
    id: string;
    credentialGeneration: number;
    lifecycleGeneration: number;
    restoreGeneration: bigint;
    lifecycle: { in: string[] };
  };
  data: { readHealth: string; readHealthCode: string | null };
}

interface CheckpointUpdateInput {
  where: {
    tenantId: string;
    id: string;
    connector?: {
      credentialGeneration: number;
      lifecycleGeneration: number;
      restoreGeneration: bigint;
    };
    [key: string]: unknown;
  };
  data: {
    cursor?: string | null;
    [key: string]: unknown;
  };
}

function incoming(id: string) {
  return {
    gmailMessageId: id,
    providerMessageId: id,
    fromEmail: 'supplier@example.com',
    fromName: 'Supplier',
    subject: `Message ${id}`,
    bodyText: 'Hello',
    receivedAt: '2026-07-18T00:00:00.000Z',
    attachments: [],
  };
}

function makeService() {
  const checkpoint = {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: connector.tenantId,
    connectorId: connector.id,
    folderKey: 'inbox',
    cursor: 'cursor-before',
    credentialGeneration: connector.credentialGeneration,
    connectorGeneration: connector.lifecycleGeneration,
    restoreGeneration: connector.restoreGeneration,
    checkpointVersion: BigInt(4),
    leaseOwner: 'worker-a',
    leaseToken: '44444444-4444-4444-8444-444444444444',
    leaseEpoch: BigInt(5),
    leaseExpiresAt: new Date(Date.now() + 60_000),
    lastCapturedAt: null,
  };
  const prisma = {
    emailConnector: {
      findFirst: jest.fn().mockResolvedValue(connector),
      updateMany: jest
        .fn<Promise<{ count: number }>, [ConnectorUpdateInput]>()
        .mockResolvedValue({ count: 1 }),
    },
    emailSyncCheckpoint: {
      upsert: jest.fn().mockResolvedValue(checkpoint),
      updateMany: jest
        .fn<Promise<{ count: number }>, [CheckpointUpdateInput]>()
        .mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue(checkpoint),
    },
  };
  const vault = {
    readCredential: jest
      .fn()
      .mockResolvedValue({ refreshToken: 'vault-secret' }),
    writeCredential: jest.fn().mockResolvedValue({ generation: 4 }),
  };
  const sink = {
    capture: jest.fn(async (input: { assertCurrent: () => Promise<void> }) => {
      await input.assertCurrent();
      return 'captured';
    }),
  };
  const adapter = {
    provider: 'GOOGLE',
    credentialType: 'oauth_token_set',
    credentialPurpose: 'provider_access',
    pullPage: jest.fn().mockResolvedValue({
      items: [
        { message: incoming('message-a'), checkpointCursor: 'cursor-a' },
        { message: incoming('message-b'), checkpointCursor: 'cursor-b' },
      ],
      hasMore: false,
      nextCursor: 'cursor-b',
    }),
  };
  const service = new EmailSyncCoordinatorService(
    prisma as never,
    vault as never,
    sink as never,
    [adapter] as never,
  );
  return { service, prisma, vault, sink, adapter, checkpoint };
}

describe('EmailSyncCoordinatorService', () => {
  it('rejects a send-only connector before credential or provider access', async () => {
    const { service, prisma, vault, adapter } = makeService();
    prisma.emailConnector.findFirst.mockResolvedValueOnce({
      ...connector,
      oauthCapability: 'SEND_ONLY',
    });

    const error = await service
      .sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_READ_NOT_READY',
    });
    expect(vault.readCredential).not.toHaveBeenCalled();
    expect(adapter.pullPage).not.toHaveBeenCalled();
  });

  it('runs one stateless provider pull per connector and advances only after durable capture', async () => {
    const { service, prisma, sink, adapter } = makeService();

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).resolves.toMatchObject({
      processed: 2,
      controlledFailures: 0,
      cursor: 'cursor-b',
    });

    expect(adapter.pullPage).toHaveBeenCalledTimes(1);
    expect(sink.capture).toHaveBeenCalledTimes(2);
    const firstCapture = sink.capture.mock.calls[0]![0];
    expect(firstCapture.tenantId).toBe(connector.tenantId);
    expect(firstCapture.ownership).toBe(connector.ownership);
    expect(firstCapture.personalOwnerUserId).toBe(
      connector.personalOwnerUserId,
    );
    expect(firstCapture.mode).toBe('live');
    expect(firstCapture.cutoffAt).toEqual(connector.inboundCutoffAt);
    expect(typeof firstCapture.assertCurrent).toBe('function');
    const calls = [
      ...sink.capture.mock.invocationCallOrder,
      ...prisma.emailSyncCheckpoint.updateMany.mock.invocationCallOrder,
    ];
    expect(
      Math.min(
        ...prisma.emailSyncCheckpoint.updateMany.mock.invocationCallOrder.slice(
          1,
          2,
        ),
      ),
    ).toBeGreaterThan(sink.capture.mock.invocationCallOrder[0]!);
    expect(calls.length).toBeGreaterThan(0);
    expect(prisma.emailConnector.updateMany.mock.calls[0]![0]).toEqual({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
      },
      data: { readHealth: 'HEALTHY', readHealthCode: null },
    });
    expect(
      prisma.emailSyncCheckpoint.updateMany.mock.calls[1]![0].where.connector,
    ).toEqual({
      credentialGeneration: connector.credentialGeneration,
      lifecycleGeneration: connector.lifecycleGeneration,
      restoreGeneration: connector.restoreGeneration,
    });
  });

  it('advances past one controlled provider item failure and captures the next item', async () => {
    const { service, prisma, sink } = makeService();
    sink.capture
      .mockResolvedValueOnce('controlled_failure')
      .mockResolvedValueOnce('captured');

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).resolves.toMatchObject({
      processed: 2,
      controlledFailures: 1,
      cursor: 'cursor-b',
    });
    expect(
      prisma.emailSyncCheckpoint.updateMany.mock.calls.some(
        ([call]) => call.data.cursor === 'cursor-a',
      ),
    ).toBe(true);
    expect(
      prisma.emailSyncCheckpoint.updateMany.mock.calls.some(
        ([call]) => call.data.cursor === 'cursor-b',
      ),
    ).toBe(true);
  });

  it('advances the checkpoint without counting mail outside the selected window', async () => {
    const { service, prisma, sink } = makeService();
    sink.capture
      .mockResolvedValueOnce('skipped_outside_window')
      .mockResolvedValueOnce('captured');

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).resolves.toMatchObject({
      processed: 1,
      skippedOutsideWindow: 1,
      cursor: 'cursor-b',
    });
    expect(
      prisma.emailSyncCheckpoint.updateMany.mock.calls.some(
        ([call]) => call.data.cursor === 'cursor-a',
      ),
    ).toBe(true);
  });

  it('persists a rotating provider refresh token and reclaims the new-generation lease before mailbox reads', async () => {
    const { service, prisma, vault, adapter, checkpoint } = makeService();
    const prepareCredential = jest.fn().mockResolvedValue({
      credential: { accessToken: 'ephemeral-access' },
      replacementCredential: {
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        value: { refreshToken: 'replacement-refresh' },
        expiresAt: null,
      },
    });
    Object.assign(adapter, { prepareCredential });
    prisma.emailSyncCheckpoint.upsert
      .mockResolvedValueOnce(checkpoint)
      .mockResolvedValueOnce({
        ...checkpoint,
        credentialGeneration: 4,
        leaseOwner: null,
        leaseToken: null,
        leaseEpoch: BigInt(6),
      });
    prisma.emailSyncCheckpoint.findFirst
      .mockResolvedValueOnce(checkpoint)
      .mockResolvedValueOnce({
        ...checkpoint,
        credentialGeneration: 4,
        leaseEpoch: BigInt(7),
      });
    adapter.pullPage.mockResolvedValue({
      items: [],
      hasMore: false,
      nextCursor: checkpoint.cursor,
    });

    await service.sync({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      folderKey: 'inbox',
      workerId: 'worker-a',
    });

    expect(prepareCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: connector.id,
        providerTenantId: connector.providerTenantId,
        providerMailboxId: connector.providerMailboxId,
        ownership: connector.ownership,
      }),
    );
    expect(vault.writeCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedConnectorGeneration: 3,
        value: { refreshToken: 'replacement-refresh' },
      }),
    );
    expect(adapter.pullPage).toHaveBeenCalledWith(
      expect.objectContaining({
        credential: { accessToken: 'ephemeral-access' },
      }),
    );
    expect(adapter.pullPage.mock.invocationCallOrder[0]).toBeGreaterThan(
      vault.writeCredential.mock.invocationCallOrder[0]!,
    );
    expect(
      prisma.emailConnector.updateMany.mock.calls[0]![0].where
        .credentialGeneration,
    ).toBe(4);
  });

  it('commits a distinct provider continuation cursor after a non-empty page', async () => {
    const { service, prisma, adapter } = makeService();
    adapter.pullPage.mockResolvedValue({
      items: [
        { message: incoming('message-a'), checkpointCursor: 'cursor-item' },
      ],
      hasMore: false,
      nextCursor: 'cursor-provider-delta',
    });

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).resolves.toMatchObject({ cursor: 'cursor-provider-delta' });
    expect(
      prisma.emailSyncCheckpoint.updateMany.mock.calls.some(
        ([call]) => call.data.cursor === 'cursor-provider-delta',
      ),
    ).toBe(true);
  });

  it('uses the token-qualified cursor read after lease acquisition', async () => {
    const { service, prisma, adapter, checkpoint } = makeService();
    prisma.emailSyncCheckpoint.findFirst.mockResolvedValueOnce({
      ...checkpoint,
      cursor: 'cursor-after-contention',
    });
    adapter.pullPage.mockResolvedValue({
      items: [],
      hasMore: false,
      nextCursor: null,
    });

    await service.sync({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      folderKey: 'inbox',
      workerId: 'worker-a',
    });
    expect(adapter.pullPage).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: 'cursor-after-contention' }),
    );
  });

  it('preserves the durable cursor when only connector credentials rotate', async () => {
    const { service, prisma, adapter, checkpoint } = makeService();
    prisma.emailSyncCheckpoint.upsert.mockResolvedValueOnce({
      ...checkpoint,
      credentialGeneration: connector.credentialGeneration - 1,
      connectorGeneration: connector.lifecycleGeneration - 1,
      cursor: 'cursor-before-rotation',
      leaseOwner: null,
      leaseToken: null,
    });
    prisma.emailSyncCheckpoint.findFirst.mockResolvedValueOnce({
      ...checkpoint,
      cursor: 'cursor-before-rotation',
    });
    adapter.pullPage.mockResolvedValueOnce({
      items: [],
      nextCursor: 'cursor-before-rotation',
      hasMore: false,
    });

    await service.sync({
      tenantId: connector.tenantId,
      connectorId: connector.id,
      folderKey: 'inbox',
      workerId: 'worker-a',
    });

    expect(adapter.pullPage).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: 'cursor-before-rotation' }),
    );
    const generationAdvance = prisma.emailSyncCheckpoint.updateMany.mock.calls
      .map(([call]) => call)
      .find(
        (call) =>
          call.data.credentialGeneration === connector.credentialGeneration &&
          call.data.connectorGeneration === connector.lifecycleGeneration,
      );
    expect(generationAdvance?.data).not.toHaveProperty('cursor');
  });

  it('blocks provider access when the live connector fence changes after claim', async () => {
    const { service, prisma, sink, checkpoint } = makeService();
    prisma.emailSyncCheckpoint.findFirst
      .mockResolvedValueOnce(checkpoint)
      .mockResolvedValueOnce(null);

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(sink.capture).not.toHaveBeenCalled();
    // Claim + best-effort release only; no cursor advance committed.
    expect(prisma.emailSyncCheckpoint.updateMany).toHaveBeenCalledTimes(2);
  });

  it('does not advance past a message whose durable capture fails', async () => {
    const { service, prisma, sink, adapter } = makeService();
    const dispose = jest.fn().mockResolvedValue(undefined);
    adapter.pullPage.mockResolvedValueOnce({
      items: [
        {
          message: incoming('message-a'),
          checkpointCursor: 'cursor-a',
          dispose,
        },
      ],
      hasMore: false,
      nextCursor: 'cursor-a',
    });
    sink.capture.mockRejectedValue(new Error('database unavailable'));

    const captureError = await service
      .sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      })
      .catch((caught: unknown) => caught);
    expect(captureError).toBeInstanceOf(ConflictException);
    expect((captureError as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_SYNC_CAPTURE_FAILED',
    });
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          readHealth: 'DEGRADED',
          readHealthCode: 'EMAIL_SYNC_CAPTURE_FAILED',
        },
      }),
    );
    // Claim + best-effort release only; no cursor advance committed.
    expect(prisma.emailSyncCheckpoint.updateMany).toHaveBeenCalledTimes(2);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('preserves safe provider HTTP codes in connector health', async () => {
    const { service, prisma, adapter } = makeService();
    adapter.pullPage.mockRejectedValueOnce(
      new BadRequestException({
        code: 'EMAIL_GMAIL_CURSOR_INVALID',
        message: 'The Gmail synchronization cursor is invalid',
      }),
    );

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          readHealth: 'DEGRADED',
          readHealthCode: 'EMAIL_GMAIL_CURSOR_INVALID',
        },
      }),
    );
  });

  it('records provider-neutral throttling health for Microsoft Graph', async () => {
    const { service, prisma, adapter } = makeService();
    prisma.emailConnector.findFirst.mockResolvedValueOnce({
      ...connector,
      provider: 'MICROSOFT',
    });
    adapter.provider = 'MICROSOFT';
    const throttled = Object.assign(new Error('provider throttled'), {
      response: { status: 429 },
    });
    adapter.pullPage.mockRejectedValue(throttled);

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).rejects.toBe(throttled);
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          readHealth: 'DEGRADED',
          readHealthCode: 'EMAIL_PROVIDER_RATE_LIMITED',
        },
      }),
    );
  });

  it('generation-fences Microsoft reauthorization instead of leaving a retrying degraded connector', async () => {
    const { service, prisma, adapter } = makeService();
    prisma.emailConnector.findFirst.mockResolvedValueOnce({
      ...connector,
      provider: 'MICROSOFT',
      providerTenantId: '11111111-1111-4111-8111-111111111111',
    });
    adapter.provider = 'MICROSOFT';
    Object.assign(adapter, {
      prepareCredential: jest
        .fn()
        .mockRejectedValue(new EmailConnectorReauthRequiredError()),
    });

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).rejects.toBeInstanceOf(EmailConnectorReauthRequiredError);
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        provider: 'MICROSOFT',
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
      },
      data: {
        lifecycle: 'REAUTH_REQUIRED',
        lifecycleGeneration: { increment: 1 },
        readHealth: 'BLOCKED',
        sendHealth: 'BLOCKED',
        readHealthCode: 'EMAIL_CONNECTOR_REAUTH_REQUIRED',
        sendHealthCode: 'EMAIL_CONNECTOR_REAUTH_REQUIRED',
      },
    });
    expect(adapter.pullPage).not.toHaveBeenCalled();
  });

  it('preserves the primary failure when best-effort lease release also fails', async () => {
    const { service, prisma, sink } = makeService();
    sink.capture.mockRejectedValue(new Error('database unavailable'));
    prisma.emailSyncCheckpoint.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockRejectedValueOnce(new Error('lease release unavailable'));

    const captureError = await service
      .sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      })
      .catch((caught: unknown) => caught);
    expect(captureError).toBeInstanceOf(ConflictException);
    expect((captureError as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_SYNC_CAPTURE_FAILED',
    });
  });

  it('fences a stale worker before it can commit a checkpoint', async () => {
    const { service, prisma } = makeService();
    prisma.emailSyncCheckpoint.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-a',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not call the provider when another live lease owns the checkpoint', async () => {
    const { service, prisma, adapter } = makeService();
    prisma.emailSyncCheckpoint.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.sync({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        folderKey: 'inbox',
        workerId: 'worker-b',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(adapter.pullPage).not.toHaveBeenCalled();
  });
});

describe('SMTP/IMAP coordinator health fencing', () => {
  it('pauses a protected connector after the bounded failure threshold', async () => {
    const { service, prisma } = makeService();
    const profile = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({ consecutiveReadErrors: 10 }),
    };
    Object.assign(prisma, {
      emailSmtpImapProfile: profile,
      $transaction: jest.fn(
        (
          callback: (
            tx: typeof prisma & { emailSmtpImapProfile: typeof profile },
          ) => unknown,
        ) =>
          callback(
            prisma as typeof prisma & { emailSmtpImapProfile: typeof profile },
          ),
      ),
    });
    const internal = service as unknown as {
      updateReadHealth(
        connectorInput: typeof connector,
        health: 'HEALTHY' | 'DEGRADED',
        code: string | null,
      ): Promise<void>;
    };

    await internal.updateReadHealth(
      { ...connector, provider: 'SMTP_IMAP' },
      'DEGRADED',
      'EMAIL_PROVIDER_UNAVAILABLE',
    );

    expect(profile.updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          connector: expect.objectContaining({
            credentialGeneration: connector.credentialGeneration,
            lifecycleGeneration: connector.lifecycleGeneration,
            restoreGeneration: connector.restoreGeneration,
          }),
        }),
        data: expect.objectContaining({
          consecutiveReadErrors: { increment: 1 },
          lastReadErrorCode: 'EMAIL_PROVIDER_UNAVAILABLE',
        }),
      }),
    );
    expect(profile.updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: { readPollPaused: true } }),
    );
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          readHealth: 'BLOCKED',
          readHealthCode: 'SMTP_IMAP_READ_PAUSED',
        },
      }),
    );
  });

  it('clears protected SMTP/IMAP pause state after a successful pull', async () => {
    const { service, prisma } = makeService();
    const profile = {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn(),
    };
    Object.assign(prisma, {
      emailSmtpImapProfile: profile,
      $transaction: jest.fn(
        (
          callback: (
            tx: typeof prisma & { emailSmtpImapProfile: typeof profile },
          ) => unknown,
        ) =>
          callback(
            prisma as typeof prisma & { emailSmtpImapProfile: typeof profile },
          ),
      ),
    });
    const internal = service as unknown as {
      updateReadHealth(
        connectorInput: typeof connector,
        health: 'HEALTHY' | 'DEGRADED',
        code: string | null,
      ): Promise<void>;
    };

    await internal.updateReadHealth(
      { ...connector, provider: 'SMTP_IMAP' },
      'HEALTHY',
      null,
    );

    expect(profile.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          connector: expect.objectContaining({
            credentialGeneration: connector.credentialGeneration,
            lifecycleGeneration: connector.lifecycleGeneration,
            restoreGeneration: connector.restoreGeneration,
          }),
        }),
        data: expect.objectContaining({
          consecutiveReadErrors: 0,
          readPollPaused: false,
          lastReadErrorCode: null,
        }),
      }),
    );
  });
});
