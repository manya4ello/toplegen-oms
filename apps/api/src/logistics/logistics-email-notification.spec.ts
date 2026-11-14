import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import type { OutboundEmailIdentity } from '../email/outbound-email.types';
import { OutboundEmailGatewayError } from '../email/outbound-email.types';
import { stableStringify } from '../common/idempotency.service';
import { LogisticsService } from './logistics.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const actor: AuthUser = {
  id: '22222222-2222-4222-8222-222222222222',
  tenantId,
  login: 'logistics@example.test',
  displayName: 'Logistics',
  roles: ['logistics_manager'],
  permissions: ['shipment.write', 'email.send'],
};
const sender: OutboundEmailIdentity = {
  id: 'google:33333333-3333-4333-8333-333333333333',
  provider: 'gmail',
  connectionId: '33333333-3333-4333-8333-333333333333',
  actorUserId: actor.id,
  ownership: 'organization',
  fromEmail: 'logistics@example.test',
  displayName: 'Logistics',
  version: '1:2:3:2026-07-18T10:00:00.000Z',
  fingerprint: 'c'.repeat(64),
  authorizationVersion: 'auth-v1',
  authorizationFingerprint: 'd'.repeat(64),
  ready: true,
  reason: null,
};

function harness() {
  let delivery: Record<string, unknown> | null = null;
  const nonEmailDeliveries: Array<Record<string, unknown>> = [];
  const prisma = {
    connectionEnabled: true,
    $transaction: async function<T>(fn: (db: unknown) => Promise<T>) { return fn(this); },
    $queryRaw: jest.fn().mockResolvedValue([]),
    salesOrder: {
      findFirst: jest.fn().mockResolvedValue({ companyId: 'company-1' }),
    },
    crmCompanyChannel: {
      findFirst: jest.fn().mockImplementation(async ({ where }) => ({ ...where })),
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'channel-email',
          platform: 'email',
          externalId: 'buyer@example.test',
          label: 'Buyer',
          capabilities: ['order_status'],
        },
      ]),
    },
    logShipmentNotificationDelivery: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockImplementation(async ({ where }) => {
        if (
          delivery &&
          ['submitting', 'outcome_unknown'].includes(String(delivery.state)) &&
          where.idempotencyKeyHash?.not !== delivery.idempotencyKeyHash
        ) {
          return delivery;
        }
        return null;
      }),
      findUnique: jest.fn().mockImplementation(async () => delivery),
      create: jest.fn().mockImplementation(async ({ data }) => {
        delivery = { id: 'delivery-1', ...data };
        return delivery;
      }),
      updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
        if (!delivery || (where.id && delivery.id !== where.id)) {
          return { count: 0 };
        }
        if (
          where.state === 'submitting' &&
          delivery.state !== 'submitting'
        ) {
          return { count: 0 };
        }
        if (
          where.state?.in &&
          !where.state.in.includes(delivery.state)
        ) {
          return { count: 0 };
        }
        delivery = { ...delivery, ...data };
        return { count: 1 };
      }),
    },
    logShipmentNonEmailDelivery: {
      findFirst: jest.fn().mockImplementation(async ({ where }) =>
        nonEmailDeliveries.find((row) =>
          row.tenantId === where.tenantId && row.actorUserId === where.actorUserId &&
          row.idempotencyKeyHash === where.idempotencyKeyHash,
        ) ?? null),
      findUnique: jest.fn().mockImplementation(async ({ where }) => {
        if (where.activeScopeKey) {
          return nonEmailDeliveries.find((row) => row.activeScopeKey === where.activeScopeKey) ?? null;
        }
        const key = where.tenantId_actorUserId_idempotencyKeyHash_channelId;
        return nonEmailDeliveries.find((row) => row.tenantId === key.tenantId &&
          row.actorUserId === key.actorUserId && row.idempotencyKeyHash === key.idempotencyKeyHash &&
          row.channelId === key.channelId) ?? null;
      }),
      findMany: jest.fn().mockImplementation(async ({ where }) => nonEmailDeliveries.filter((row) =>
        row.tenantId === where.tenantId && row.shipmentId === where.shipmentId &&
        row.actorUserId === where.actorUserId && row.idempotencyKeyHash === where.idempotencyKeyHash,
      )),
      create: jest.fn().mockImplementation(async ({ data }) => {
        const row = { id: `non-email-${nonEmailDeliveries.length + 1}`, errorCode: null, ...data };
        nonEmailDeliveries.push(row);
        return row;
      }),
      updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
        const row = nonEmailDeliveries.find((candidate) => candidate.id === where.id &&
          candidate.state === where.state);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
    },
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const outbound = {
    resolveIdentity: jest.fn().mockResolvedValue(sender),
    send: jest.fn().mockResolvedValue({ providerMessageId: 'provider-1' }),
  };
  const messenger = {
    getConnections: jest.fn().mockReturnValue([{ platform: 'telegram', isActive: true }]),
    send: jest.fn().mockResolvedValue(undefined),
  };
  const sourceOrder = {
    id: '55555555-5555-4555-8555-555555555555',
    origin: 'direct',
    status: 'confirmed',
  };
  const salesOrders = {
    getSalesOrderWorkspace: jest.fn(async (id: string) => {
      if (id !== sourceOrder.id) throw new Error('Unexpected source order');
      return { order: sourceOrder };
    }),
  };
  const workspaceBuilder = { hydrateShipmentWorkspace: jest.fn((value: unknown) => value) };
  const service = new LogisticsService(
    workspaceBuilder as never,
    {} as never,
    salesOrders as never,
    {} as never,
    {} as never,
    {} as never,
    prisma as never,
    audit as never,
    {} as never,
    messenger as never,
    { getTenantId: () => tenantId } as never,
    outbound as never,
  );
  (service as unknown as { shipmentsByTenant: Map<string, Promise<unknown[]>> })
    .shipmentsByTenant.set(
      tenantId,
      Promise.resolve([
        {
          shipment: {
            id: '44444444-4444-4444-8444-444444444444',
            shipmentNo: 'SHP-100',
            status: 'in_transit',
            etaDate: null,
            trackingRef: '',
          },
          linkedSalesOrder: {
            id: '55555555-5555-4555-8555-555555555555',
            orderNo: 'SO-100',
          },
          linkedPurchaseOrder: null,
          loads: [],
          packaging: [],
          timeline: [],
        },
      ]),
    );
  return { service, outbound, messenger, audit, prisma, sourceOrder, salesOrders, workspaceBuilder };
}

