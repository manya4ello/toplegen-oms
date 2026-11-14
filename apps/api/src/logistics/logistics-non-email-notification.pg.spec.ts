import { randomUUID } from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { LogisticsService } from './logistics.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres = process.env.BUG162_NOTIFICATION_PG_TESTS === 'true' && testPostgresUrl
  ? describe : describe.skip;

describePostgres('shipment non-email recovery PostgreSQL contract', () => {
  const tenantId = `bug162-notify-${randomUUID()}`;
  const otherTenantId = `bug162-other-${randomUUID()}`;
  const shipmentId = randomUUID();
  // Reservation and provider initiation lock the exact live CRM channel row
  // (52afd8ad, BUG-158), so the selected channels must be real tenant rows.
  const companyId = randomUUID();
  const telegramChannelId = randomUUID();
  const whatsappChannelId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(), tenantId, login: 'bug162@example.test', displayName: 'Notification operator',
    roles: ['logistics_manager'], permissions: ['shipment.write'],
  };
  const otherActor: AuthUser = { ...actor, id: randomUUID() };
  const tenantContext = new TenantContextService({ selectedTenantId: tenantId } as never);
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let messenger: { getConnections: jest.Mock; send: jest.Mock };
  let audit: { recordEvent: jest.Mock };

  function service() {
    const instance = new LogisticsService(
      { hydrateShipmentWorkspace: (value: unknown) => value } as never,
      {} as never,
      { getSalesOrderWorkspace: jest.fn().mockResolvedValue({
        order: { id: randomUUID(), origin: 'direct', status: 'confirmed' },
      }) } as never,
      {} as never, {} as never, {} as never,
      prisma, audit as never, {} as never, messenger as never, tenantContext,
      {} as never,
    );
    (instance as unknown as { shipmentsByTenant: Map<string, Promise<unknown[]>> })
      .shipmentsByTenant.set(tenantId, Promise.resolve([{
        shipment: {
          id: shipmentId, shipmentNo: 'SHP-BUG162', status: 'in_transit',
          etaDate: null, trackingRef: '',
        },
        linkedSalesOrder: { id: randomUUID(), orderNo: 'SO-BUG162' },
        linkedPurchaseOrder: null, loads: [], packaging: [], timeline: [],
      }]));
    (instance as unknown as { resolveCompanyId: () => Promise<string> })
      .resolveCompanyId = async () => companyId;
    (instance as unknown as { loadCustomerChannelsAll: () => Promise<unknown[]> })
      .loadCustomerChannelsAll = async () => [
        { id: telegramChannelId, platform: 'telegram', externalId: 'chat-1' },
        { id: whatsappChannelId, platform: 'whatsapp', externalId: 'chat-2' },
      ];
    return instance;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext);
    await prisma.connectIfConfigured();
    await prisma.logShipment.create({ data: {
      id: shipmentId, tenantId, shipmentNo: `SHP-BUG162-${randomUUID()}`,
      status: 'in_transit', routeLabel: '', logisticsOwner: '', trackingRef: '',
      mode: '', carrierName: '', fromLocation: '', toLocation: '', customsState: '',
      completionSummary: '', nextAction: '', milestonesJson: [], loadsJson: [],
      receiptsJson: [], summaryJson: {}, timelineJson: [],
    } });
    await prisma.crmCompany.create({ data: {
      id: companyId, tenantId, legalName: 'BUG162 Customer', displayName: 'BUG162 Customer',
      channels: { create: [
        { id: telegramChannelId, tenantId, platform: 'telegram', externalId: 'chat-1', capabilities: ['general'] },
        { id: whatsappChannelId, tenantId, platform: 'whatsapp', externalId: 'chat-2', capabilities: ['general'] },
      ] },
    } });
  });

  beforeEach(async () => {
    await prisma.logShipmentNonEmailDelivery.deleteMany({ where: { tenantId, shipmentId } });
    messenger = {
      getConnections: jest.fn().mockReturnValue([{ platform: 'telegram', isActive: true }]),
      send: jest.fn().mockResolvedValue(undefined),
    };
    audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.logShipmentNonEmailDelivery.deleteMany({ where: { tenantId } });
      await prisma.logShipment.deleteMany({ where: { tenantId, id: shipmentId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId, id: companyId } });
      await prisma.$disconnect();
    }
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousAutoConnect === undefined) delete process.env.DATABASE_AUTO_CONNECT;
    else process.env.DATABASE_AUTO_CONNECT = previousAutoConnect;
  });

  it('keeps the first acknowledged channel across audit failure, restart, and same-key replay', async () => {
    const input = { channelIds: [telegramChannelId, whatsappChannelId], message: 'Exact shipment update' };
    audit.recordEvent.mockRejectedValueOnce(new Error('audit write failed'));
    await expect(service().notifyCustomer(shipmentId, input, actor, 'partial-key'))
      .rejects.toThrow('audit write failed');
    const recovered = await service().notifyCustomer(shipmentId, input, actor, 'partial-key');
    expect(recovered.sent.map((row) => row.state)).toEqual(['sent', 'failed_before_submission']);
    expect(messenger.send).toHaveBeenCalledTimes(1);
    expect(await prisma.logShipmentNonEmailDelivery.count({ where: { tenantId, shipmentId } })).toBe(2);
    const lookup = await service().findCustomerNotificationOutcome(shipmentId, input, actor, 'partial-key');
    expect(lookup).toMatchObject({ status: 'recorded', sent: [
      { platform: 'telegram', state: 'sent' },
      { platform: 'whatsapp', state: 'failed_before_submission' },
    ] });
  });

  it('leaves possible provider acceptance unknown and blocks a new-key resend after restart', async () => {
    messenger.send.mockRejectedValueOnce(new Error('connection lost after submission'));
    const input = { channelIds: [telegramChannelId], message: 'Unknown outcome' };
    const first = await service().notifyCustomer(shipmentId, input, actor, 'unknown-key');
    const later = await service().notifyCustomer(shipmentId, input, actor, 'other-key');
    expect(first.sent[0].state).toBe('outcome_unknown');
    expect(later.sent[0].state).toBe('outcome_unknown');
    expect(messenger.send).toHaveBeenCalledTimes(1);
  });

  it('admits one provider submission for concurrent same-key requests', async () => {
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    messenger.send.mockImplementationOnce(async () => { entered(); await held; });
    const input = { channelIds: [telegramChannelId], message: 'Concurrent exact operation' };
    const first = service().notifyCustomer(shipmentId, input, actor, 'parallel-key');
    await started;
    const second = await service().notifyCustomer(shipmentId, input, actor, 'parallel-key');
    expect(second.sent[0].state).toBe('outcome_unknown');
    release();
    expect((await first).sent[0].state).toBe('sent');
    expect(messenger.send).toHaveBeenCalledTimes(1);
  });

  it('rejects account-switch retries before reservation and scopes new model reads to tenant', async () => {
    const before = await prisma.logShipmentNonEmailDelivery.count({ where: { tenantId } });
    await expect(service().notifyCustomer(shipmentId, {
      channelIds: [telegramChannelId], message: 'Old account payload',
    }, otherActor, 'stale-account-key', { tenantId, userId: actor.id }))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(await prisma.logShipmentNonEmailDelivery.count({ where: { tenantId } })).toBe(before);
    const otherTenantRows = await tenantContext.run(otherTenantId, async () =>
      await prisma.$tenant.logShipmentNonEmailDelivery.findMany());
    expect(otherTenantRows).toEqual([]);
    expect(prisma.lastGuardInjection).toMatchObject({
      model: 'LogShipmentNonEmailDelivery', operation: 'findMany', tenantId: otherTenantId,
    });
  });
});
