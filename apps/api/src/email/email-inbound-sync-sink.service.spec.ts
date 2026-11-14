import { ConflictException } from '@nestjs/common';
import type { IncomingEmailData } from './email.types';
import { EmailInboundSyncSinkService } from './email-inbound-sync-sink.service';

const acceptedMessage: IncomingEmailData = {
  providerMessageId: 'message-a',
  fromEmail: 'supplier@example.com',
  fromName: 'Supplier',
  subject: 'Quotation',
  bodyText: 'Hello',
  receivedAt: '2026-07-18T00:00:00.000Z',
  attachments: [],
};
const envelope = {
  providerMessageId: 'message-a',
  fromEmail: 'supplier@example.com',
  fromName: 'Supplier',
  subject: 'Quotation',
  receivedAt: '2026-07-18T00:00:00.000Z',
  attachments: [],
  body: {
    contentType: 'text/plain' as const,
    async *read() {
      yield await Promise.resolve(Buffer.from('Hello'));
    },
  },
};

function harness(verdict: unknown) {
  const events: string[] = [];
  const inbox = {
    createThreadFromEmail: jest.fn().mockImplementation(() => {
      events.push('write');
      return Promise.resolve({ threadId: 'thread-a' });
    }),
    failObservedEmail: jest.fn().mockImplementation(() => {
      events.push('write');
      return Promise.resolve();
    }),
  };
  const safety = {
    inspect: jest.fn().mockResolvedValue(verdict),
  };
  const tenantContext = {
    run: jest.fn((tenantId: string, operation: () => unknown) => {
      events.push(`tenant:${tenantId}`);
      return operation();
    }),
  };
  const assertCurrent = jest.fn().mockImplementation(() => {
    events.push('fence');
    return Promise.resolve();
  });
  const service = new EmailInboundSyncSinkService(
    inbox as never,
    safety as never,
    tenantContext as never,
  );
  return { service, inbox, safety, tenantContext, assertCurrent, events };
}

