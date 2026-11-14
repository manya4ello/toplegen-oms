import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { MessengerController } from './messenger.controller';
import { MessengerService, type MessengerConnectionRecord, type MessengerUserLinkRecord } from './messenger.service';
import { TelegramAdapter } from './telegram.adapter';
import type { IMessengerAdapter } from './messenger.interface';
import { buildMessengerStart, buildMessengerUnlinked, buildMessengerHelp, buildMessengerStatusMessages } from './messenger.i18n';

const pg = process.env.FEAT119_PG_TESTS === 'true' ? describe : describe.skip;
pg('FEAT119 native webhook first contact, synthetic outbound only', () => {
  const context = new TenantContextService(), tenantId = randomUUID(), otherTenantId = randomUUID();
  const connectorId = randomUUID(), peer = String(Math.floor(Math.random() * 1e9) + 1e9);
  const oldSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  let base: PrismaService, service: MessengerService, app: INestApplication;
  const send = jest.fn().mockResolvedValue(undefined);
  const inbox = jest.fn().mockImplementation(async () => ({ tenantId: context.getTenantId() }));
  let sequence = 1;
  // Cache setup only: native parser, service, scoped PG reads and controller stay real.
  const state = () => service as unknown as { adapters: Map<string, IMessengerAdapter>; connections: MessengerConnectionRecord[]; userLinks: MessengerUserLinkRecord[] };
  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Owned isolated PG and tenant guard required');
    const url = new URL(process.env.TEST_POSTGRES_URL);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Loopback PG only');
    process.env.TELEGRAM_WEBHOOK_SECRET = 'synthetic-feat119-webhook-secret';
    base = new PrismaService(context); await base.connectIfConfigured();
    for (const id of [tenantId, otherTenantId]) await base.tenant.create({ data: { id, slug: `feat119-${id}`, name: 'Synthetic first contact', isTestTenant: true, trialEndsAt: new Date('2030-01-01'), defaultLocale: 'en' } });
    await base.messengerUserLink.create({ data: { tenantId, platform: 'telegram', platformUserId: peer } });
    await base.salesRfq.create({ data: { tenantId: otherTenantId, rfqNo: `PRIVATE-${tenantId}`, requesterCompanyName: 'Foreign synthetic', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() } });
    const adapter = new TelegramAdapter(undefined, connectorId);
    jest.spyOn(adapter, 'sendMessage').mockImplementation(send);
    service = new MessengerService(wrapPrismaServiceWithTenantGuard(base), { createFromMessenger: inbox } as never, context);
    jest.spyOn(service, 'onModuleInit').mockResolvedValue(undefined); // No registration/provider boot in this harness.
    state().adapters.set('telegram', adapter);
    state().connections = [{ id: connectorId, tenantId, platform: 'telegram', botToken: null, webhookUrl: null, isActive: true }];
    state().userLinks = await base.messengerUserLink.findMany({ where: { tenantId } });
    const module = await Test.createTestingModule({ controllers: [MessengerController], providers: [{ provide: MessengerService, useValue: service }] })
      // Unused protected settings routes fail closed here; actual auth proof lives in browser/API harness.
      .overrideGuard(AuthGuard).useValue({ canActivate: () => false })
      .overrideGuard(PermissionsGuard).useValue({ canActivate: () => false }).compile();
    app = module.createNestApplication(); await app.init();
  });
  afterAll(async () => {
    await app?.close();
    if (base) {
      await base.salesRfq.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
      await base.messengerUserLink.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
      await base.emailSecurityState.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
      await base.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } }); await base.$disconnect();
    }
    if (oldSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = oldSecret;
    jest.restoreAllMocks();
  });
  beforeEach(() => { send.mockClear(); inbox.mockClear(); });
  function post(text: string, sender = peer, locale = 'en', secret = 'synthetic-feat119-webhook-secret') {
    return request(app.getHttpServer()).post('/messenger/webhook/telegram').set('x-telegram-bot-api-secret-token', secret).send({ update_id: sequence++, message: { message_id: sequence++, date: 1700000000, chat: { id: Number(sender), type: 'private' }, from: { id: Number(sender), first_name: 'Synthetic', language_code: locale }, text } });
  }
  it('rejects a missing secret without outbound or Inbox', async () => {
    const result=await request(app.getHttpServer()).post('/messenger/webhook/telegram').send({update_id:999,message:{message_id:999,date:1700000000,chat:{id:Number(peer),type:'private'},text:'/start'}});
    expect(result.body.ok).toBe(false); expect(send).not.toHaveBeenCalled();expect(inbox).not.toHaveBeenCalled();
  });
  it('returns own RFQ status while foreign equal-number evidence stays excluded', async () => {
    const no=`PRIVATE-${tenantId}`;
    await base.salesRfq.create({data:{tenantId,rfqNo:no,requesterCompanyName:'Own synthetic',responsibleUserName:'Synthetic',status:'new',receivedAt:new Date(),nextAction:'OWN_SYNTHETIC_ACTION'}});
    await post(`/status ${no}`);
    expect(send).toHaveBeenLastCalledWith(peer,`${buildMessengerStatusMessages('en').rfqHeading} ${no}\n${buildMessengerStatusMessages('en').statusLabel} new\n${buildMessengerStatusMessages('en').nextActionLabel} OWN_SYNTHETIC_ACTION`);
    expect(inbox).not.toHaveBeenCalled();
  });
  it('inactive persisted sender is not linked after cache reload',async()=>{
    await base.messengerUserLink.updateMany({where:{tenantId,platformUserId:peer},data:{isActive:false}});
    state().userLinks=await base.messengerUserLink.findMany({where:{tenantId}});
    expect((await post('/start')).body.reason).toBe('sender_not_linked');
    expect(send).toHaveBeenLastCalledWith(peer,buildMessengerUnlinked('en'));expect(inbox).not.toHaveBeenCalled();
  });
  it('unknown sender language without connector falls back without business data',async()=>{
    state().connections=[];
    const unknown=String(Number(peer)+99);
    expect((await post('/start',unknown,'zz')).body.reason).toBe('sender_not_linked');
    expect(send).toHaveBeenLastCalledWith(unknown,buildMessengerUnlinked('ru'));expect(inbox).not.toHaveBeenCalled();
  });
});

