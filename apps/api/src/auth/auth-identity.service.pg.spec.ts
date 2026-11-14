import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { AuthService } from './auth.service';
import { AuthIdentityService } from './auth-identity.service';
import { PiiErasureService } from '../pii-erasure/pii-erasure.service';
import { hashPassword } from './auth.seed';
import type { AuthUser } from './auth.types';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import request from 'supertest';
import { AuthIdentityAdminController, AuthIdentityConfirmationController } from './auth-identity.controller';
import { AuthGuard } from './auth.guard';
import { PermissionsGuard } from './permissions.guard';
import { ClientIpThrottlerGuard } from '../security/client-ip-throttler.guard';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { seedRecoveryCredentials } from '../../test/helpers/recovery-credentials';

jest.setTimeout(45_000);
const pg = process.env.FEAT058_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
pg('employee login and email change lifecycle on PostgreSQL with a captured mail provider', () => {
  const tenantId = randomUUID(), actorId = randomUUID(), password = 'Synthetic-identity-password-058!';
  const context = new TenantContextService();
  const profile = { isSingleCompany: false, assertTenantAllowed: jest.fn() };
  const actor = { id: actorId, tenantId, login: 'synthetic-admin', displayName: 'Admin', roles: ['system_admin'], permissions: ['users.manage'] } as AuthUser;
  const old = { auto: process.env.DATABASE_AUTO_CONNECT, secret: process.env.AUTH_SESSION_SECRET, resend: process.env.RESEND_API_KEY };
  let db: PrismaService, auth: AuthService, service: AuthIdentityService, audit: AuditService;
  let fetchSpy: jest.SpyInstance;
  const delivered: Array<{ to: string[]; html: string }> = [];
  const makeAuth = () => new AuthService(db, audit, {} as never, context,
    { check: jest.fn().mockResolvedValue({ locked: false }), record: jest.fn() } as never, {} as never, undefined, profile as never);
  const newService = () => new AuthIdentityService(db, makeAuth(), audit, context, profile as never);
  const input = (expectedVersion: number, value?: string) => ({ expectedVersion, value, confirmed: true, reason: 'employee_request' });
  async function employee() {
    const id = randomUUID();
    return db.authUser.create({ data: { id, tenantId, login: `legacy-${id}`, email: `${id}@old.example.test`, displayName: 'Synthetic employee', rolesJson: ['sales_manager'], passwordHash: hashPassword(password) } });
  }
  function capturedToken(email: string) {
    const mail = [...delivered].reverse().find(m => m.to.includes(email) && m.html.includes('#token='));
    const token = mail?.html.match(/#token=([a-f0-9]{64})/)?.[1];
    if (!token) throw new Error('Synthetic confirmation not captured');
    return token;
  }
  beforeAll(async () => {
    const testUrl = process.env.TEST_POSTGRES_URL;
    if (!testUrl || testUrl !== process.env.DATABASE_URL || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(testUrl).hostname)) {
      throw new Error('FEAT058 proof requires the explicit matching loopback test database');
    }
    process.env.DATABASE_AUTO_CONNECT = 'true'; process.env.AUTH_SESSION_SECRET = 'synthetic-feat058-u2-session-secret-123456'; process.env.RESEND_API_KEY = 'synthetic-provider-stub-only';
    db = new PrismaService(context); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, name: 'Synthetic FEAT058 U2', slug: tenantId, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.create({ data: { id: actorId, tenantId, login: actor.login, displayName: actor.displayName, rolesJson: actor.roles } });
    audit = new AuditService(db, context, { get: () => undefined } as never); auth = makeAuth(); service = new AuthIdentityService(db, auth, audit, context, profile as never);
  });
  beforeEach(() => {
    delivered.length = 0;
    fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      delivered.push(JSON.parse(String(init?.body))); return new Response('{}', { status: 200 });
    });
  });
  afterEach(() => fetchSpy.mockRestore());
  afterAll(async () => {
    if (db) {
      await db.piiAnonymizationLog.deleteMany({ where: { tenantId } }); await db.dataErasureJob.deleteMany({ where: { tenantId } });
      const users = await db.authUser.findMany({ where: { tenantId }, select: { id: true } });
      await db.passwordResetToken.deleteMany({ where: { userType: 'auth_user', userId: { in: users.map(u => u.id) } } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } }); await db.authUser.deleteMany({ where: { tenantId } });
      await db.emailSecurityState.deleteMany({ where: { tenantId } }); await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect();
    }
    for (const [name, value] of [['DATABASE_AUTO_CONNECT', old.auto], ['AUTH_SESSION_SECRET', old.secret], ['RESEND_API_KEY', old.resend]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  });
  it('keeps login/email until possession, authenticates pending only with password, confirms once and revokes reset/session epoch', async () => {
    const user = await employee(), email = `${randomUUID()}@new.example.test`, key = randomUUID();
    const issued = await seedRecoveryCredentials(db, tenantId, user.id);
    const reset = await db.passwordResetToken.create({ data: { userType: 'auth_user', userId: user.id, token: randomUUID(), recoveryTenantId: tenantId, expiresAt: new Date(Date.now() + 60_000) } });
    const requested = await service.change(user.id, 'email_request', input(0, email), key, actor);
    expect(requested.status).toBe('pending'); expect(requested.deliveryStatus).toBe('accepted');
    const pending = await db.authUser.findUniqueOrThrow({ where: { id: user.id } });
    expect(pending.email).toBe(user.email); expect(pending.login).toBe(user.login); expect(pending.authorizationEpoch).toBe(0);
    expect((await auth.login({ login: email, password, tenantId })).user.id).toBe(user.id);
    const beforeResetCalls = delivered.length;
    await auth.requestPasswordReset(email); expect(delivered).toHaveLength(beforeResetCalls);
    const token = capturedToken(email);
    expect(JSON.stringify(await service.status(user.id, actor, key, 'email_request'))).not.toContain(token);
    expect(pending.pendingEmailTokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    await Promise.all([service.confirm({ token, confirmed: true }), service.confirm({ token, confirmed: true })]);
    await issued.expectRevoked(auth);
    const current = await db.authUser.findUniqueOrThrow({ where: { id: user.id } });
    expect(current.email).toBe(email); expect(current.login).toBe(user.login); expect(current.authorizationEpoch).toBe(1); expect(current.pendingEmailTokenHash).toBeNull();
    expect((await db.passwordResetToken.findUniqueOrThrow({ where: { id: reset.id } })).usedAt).not.toBeNull();
    const sent = delivered.length;
    await expect(newService().confirm({ token, confirmed: true })).resolves.toEqual({ status: 'confirmed' });
    expect(delivered).toHaveLength(sent);
    const events = await db.authAuditEvent.findMany({ where: { tenantId, entityId: user.id } });
    expect(JSON.stringify(events.map(e => e.detailJson))).not.toContain(email);
  });
  it('revokes personal API tokens, MCP grants and pending codes when an administrator changes the login (#34)', async () => {
    const user = await employee(), issued = await seedRecoveryCredentials(db, tenantId, user.id);
    await expect(auth.authenticateBearerToken(issued.pat)).resolves.toBeDefined();
    await service.change(user.id, 'login_change', input(0, `renamed-${randomUUID()}`), randomUUID(), actor);
    await issued.expectRevoked(auth);
  });
  it('replays original operation after restart/later mutation, rejects mismatched body and stale versions', async () => {
    const user = await employee(), key = randomUUID(), body = input(0, `new-${randomUUID()}`);
    const first = await service.change(user.id, 'login_change', body, key, actor);
    await service.change(user.id, 'login_change', input(first.resultVersion!, `later-${randomUUID()}`), randomUUID(), actor);
    const sent = delivered.length;
    expect(await newService().change(user.id, 'login_change', body, key, actor)).toEqual(first);
    expect(delivered).toHaveLength(sent);
    await expect(service.change(user.id, 'login_change', { ...body, value: 'different' }, key, actor)).rejects.toThrow('body mismatch');
    await expect(service.change(user.id, 'login_change', body, randomUUID(), actor)).rejects.toThrow('Identity changed');
  });
  it('replacement, cancellation and expiry invalidate tokens without recovery delivery to pending email', async () => {
    const user = await employee(), firstEmail = `${randomUUID()}@new.example.test`, secondEmail = `${randomUUID()}@new.example.test`;
    const first = await service.change(user.id, 'email_request', input(0, firstEmail), randomUUID(), actor); const oldToken = capturedToken(firstEmail);
    const second = await service.change(user.id, 'email_request', input(first.resultVersion!, secondEmail), randomUUID(), actor);
    await expect(service.confirm({ token: oldToken, confirmed: true })).rejects.toThrow('Invalid or expired');
    const secondToken = capturedToken(secondEmail);
    await service.change(user.id, 'email_cancel', input(second.resultVersion!), randomUUID(), actor);
    await expect(service.confirm({ token: secondToken, confirmed: true })).rejects.toThrow('Invalid or expired');
    await expect(auth.login({ login: secondEmail, password, tenantId })).rejects.toThrow('Invalid login');
  });
  it('rolls back on audit failure and rejects current permission revocation/foreign target', async () => {
    const user = await employee();
    const fault = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('synthetic audit failure'));
    await expect(service.change(user.id, 'login_change', input(0, `blocked-${randomUUID()}`), randomUUID(), actor)).rejects.toThrow('synthetic audit failure');
    fault.mockRestore(); expect((await db.authUser.findUniqueOrThrow({ where: { id: user.id } })).identityVersion).toBe(0); expect(delivered).toHaveLength(0);
    await db.authUser.update({ where: { id: actorId }, data: { rolesJson: [] } });
    try { await expect(service.change(user.id, 'login_change', input(0, 'not-authorized'), randomUUID(), actor)).rejects.toThrow('administration unavailable'); }
    finally { await db.authUser.update({ where: { id: actorId }, data: { rolesJson: actor.roles } }); }
    await expect(service.status(randomUUID(), actor)).rejects.toThrow();
  });
  it('holds the provider submission fence before disable, then invalidates confirmation', async () => {
    const user = await employee(), email = `${randomUUID()}@new.example.test`;
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>(r => { entered = r; }), held = new Promise<void>(r => { release = r; });
    fetchSpy.mockImplementationOnce(async (_url: unknown, init?: RequestInit) => {
      delivered.push(JSON.parse(String(init?.body))); entered(); await held; return new Response('{}', { status: 200 });
    });
    const request = service.change(user.id, 'email_request', input(0, email), randomUUID(), actor);
    await started;
    const disable = db.authUser.update({ where: { id: user.id }, data: { isActive: false } });
    release(); await request; await disable;
    await expect(service.confirm({ token: capturedToken(email), confirmed: true })).rejects.toThrow();
  });
  it('PII erasure clears pending secrets/operation hashes and blocks a captured old token', async () => {
    const user = await employee(), email = `${randomUUID()}@new.example.test`;
    await service.change(user.id, 'email_request', input(0, email), randomUUID(), actor); const token = capturedToken(email);
    const pii = new PiiErasureService(db, audit, auth);
    const job = await pii.createJob(tenantId, { targetUserId: user.id, targetEmail: user.email!, erasureScope: ['auth_user'] }, actor);
    await pii.executeJob(tenantId, job.id, actor);
    const current = await db.authUser.findUniqueOrThrow({ where: { id: user.id } });
    expect(current.isActive).toBe(false); expect(current.pendingEmail).toBeNull(); expect(current.pendingEmailTokenHash).toBeNull();
    expect(await db.authIdentityOperation.count({ where: { tenantId, targetUserId: user.id, status: 'erased' } })).toBe(1);
    await expect(service.confirm({ token, confirmed: true })).rejects.toThrow();
  });
  it('keeps ambiguous provider outcome durable across replay without another send', async () => {
    const user = await employee(), key = randomUUID(), body = input(0, `${randomUUID()}@new.example.test`);
    fetchSpy.mockRejectedValue(new Error('synthetic lost provider response'));
    const result = await service.change(user.id, 'email_request', body, key, actor);
    expect(result.deliveryStatus).toBe('unknown'); const calls = fetchSpy.mock.calls.length;
    expect(await newService().change(user.id, 'email_request', body, key, actor)).toEqual(result);
    expect(fetchSpy).toHaveBeenCalledTimes(calls);
    const state = await service.status(user.id, actor, key, 'email_request');
    expect(state.operation?.deliveryStatus).toBe('unknown');
  });
  it('suppresses provider work when disable wins after identity commit but before submission', async () => {
    const user = await employee();
    const refresh = auth.refreshIdentityCache.bind(auth);
    const pause = jest.spyOn(auth, 'refreshIdentityCache').mockImplementationOnce(async (tenant, id) => {
      await db.authUser.update({ where: { id: user.id }, data: { isActive: false } });
      await refresh(tenant, id);
    });
    try {
      const result = await service.change(user.id, 'email_request', input(0, `${randomUUID()}@new.example.test`), randomUUID(), actor);
      expect(result.deliveryStatus).toBe('suppressed'); expect(fetchSpy).not.toHaveBeenCalled();
    } finally { pause.mockRestore(); }
  });
  it('expires both possession confirmation and pending password alias without changing the generation', async () => {
    const user = await employee(), email = `${randomUUID()}@new.example.test`;
    const past = jest.spyOn(Date, 'now').mockReturnValue(Date.now() - 7200_000);
    try { await service.change(user.id, 'email_request', input(0, email), randomUUID(), actor); }
    finally { past.mockRestore(); }
    await expect(service.confirm({ token: capturedToken(email), confirmed: true })).rejects.toThrow('Invalid or expired');
    await expect(auth.login({ login: email, password, tenantId })).rejects.toThrow('Invalid login');
    expect((await db.authUser.findUniqueOrThrow({ where: { id: user.id } })).identityVersion).toBe(1);
  });

  const waitForLock=async()=>{for(let i=0;i<150;i++){const rows=await db.$queryRawUnsafe<Array<{n:bigint}>>("SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");if(Number(rows[0]?.n)>0)return;await new Promise(r=>setTimeout(r,10))}throw Error('Actual row wait absent')};
  for(const winner of ['provider','erase'] as const)it(`provider submission and PII erasure serialize, ${winner} first, and the identity ends erased`,async()=>{
    const user=await employee(),email=`${randomUUID()}@new.example.test`,pii=new PiiErasureService(db,audit,auth);const job=await pii.createJob(tenantId,{targetUserId:user.id,targetEmail:user.email!,erasureScope:['auth_user']},actor);
    if(winner==='provider'){
      let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);fetchSpy.mockImplementationOnce(async(_url,init)=>{delivered.push(JSON.parse(String(init?.body)));entered();await gate;return new Response('{}',{status:200})});
      const change=service.change(user.id,'email_request',input(0,email),randomUUID(),actor);await started;let done=false;const erase=pii.executeJob(tenantId,job.id,actor).finally(()=>done=true);
      try{await waitForLock();expect(done).toBe(false);release();await change;await erase}finally{release();await Promise.allSettled([change,erase])}
      expect(delivered.length).toBe(2);
    }else{
      const original=auth.refreshIdentityCache.bind(auth);const spy=jest.spyOn(auth,'refreshIdentityCache').mockImplementationOnce(async(t,id)=>{await pii.executeJob(tenantId,job.id,actor);await original(t,id)});
      try{await service.change(user.id,'email_request',input(0,email),randomUUID(),actor);expect(delivered).toHaveLength(0)}finally{spy.mockRestore()}
    }
    const current=await db.authUser.findUniqueOrThrow({where:{id:user.id}});expect(current.isActive).toBe(false);expect(current.pendingEmailTokenHash).toBeNull();expect(await db.authIdentityOperation.count({where:{tenantId,targetUserId:user.id,status:'erased',deliveryStatus:'suppressed'}})).toBe(1);
  });
  for(const winner of ['confirm','reset'] as const)it(`email confirmation and password reset serialize, ${winner} first`,async()=>{
    const user=await employee(),email=`${randomUUID()}@new.example.test`;await service.change(user.id,'email_request',input(0,email),randomUUID(),actor);const token=capturedToken(email),resetToken=randomUUID();await db.passwordResetToken.create({data:{userType:'auth_user',userId:user.id,token:resetToken,recoveryTenantId:tenantId,expiresAt:new Date(Date.now()+60000)}});
    const original=db.$transaction.bind(db);let calls=0,entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
    const spy=jest.spyOn(db,'$transaction').mockImplementation((fn:any,options:any)=>original(async tx=>{const n=++calls;const result=await fn(tx);if(n===1){entered();await gate}return result},options)) as jest.SpyInstance;
    const confirm=()=>service.confirm({token,confirmed:true}),reset=()=>auth.resetPassword(resetToken,'Synthetic-reset-new-password-058!',true);
    const first=winner==='confirm'?confirm():reset();await started;const second=(winner==='confirm'?reset():confirm()).then(value=>({ok:true,value}),error=>({ok:false,error}));
    try{await waitForLock();release();await first;const result=await second;expect(result.ok).toBe(winner==='reset');const current=await db.authUser.findUniqueOrThrow({where:{id:user.id}});expect(current.email).toBe(email);expect(current.authorizationEpoch).toBe(winner==='reset'?2:1);const saved=await db.passwordResetToken.findUniqueOrThrow({where:{token:resetToken}});expect(saved.usedAt).not.toBeNull();expect(saved.recoveryConsumedAt).not.toBeNull()}finally{release();await Promise.allSettled([first,second]);spy.mockRestore()}
  });
  it('revalidates revoked admin rights after waiting for the actor row',async()=>{
    const user=await employee();let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);const revoke=db.$transaction(async tx=>{await tx.authUser.update({where:{id:actorId},data:{rolesJson:[]}});entered();await gate});await started;const change=service.change(user.id,'login_change',input(0,`blocked-${randomUUID()}`),randomUUID(),actor).then(()=>false,error=>error.message);
    try{await waitForLock();release();await revoke;expect(await change).toBe('Identity administration unavailable');expect(await db.authIdentityOperation.count({where:{tenantId,targetUserId:user.id}})).toBe(0);expect(delivered).toHaveLength(0)}finally{release();await Promise.allSettled([revoke,change]);await db.authUser.update({where:{id:actorId},data:{rolesJson:actor.roles}})}
  });
  it('over guarded HTTP: denies a restricted token, confirms only by explicit POST, revokes the old session and rate-limits public writes',async()=>{
    const user=await employee(),other=await employee(),requestContext=new RequestContextService(),realProfile=new DeploymentProfileService({NODE_ENV:'test',DEPLOYMENT_PROFILE:'legacy_saas'}),guarded=wrapPrismaServiceWithTenantGuard(db);
    await context.run(tenantId,()=>auth.reloadFromDb());const full=(await context.run(tenantId,()=>auth.createApiToken(actor,{name:'Synthetic admin'}, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    const restrictedActor=auth.identityActorFromRecord(other);const restricted=(await context.run(tenantId,()=>auth.createApiToken(restrictedActor,{name:'Synthetic restricted'}, undefined, { source: 'session', actorUserId: (restrictedActor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    const oldSession=await auth.login({login:user.login,password,tenantId});const guardedService=new AuthIdentityService(guarded,auth,audit,context,realProfile);
    const module=await Test.createTestingModule({imports:[ThrottlerModule.forRoot([{ttl:60000,limit:100}])],controllers:[AuthIdentityAdminController,AuthIdentityConfirmationController],providers:[AuthGuard,PermissionsGuard,{provide:APP_GUARD,useClass:ClientIpThrottlerGuard},{provide:AuthService,useValue:{authenticateBearerToken:auth.authenticateBearerToken.bind(auth)}},{provide:AuthIdentityService,useValue:guardedService},{provide:RequestContextService,useValue:requestContext}]}).compile();
    const app=module.createNestApplication();const middleware=new TenantInjectionMiddleware(auth,context,guarded,realProfile);app.use((req:any,res:any,next:()=>void)=>requestContext.run({requestId:randomUUID()},()=>middleware.use(req,res,next)));await app.init();
    try{
      const path=`/users/${user.id}/identity`;
      await request(app.getHttpServer()).get(path).expect(401);await request(app.getHttpServer()).get(path).set('Authorization',`Bearer ${restricted}`).expect(403);
      const email=`${randomUUID()}@new.example.test`,key=randomUUID();const body=input(0,email);const created=await request(app.getHttpServer()).post(`${path}/email`).set('Authorization',`Bearer ${full}`).set('Idempotency-Key',key).send(body).expect(201);const token=capturedToken(email);expect(JSON.stringify(created.body)).not.toContain(token);const calls=delivered.length;
      await request(app.getHttpServer()).get(`/auth/identity/confirm-email?token=${token}`).expect(404);expect((await db.authUser.findUniqueOrThrow({where:{id:user.id}})).email).toBe(user.email);
      await request(app.getHttpServer()).post('/auth/identity/confirm-email').send({token,confirmed:true}).expect(201);
      await expect(auth.authenticateBearerToken(oldSession.token)).rejects.toThrow();await expect(auth.authenticateBearerToken(full)).resolves.toBeDefined();
      await request(app.getHttpServer()).post(`${path}/email`).set('Authorization',`Bearer ${full}`).set('Idempotency-Key',key).send(body).expect(201);expect(delivered).toHaveLength(calls+2);
      for(let i=0;i<4;i++)await request(app.getHttpServer()).post('/auth/identity/confirm-email').send({token:'0'.repeat(64),confirmed:true}).expect(400);
      const limited=await request(app.getHttpServer()).post('/auth/identity/confirm-email').send({token:'0'.repeat(64),confirmed:true}).expect(429);expect(limited.headers['x-auth-source-throttled']).toBe('1');
    }finally{await app.close()}
  });
});
