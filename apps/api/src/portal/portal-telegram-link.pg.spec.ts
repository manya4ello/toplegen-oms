import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { encryptCredentials, decryptCredentials } from '../integrations/config/credentials.util';
import { TelegramAdapter } from '../messenger/telegram.adapter';
import { TelegramBindingService } from '../messenger/telegram-binding.service';
import { PortalTelegramLinkService } from './portal-telegram-link.service';
import type { PortalPrincipal } from './portal-auth.service';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const describePg = process.env.FEAT106_TELEGRAM_PG_TESTS === 'true' ? describe : describe.skip;
describePg('portal Telegram linking on PostgreSQL (Telegram calls stubbed)', () => {
  const context = new TenantContextService();
  const tenantId = randomUUID(), userId = randomUUID(), companyId = randomUUID();
  const p: PortalPrincipal = { portalUserId: userId, activeTenantId: tenantId, allTenantIds: [tenantId], companyId, companyName: 'Synthetic', name: 'Synthetic', email: `${userId}@example.test`, lang: 'en', canPlaceOrders: false };
  let base: PrismaService, prisma: PrismaService, bindings: TelegramBindingService, links: PortalTelegramLinkService;
  let oldSecret: string | undefined, oldUrl: string | undefined;
  const run = <T>(work: () => T) => context.run(tenantId, work);
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires isolated PostgreSQL with tenant guard');
    oldSecret = process.env.INTEGRATION_SECRET; oldUrl = process.env.TELEGRAM_WEBHOOK_URL;
    process.env.INTEGRATION_SECRET = 'synthetic-feat106-encryption-secret-only'; process.env.TELEGRAM_WEBHOOK_URL = 'https://synthetic.example.test/messenger/webhook/telegram';
    jest.spyOn(TelegramAdapter.prototype, 'getIdentity').mockResolvedValue({ id: `bot-${tenantId}`, username: 'SyntheticTestBot' });
    jest.spyOn(TelegramAdapter.prototype, 'setWebhook').mockResolvedValue(undefined);
    jest.spyOn(TelegramAdapter.prototype, 'sendMessage').mockResolvedValue(undefined);
    base = new PrismaService(context); await base.connectIfConfigured(); prisma = wrapPrismaServiceWithTenantGuard(base);
    await base.tenant.create({ data: { id: tenantId, slug: `telegram-${tenantId}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.portalUser.create({ data: { id: userId, email: p.email, name: 'Synthetic' } });
    await base.portalUserTenant.create({ data: { portalUserId: userId, tenantId, companyId, status: 'active', telegramChatId: 'legacy-arbitrary' } });
    await base.messengerConnection.create({ data: { tenantId, platform: 'telegram', botToken: encryptCredentials({ botToken: '123456:synthetic-token' }) } });
    bindings = new TelegramBindingService(prisma, context); links = new PortalTelegramLinkService(prisma, context, bindings);
  });
  afterAll(async () => {
    if (base) {
      await base.portalTelegramChallenge.deleteMany({ where: { tenantId } }); await base.portalTelegramBinding.deleteMany({ where: { tenantId } });
      await base.portalUserTenant.deleteMany({ where: { tenantId } }); await base.portalUser.deleteMany({ where: { id: userId } });
      await base.messengerConnection.deleteMany({ where: { tenantId } }); await base.emailSecurityState.deleteMany({ where: { tenantId } });
      await base.tenant.deleteMany({ where: { id: tenantId } }); await base.$disconnect();
    }
    if (oldSecret === undefined) delete process.env.INTEGRATION_SECRET; else process.env.INTEGRATION_SECRET = oldSecret;
    if (oldUrl === undefined) delete process.env.TELEGRAM_WEBHOOK_URL; else process.env.TELEGRAM_WEBHOOK_URL = oldUrl;
    jest.restoreAllMocks();
  });
  async function callback(url: string, chatId = 42, overrides: Record<string, unknown> = {}) {
    const binding = await base.portalTelegramBinding.findUniqueOrThrow({ where: { tenantId } });
    const secret = decryptCredentials<{ secret: string }>(binding.secretCipher).secret;
    const start = new URL(url).searchParams.get('start');
    return links.candidate(binding.id, secret, { message: { text: `/start ${start}`, chat: { id: chatId, type: 'private' }, from: { id: chatId, first_name: '<Synthetic>' }, ...overrides } });
  }
  it('never sends to legacy IDs; requires exact candidate then survives restart without legacy overwrite', async () => {
    await bindings.sendVerified(tenantId, (await base.portalUserTenant.findFirstOrThrow({ where: { tenantId } })).id, companyId, 'Synthetic');
    expect(TelegramAdapter.prototype.sendMessage).not.toHaveBeenCalled();
    const start = await run(() => links.start(p));
    const stored = await base.portalTelegramChallenge.findUniqueOrThrow({ where: { id: start.challengeId } });
    expect(JSON.stringify(stored)).not.toContain(new URL(start.url).searchParams.get('start'));
    await callback(start.url);
    const candidate = (await run(() => links.status(p))).challenge;
    expect(candidate?.candidate?.chatId).toBe('42');
    await expect(run(() => links.confirm(p, start.challengeId, 999))).rejects.toMatchObject({ status: 409 });
    await run(() => links.confirm(p, start.challengeId, 1));
    expect((await run(() => links.status(p))).connected).toBe(true);
    const membership = await base.portalUserTenant.findFirstOrThrow({ where: { tenantId } });
    await bindings.sendVerified(tenantId, membership.id, companyId, 'Synthetic');
    expect(TelegramAdapter.prototype.sendMessage).toHaveBeenCalledTimes(1);
    bindings = new TelegramBindingService(prisma, context); links = new PortalTelegramLinkService(prisma, context, bindings);
    expect((await run(() => links.status(p))).connected).toBe(false);
    await bindings.register(tenantId, '123456:synthetic-token', false);
    expect((await run(() => links.status(p))).connected).toBe(true);
    expect(TelegramAdapter.prototype.setWebhook).toHaveBeenLastCalledWith(expect.stringContaining('/messenger/webhook/telegram/'), expect.any(String));
    await run(() => links.disconnect(p));
    await expect(run(() => links.confirm(p, start.challengeId, 1))).rejects.toMatchObject({ status: 409 });
  });
  it('serializes conflicting callbacks and fences group, expired and suspended candidates', async () => {
    const start = await run(() => links.start(p));
    await expect(callback(start.url, 42, { chat: { id: 42, type: 'group' } })).rejects.toMatchObject({ status: 403 });
    const results = await Promise.allSettled([callback(start.url, 42), callback(start.url, 43)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    await base.portalTelegramChallenge.update({ where: { id: start.challengeId }, data: { expiresAt: new Date(0) } });
    await expect(run(() => links.confirm(p, start.challengeId, 1))).rejects.toMatchObject({ status: 409 });
    const fresh = await run(() => links.start(p));
    await base.portalUserTenant.updateMany({ where: { tenantId }, data: { status: 'suspended' } });
    await expect(callback(fresh.url)).rejects.toMatchObject({ status: 403 });
    await base.portalUserTenant.updateMany({ where: { tenantId }, data: { status: 'active' } });
  });
  it('fails closed after registration failure despite durable binding', async () => {
    jest.mocked(TelegramAdapter.prototype.setWebhook).mockRejectedValueOnce(new Error('synthetic offline'));
    await expect(bindings.register(tenantId, '123456:synthetic-token', false)).rejects.toMatchObject({ status: 503 });
    expect(await bindings.current(tenantId)).toBeNull();
  });

  it('confirms exactly once across process restarts and fences a disconnect that races a send', async () => {
    const start = await run(() => links.start(p)); await callback(start.url);

    const execute = promisify(execFile);
    const child = `
      const {PrismaService}=require('./dist/database/prisma.service');
      const {wrapPrismaServiceWithTenantGuard}=require('./dist/database/tenant-guard.proxy');
      const {TenantContextService}=require('./dist/common/tenant-context.service');
      const {TelegramAdapter}=require('./dist/messenger/telegram.adapter');
      const {TelegramBindingService}=require('./dist/messenger/telegram-binding.service');
      const {PortalTelegramLinkService}=require('./dist/portal/portal-telegram-link.service');
      const data=JSON.parse(process.env.U4_SYNTHETIC_PAYLOAD);
      TelegramAdapter.prototype.getIdentity=async()=>({id:'bot-'+data.p.activeTenantId,username:'SyntheticTestBot'});
      TelegramAdapter.prototype.setWebhook=async()=>{};
      (async()=>{const context=new TenantContextService();const base=new PrismaService(context);await base.connectIfConfigured();
      try {const prisma=wrapPrismaServiceWithTenantGuard(base);const b=new TelegramBindingService(prisma,context);const l=new PortalTelegramLinkService(prisma,context,b);
      if(await b.current(data.p.activeTenantId))throw Error('Readiness survived process unexpectedly');
      await b.register(data.p.activeTenantId,'123456:synthetic-token',false);
      let outcome;try {await l.confirm(data.p,data.id,1);outcome='confirmed';}catch(e){outcome=e.status;}
      const status=await l.status(data.p);console.log('PROOF:'+JSON.stringify({pid:process.pid,outcome,connected:status.connected}));
      }finally{await base.$disconnect();}})().catch(e=>{console.error(e.message);process.exitCode=1;});`;
    const payload = JSON.stringify({ p, id: start.challengeId });
    const first = await execute(process.execPath, ['-e', child], { env: { ...process.env, U4_SYNTHETIC_PAYLOAD: payload } });
    const second = await execute(process.execPath, ['-e', child], { env: { ...process.env, U4_SYNTHETIC_PAYLOAD: payload } });
    const decode = (output: string) => JSON.parse(output.split('PROOF:')[1]!.trim());
    const a=decode(first.stdout), b=decode(second.stdout);
    expect(a).toMatchObject({outcome:'confirmed',connected:true}); expect(b).toMatchObject({outcome:409,connected:true}); expect(a.pid).not.toBe(b.pid);
    const member=await base.portalUserTenant.findFirstOrThrow({where:{tenantId}});
    let signal!:()=>void, release!:()=>void;
    const entered=new Promise<void>(resolve=>{signal=resolve;}); const hold=new Promise<void>(resolve=>{release=resolve;});
    jest.mocked(TelegramAdapter.prototype.sendMessage).mockImplementationOnce(async()=>{signal();await hold;});
    const sending=bindings.sendVerified(tenantId,member.id,companyId,'Synthetic held send'); await entered;
    const disconnect=run(()=>links.disconnect(p)); release(); await Promise.all([sending,disconnect]);
    const count=jest.mocked(TelegramAdapter.prototype.sendMessage).mock.calls.length;
    await bindings.sendVerified(tenantId,member.id,companyId,'Must not send');
    expect(TelegramAdapter.prototype.sendMessage).toHaveBeenCalledTimes(count);
    expect((await run(()=>links.status(p))).connected).toBe(false);
    await expect(callback(start.url)).rejects.toMatchObject({status:409});
  });
  it('rejects another tenant bot binding and the legacy secret even with a valid nonce', async () => {
    const start=await run(()=>links.start(p)); const other=randomUUID();
    try {
      await base.tenant.create({data:{id:other,slug:`u4-other-${other}`,name:'Synthetic other',trialEndsAt:new Date('2030-01-01'),isTestTenant:true}});
      await base.messengerConnection.create({data:{tenantId:other,platform:'telegram',botToken:encryptCredentials({botToken:'987654:synthetic-other'}),isActive:true}});
      jest.mocked(TelegramAdapter.prototype.getIdentity).mockResolvedValueOnce({id:`bot-${other}`,username:'OtherSyntheticBot'});
      await bindings.register(other,'987654:synthetic-other',true);
      const foreign=await base.portalTelegramBinding.findUniqueOrThrow({where:{tenantId:other}});
      const original=await base.portalTelegramBinding.findUniqueOrThrow({where:{tenantId}});
      const body={message:{text:`/start ${new URL(start.url).searchParams.get('start')}`,chat:{id:42,type:'private'},from:{id:42}}};
      await expect(links.candidate(foreign.id,decryptCredentials<{secret:string}>(foreign.secretCipher).secret,body)).rejects.toMatchObject({status:403});
      await expect(links.candidate(original.id,'synthetic-legacy-secret',body)).rejects.toMatchObject({status:403});
      expect((await base.portalTelegramChallenge.findUniqueOrThrow({where:{id:start.challengeId}})).state).toBe('pending');
    } finally {
      await base.portalTelegramBinding.deleteMany({where:{tenantId:other}});await base.messengerConnection.deleteMany({where:{tenantId:other}});
      await base.emailSecurityState.deleteMany({where:{tenantId:other}});await base.tenant.deleteMany({where:{id:other}});
    }
  });
});