describe('LogisticsService explicit customer email sender', () => {
  it.each([
    { origin: 'external_history', status: 'historical_executed' },
    { origin: 'external_history', status: 'confirmed' },
    { origin: 'direct', status: 'historical_executed' },
  ])('refuses historical source %j before notification effects', async (markers) => {
    const { service, outbound, audit, prisma, sourceOrder, salesOrders, workspaceBuilder } = harness();
    Object.assign(sourceOrder, markers);
    const cache = (service as unknown as { shipmentsByTenant: Map<string, Promise<unknown[]>> }).shipmentsByTenant;
    const bucket = cache.get(tenantId)!;
    const before = structuredClone(await bucket);
    await expect(service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      { channelIds: ['channel-email'], message: 'Update', senderIdentityId: sender.id },
      actor,
      'history-refusal',
    )).rejects.toMatchObject({ status: 409 });
    expect(salesOrders.getSalesOrderWorkspace).toHaveBeenCalledWith(sourceOrder.id);
    expect(workspaceBuilder.hydrateShipmentWorkspace).not.toHaveBeenCalled();
    expect(cache.get(tenantId)).toBe(bucket);
    expect(await bucket).toEqual(before);
    expect(outbound.resolveIdentity).not.toHaveBeenCalled();
    expect(outbound.send).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(prisma.salesOrder.findFirst).not.toHaveBeenCalled();
    expect(prisma.crmCompanyChannel.findMany).not.toHaveBeenCalled();
    for (const call of Object.values(prisma.logShipmentNotificationDelivery)) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it('rejects email notification before provider I/O when sender is absent', async () => {
    const { service, outbound } = harness();
    await expect(
      service.notifyCustomer(
        '44444444-4444-4444-8444-444444444444',
        { channelIds: ['channel-email'], message: 'Update' },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(outbound.resolveIdentity).not.toHaveBeenCalled();
    expect(outbound.send).not.toHaveBeenCalled();
  });

  it('sends through the gateway and audits the exact identity snapshot', async () => {
    const { service, outbound, audit } = harness();
    await service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      {
        channelIds: ['channel-email'],
        message: 'Shipment update',
        senderIdentityId: sender.id,
      },
      actor,
      'shipment-notification-1',
    );

    expect(outbound.resolveIdentity).toHaveBeenCalledWith(sender.id, actor);
    expect(outbound.send).toHaveBeenCalledWith(
      expect.objectContaining({
        identityId: sender.id,
        to: 'buyer@example.test',
        expectedIdentity: expect.objectContaining({
          fingerprint: sender.fingerprint,
          authorizationFingerprint: sender.authorizationFingerprint,
        }),
        rfcMessageId: expect.stringContaining('shipment-'),
      }),
      actor,
    );
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({
          senderIdentity: expect.objectContaining({ id: sender.id }),
        }),
      }),
    );
  });

  it('exposes an unknown provider outcome and blocks a blind send with a new key', async () => {
    const { service, outbound } = harness();
    outbound.send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'GMAIL_SEND_OUTCOME_UNKNOWN',
        'Submission outcome is unknown',
      ),
    );

    const first = await service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      {
        channelIds: ['channel-email'],
        message: 'Shipment update',
        senderIdentityId: sender.id,
      },
      actor,
      'shipment-notification-unknown-1',
    );
    const blocked = await service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      {
        channelIds: ['channel-email'],
        message: 'Shipment update',
        senderIdentityId: sender.id,
      },
      actor,
      'shipment-notification-unknown-2',
    );

    expect(first.sent[0]).toMatchObject({
      ok: false,
      state: 'outcome_unknown',
      rfcMessageId: expect.stringContaining('shipment-'),
    });
    expect(blocked.sent[0]).toMatchObject({
      ok: false,
      state: 'outcome_unknown',
    });
    expect(outbound.send).toHaveBeenCalledTimes(1);
  });

  it('does not bypass an unknown delivery by selecting another sender', async () => {
    const { service, outbound, prisma } = harness();
    outbound.send.mockRejectedValueOnce(
      new OutboundEmailGatewayError(
        'outcome_unknown',
        'GMAIL_SEND_OUTCOME_UNKNOWN',
        'Submission outcome is unknown',
      ),
    );

    await service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      {
        channelIds: ['channel-email'],
        message: 'Shipment update',
        senderIdentityId: sender.id,
      },
      actor,
      'shipment-notification-sender-a',
    );
    outbound.resolveIdentity.mockResolvedValue({
      ...sender,
      id: 'google:77777777-7777-4777-8777-777777777777',
      connectionId: '77777777-7777-4777-8777-777777777777',
    });

    const blocked = await service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      {
        channelIds: ['channel-email'],
        message: 'Shipment update',
        senderIdentityId: 'google:77777777-7777-4777-8777-777777777777',
      },
      actor,
      'shipment-notification-sender-b',
    );

    expect(blocked.sent[0]).toMatchObject({ state: 'outcome_unknown' });
    expect(outbound.send).toHaveBeenCalledTimes(1);
    expect(prisma.logShipmentNotificationDelivery.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ senderIdentityId: expect.anything() }),
      }),
    );
  });

  it('turns a concurrent active-scope uniqueness race into a safe unknown result', async () => {
    const { service, outbound, prisma } = harness();
    prisma.logShipmentNotificationDelivery.findFirst.mockResolvedValue(null);
    prisma.logShipmentNotificationDelivery.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('scope conflict', {
        code: 'P2002',
        clientVersion: '6.19.2',
      }),
    );
    prisma.logShipmentNotificationDelivery.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'concurrent-delivery',
        rfcMessageId: '<shipment-concurrent@toplegen.local>',
      });

    const result = await service.notifyCustomer(
      '44444444-4444-4444-8444-444444444444',
      {
        channelIds: ['channel-email'],
        message: 'Shipment update',
        senderIdentityId: sender.id,
      },
      actor,
      'shipment-notification-concurrent',
    );

    expect(result.sent[0]).toMatchObject({
      state: 'outcome_unknown',
      rfcMessageId: '<shipment-concurrent@toplegen.local>',
    });
    expect(outbound.send).not.toHaveBeenCalled();
  });
});