// Moved from messenger-first-contact.pg.spec.ts.
const describeFirstContactPg = process.env.FEAT119_PG_TESTS === 'true' ? describe : describe.skip;
describeFirstContactPg('FEAT119 native webhook first contact, synthetic outbound only', () => {
  const context = new TenantContextService(), tenantId = randomUUID(), otherTenantId = randomUUID();
  const connectorId = randomUUID(), peer = String(Math.floor(Math.random() * 1e9) + 1e9);
  const oldSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  let base: PrismaService, service: MessengerService, app: INestApplication;
  const send = jest.fn().mockResolvedValue(undefined);
  const inbox = jest.fn().mockImplementation(async () => ({ tenantId: context.getTenantId() }));
  let sequence = 1;
  // Cache setup only: native parser, service, scoped PG reads and controller stay real.
  const state = () => service as unknown as { adapters: Map<string, IMessengerAdapter>; connections: MessengerConnectionRecord[]; userLinks: MessengerUserLinkRecord[] };
  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Owned isolated PG and tenant guard required');
    const url = new URL(process.env.TEST_POSTGRES_URL);
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Loopback PG only');
    process.env.TELEGRAM_WEBHOOK_SECRET = 'synthetic-feat119-webhook-secret';
    base = new PrismaService(context); await base.connectIfConfigured();
    for (const id of [tenantId, otherTenantId]) await base.tenant.create({ data: { id, slug: `feat119-${id}`, name: 'Synthetic first contact', isTestTenant: true, trialEndsAt: new Date('2030-01-01'), defaultLocale: 'en' } });
    await base.messengerUserLink.create({ data: { tenantId, platform: 'telegram', platformUserId: peer } });
    await base.salesRfq.create({ data: { tenantId: otherTenantId, rfqNo: `PRIVATE-${tenantId}`, requesterCompanyName: 'Foreign synthetic', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() } });
    const adapter = new TelegramAdapter(undefined, connectorId);
    jest.spyOn(adapter, 'sendMessage').mockImplementation(send);
    service = new MessengerService(wrapPrismaServiceWithTenantGuard(base), { createFromMessenger: inbox } as never, context);
    jest.spyOn(service, 'onModuleInit').mockResolvedValue(undefined); // No registration/provider boot in this harness.
    state().adapters.set('telegram', adapter);
    state().connections = [{ id: connectorId, tenantId, platform: 'telegram', botToken: null, webhookUrl: null, isActive: true }];
    state().userLinks = await base.messengerUserLink.findMany({ where: { tenantId } });
    const module = await Test.createTestingModule({ controllers: [MessengerController], providers: [{ provide: MessengerService, useValue: service }] })
      // Unused protected settings routes fail closed here; actual auth proof lives in browser/API harness.
      .overrideGuard(AuthGuard).useValue({ canActivate: () => false })
      .overrideGuard(PermissionsGuard).useValue({ canActivate: () => false }).compile();
    app = module.createNestApplication(); await app.init();
  });
  afterAll(async () => {
    await app?.close();
    if (base) {
      await base.salesRfq.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
      await base.messengerUserLink.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
      await base.emailSecurityState.deleteMany({ where: { tenantId: { in: [tenantId, otherTenantId] } } });
      await base.tenant.deleteMany({ where: { id: { in: [tenantId, otherTenantId] } } }); await base.$disconnect();
    }
    if (oldSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = oldSecret;
    jest.restoreAllMocks();
  });
  beforeEach(() => { send.mockClear(); inbox.mockClear(); });
  function post(text: string, sender = peer, locale = 'en', secret = 'synthetic-feat119-webhook-secret') {
    return request(app.getHttpServer()).post('/messenger/webhook/telegram').set('x-telegram-bot-api-secret-token', secret).send({ update_id: sequence++, message: { message_id: sequence++, date: 1700000000, chat: { id: Number(sender), type: 'private' }, from: { id: Number(sender), first_name: 'Synthetic', language_code: locale }, text } });
  }
  it('rejects bad secret before parser effects', async () => {
    const result = await post('/start', peer, 'en', 'wrong'); expect(result.body.ok).toBe(false); expect(send).not.toHaveBeenCalled(); expect(inbox).not.toHaveBeenCalled();
  });
  it.each(['ru', 'en', 'he'] as const)('uses owned tenant locale %s for linked and unknown sender', async locale => {
    await base.tenant.update({ where: { id: tenantId }, data: { defaultLocale: locale } });
    expect((await post('/start', peer, 'de')).body.ok).toBe(true);
    expect(send).toHaveBeenLastCalledWith(peer, buildMessengerStart(locale));
    const unknown = String(Number(peer) + 10);
    expect((await post('/start', unknown, 'de')).body.reason).toBe('sender_not_linked');
    expect(send).toHaveBeenLastCalledWith(unknown, buildMessengerUnlinked(locale)); expect(inbox).not.toHaveBeenCalled();
  });
  it('help/fallback are equal, foreign status is not disclosed and ordinary message enters its tenant', async () => {
    await base.tenant.update({ where: { id: tenantId }, data: { defaultLocale: 'en' } });
    for (const command of ['/help', '/unknown']) { await post(command); expect(send).toHaveBeenLastCalledWith(peer, buildMessengerHelp('en')); }
    await post('/status'); expect(send).toHaveBeenLastCalledWith(peer, buildMessengerStatusMessages('en').numberRequired);
    await post(`/status PRIVATE-${tenantId}`); expect(send).toHaveBeenLastCalledWith(peer, `${buildMessengerStatusMessages('en').notFound} PRIVATE-${tenantId}`);
    await post('Synthetic employee input'); expect(inbox).toHaveBeenCalledTimes(1); expect(await inbox.mock.results[0]!.value).toEqual({ tenantId });
  });
  it('shared ambiguous links and portal payload do not create inbox content', async () => {
    state().connections = [];
    await base.messengerUserLink.create({ data: { tenantId: otherTenantId, platform: 'telegram', platformUserId: peer } });
    expect((await post('/start')).body.reason).toBe('sender_link_ambiguous');
    expect((await post('/start portal_synthetic')).body.reason).toBe('portal_binding_required'); expect(inbox).not.toHaveBeenCalled();
  });
});