describe('EmailInboundSyncSinkService', () => {
  it('advances live sync without inspecting or capturing mail before the cutoff', async () => {
    const h = harness({ status: 'accepted', message: acceptedMessage });

    await expect(
      h.service.capture({
        tenantId: 'tenant-a',
        provider: 'GOOGLE',
        connectorId: 'connector-a',
        ownership: 'PERSONAL',
        personalOwnerUserId: 'owner-a',
        mode: 'live',
        cutoffAt: new Date('2026-07-19T00:00:00.000Z'),
        message: envelope,
        assertCurrent: h.assertCurrent,
      }),
    ).resolves.toBe('skipped_outside_window');

    expect(h.assertCurrent).toHaveBeenCalledTimes(1);
    expect(h.safety.inspect).not.toHaveBeenCalled();
    expect(h.inbox.createThreadFromEmail).not.toHaveBeenCalled();
  });

  it('leaves post-cutoff mail to live sync while a history cursor advances', async () => {
    const h = harness({ status: 'accepted', message: acceptedMessage });

    await expect(
      h.service.capture({
        tenantId: 'tenant-a',
        provider: 'GOOGLE',
        connectorId: 'connector-a',
        ownership: 'PERSONAL',
        personalOwnerUserId: 'owner-a',
        mode: 'history',
        cutoffAt: new Date('2026-07-17T00:00:00.000Z'),
        message: envelope,
        assertCurrent: h.assertCurrent,
      }),
    ).resolves.toBe('skipped_outside_window');

    expect(h.safety.inspect).not.toHaveBeenCalled();
    expect(h.inbox.createThreadFromEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['PERSONAL', 'owner-a'],
    ['ORGANIZATION', undefined],
  ] as const)(
    'checks the fence in tenant context and assigns %s ownership correctly',
    async (ownership, expectedOwner) => {
      const h = harness({ status: 'accepted', message: acceptedMessage });

      await expect(
        h.service.capture({
          tenantId: 'tenant-a',
          provider: 'GOOGLE',
          connectorId: 'connector-a',
          ownership,
          personalOwnerUserId: 'owner-a',
          message: envelope,
          assertCurrent: h.assertCurrent,
        }),
      ).resolves.toBe('captured');

      expect(h.events).toEqual(['tenant:tenant-a', 'fence', 'write']);
      expect(h.inbox.createThreadFromEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'gmail',
          connectorId: 'connector-a',
          providerMessageId: 'message-a',
        }),
        expectedOwner,
      );
      expect(h.inbox.failObservedEmail).not.toHaveBeenCalled();
    },
  );

  it('fences a quarantined write inside the selected tenant', async () => {
    const h = harness({
      status: 'quarantined',
      code: 'EMAIL_ACTIVE_HTML_REJECTED',
      providerMessageId: 'message-a',
    });

    await expect(
      h.service.capture({
        tenantId: 'tenant-a',
        provider: 'MICROSOFT',
        connectorId: 'connector-a',
        ownership: 'ORGANIZATION',
        personalOwnerUserId: null,
        message: envelope,
        assertCurrent: h.assertCurrent,
      }),
    ).resolves.toBe('controlled_failure');

    expect(h.events).toEqual(['tenant:tenant-a', 'fence', 'write']);
    expect(h.inbox.failObservedEmail).toHaveBeenCalledWith({
      provider: 'microsoft',
      connectorId: 'connector-a',
      providerMessageId: 'message-a',
      sourceRunId: undefined,
      sourceOccurredAt: envelope.receivedAt,
      reasonCode: 'message_quarantined',
      failureCode: 'EMAIL_ACTIVE_HTML_REJECTED',
    });
    expect(h.inbox.createThreadFromEmail).not.toHaveBeenCalled();
  });

  it('does not advance or fabricate an id for malformed provider identity', async () => {
    const h = harness({
      status: 'quarantined',
      code: 'EMAIL_PROVIDER_ID_INVALID',
      providerMessageId: null,
    });

    await expect(
      h.service.capture({
        tenantId: 'tenant-a',
        provider: 'GOOGLE',
        connectorId: 'connector-a',
        ownership: 'ORGANIZATION',
        personalOwnerUserId: null,
        message: envelope,
        assertCurrent: h.assertCurrent,
      }),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_PROVIDER_ID_INVALID' },
    });

    expect(h.assertCurrent).not.toHaveBeenCalled();
    expect(h.inbox.failObservedEmail).not.toHaveBeenCalled();
    expect(h.inbox.createThreadFromEmail).not.toHaveBeenCalled();
  });

  it('does not write when the coordinator fence is stale', async () => {
    const h = harness({ status: 'accepted', message: acceptedMessage });
    h.assertCurrent.mockRejectedValueOnce(new Error('stale lease'));

    const error = await h.service
      .capture({
        tenantId: 'tenant-a',
        provider: 'GOOGLE',
        connectorId: 'connector-a',
        ownership: 'PERSONAL',
        personalOwnerUserId: 'owner-a',
        message: envelope,
        assertCurrent: h.assertCurrent,
      })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_INBOUND_CAPTURE_PERSIST_FAILED',
    });
    expect(h.inbox.createThreadFromEmail).not.toHaveBeenCalled();
  });

  it('reports safe stages for unexpected inspection and persistence failures', async () => {
    const inspection = harness({
      status: 'accepted',
      message: acceptedMessage,
    });
    inspection.safety.inspect.mockRejectedValueOnce(
      new Error('unsafe provider detail'),
    );
    const inspectionError = await inspection.service
      .capture({
        tenantId: 'tenant-a',
        provider: 'GOOGLE',
        connectorId: 'connector-a',
        ownership: 'ORGANIZATION',
        personalOwnerUserId: null,
        message: envelope,
        assertCurrent: inspection.assertCurrent,
      })
      .catch((caught: unknown) => caught);
    expect(inspectionError).toBeInstanceOf(ConflictException);
    expect((inspectionError as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_INBOUND_SAFETY_FAILED',
    });

    const persistence = harness({
      status: 'accepted',
      message: acceptedMessage,
    });
    persistence.inbox.createThreadFromEmail.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    const persistenceError = await persistence.service
      .capture({
        tenantId: 'tenant-a',
        provider: 'GOOGLE',
        connectorId: 'connector-a',
        ownership: 'ORGANIZATION',
        personalOwnerUserId: null,
        message: envelope,
        assertCurrent: persistence.assertCurrent,
      })
      .catch((caught: unknown) => caught);
    expect(persistenceError).toBeInstanceOf(ConflictException);
    expect((persistenceError as ConflictException).getResponse()).toMatchObject(
      {
        code: 'EMAIL_INBOUND_CAPTURE_PERSIST_FAILED',
      },
    );
  });
});