describe('LogisticsService non-email notification recovery', () => {
  const shipmentId = '44444444-4444-4444-8444-444444444444';

  it('does not resubmit a sent channel when a later audit failure prevents the whole-request receipt', async () => {
    const { service, prisma, messenger, audit } = harness();
    prisma.crmCompanyChannel.findMany.mockResolvedValue([
      { id: 'channel-telegram', platform: 'telegram', externalId: 'chat-1', capabilities: ['order_status'] },
      { id: 'channel-whatsapp', platform: 'whatsapp', externalId: 'chat-2', capabilities: ['order_status'] },
    ]);
    audit.recordEvent.mockRejectedValueOnce(new Error('audit unavailable after partial send'));
    const input = { channelIds: ['channel-telegram', 'channel-whatsapp'], message: 'Shipment update' };

    await expect(service.notifyCustomer(shipmentId, input, actor, 'partial-send-1'))
      .rejects.toThrow('audit unavailable after partial send');
    const recovered = await service.notifyCustomer(shipmentId, input, actor, 'partial-send-1');

    expect(recovered.sent).toMatchObject([
      { platform: 'telegram', state: 'sent' },
      { platform: 'whatsapp', state: 'failed_before_submission' },
    ]);
    expect(messenger.send).toHaveBeenCalledTimes(1);
    expect(messenger.send).toHaveBeenCalledWith('telegram', 'chat-1', 'Shipment update');
  });

  it('treats a provider rejection after invocation as unknown and blocks a different-key resend', async () => {
    const { service, prisma, messenger } = harness();
    prisma.crmCompanyChannel.findMany.mockResolvedValue([
      { id: 'channel-telegram', platform: 'telegram', externalId: 'chat-1', capabilities: ['order_status'] },
    ]);
    messenger.send.mockRejectedValueOnce(new Error('connection reset after provider acceptance'));
    const input = { channelIds: ['channel-telegram'], message: 'Shipment update' };

    const first = await service.notifyCustomer(shipmentId, input, actor, 'unknown-send-1');
    const later = await service.notifyCustomer(shipmentId, input, actor, 'unknown-send-2');

    expect(first.sent[0]).toMatchObject({ platform: 'telegram', state: 'outcome_unknown', ok: false });
    expect(later.sent[0]).toMatchObject({ platform: 'telegram', state: 'outcome_unknown', ok: false });
    expect(messenger.send).toHaveBeenCalledTimes(1);
  });

  it('rejects a same-key replay after the selected channel recipient changes', async () => {
    const { service, prisma, messenger } = harness();
    prisma.crmCompanyChannel.findMany.mockResolvedValue([{ id: 'channel-telegram', platform: 'telegram', externalId: 'chat-old' }]);
    const input = { channelIds: ['channel-telegram'], message: 'Exact notification' };
    await service.notifyCustomer(shipmentId, input, actor, 'recipient-key');
    prisma.crmCompanyChannel.findMany.mockResolvedValue([{ id: 'channel-telegram', platform: 'telegram', externalId: 'chat-new' }]);
    await expect(service.notifyCustomer(shipmentId, input, actor, 'recipient-key'))
      .rejects.toMatchObject({ status: 409 });
    await expect(service.findCustomerNotificationOutcome(shipmentId, input, actor, 'recipient-key'))
      .rejects.toMatchObject({ status: 409 });
    expect(messenger.send).toHaveBeenCalledTimes(1);
  });
});

describe('shipment email notification outcome lookup', () => {
  it('does not confirm an email-only changed message or channel selection under the same key', async () => {
    const { service, prisma } = harness();
    const text = 'Original exact message';
    const requestHash = createHash('sha256').update(stableStringify({
      shipmentId: '44444444-4444-4444-8444-444444444444',
      channelId: 'channel-email', recipient: 'buyer@example.test', text,
      sender: {
        provider: sender.provider, connectionId: sender.connectionId,
        fromEmail: sender.fromEmail, displayName: sender.displayName,
        version: sender.version, fingerprint: sender.fingerprint,
        ownership: sender.ownership,
        authorizationVersion: sender.authorizationVersion,
        authorizationFingerprint: sender.authorizationFingerprint,
      },
    })).digest('hex');
    prisma.logShipmentNotificationDelivery.findMany.mockResolvedValue([{
      channelId: 'channel-email', recipient: 'buyer@example.test',
      senderIdentityId: sender.id, requestHash, state: 'sent',
      rfcMessageId: '<original@toplegen.local>', errorCode: null,
    }]);
    const original = await service.findCustomerNotificationOutcome(
      '44444444-4444-4444-8444-444444444444',
      { channelIds: ['channel-email'], message: text, senderIdentityId: sender.id }, actor, 'email-key');
    expect(original).toMatchObject({ status: 'recorded', sent: [{ state: 'sent' }] });
    const changed = await service.findCustomerNotificationOutcome(
      '44444444-4444-4444-8444-444444444444',
      { channelIds: ['channel-email'], message: 'Changed message', senderIdentityId: sender.id }, actor, 'email-key');
    expect(changed).toEqual({ status: 'pending', sent: [] });
    const changedSelection = await service.findCustomerNotificationOutcome(
      '44444444-4444-4444-8444-444444444444',
      { channelIds: ['channel-email', 'not-sent-channel'], message: text, senderIdentityId: sender.id }, actor, 'email-key');
    expect(changedSelection.status).toBe('pending');
  });
});


describe('BUG-158 exact logistics channel admission', () => {
  it.each(['telegram', 'email'])('does not submit stale erased %s target', async platform => {
    const { service, prisma, messenger, outbound } = harness();
    prisma.crmCompanyChannel.findFirst.mockResolvedValueOnce(null);
    const dispatch = service as unknown as { dispatchToChannel: (platform: string, recipient: string, text: string, context: undefined, id: string) => Promise<unknown> };
    await expect(dispatch.dispatchToChannel(platform, 'old@example.test', 'Synthetic', undefined, 'selected-channel')).rejects.toThrow('CHANNEL_CHANGED_OR_ERASED');
    expect(messenger.send).not.toHaveBeenCalled(); expect(outbound.send).not.toHaveBeenCalled();
  });
});
