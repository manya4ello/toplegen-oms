import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { InboxService } from '../inbox/inbox.service';
import type { AuthUser } from '../auth/auth.types';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { residualDigest } from './pii-residual-erasure.types';
import { ProcurementComparisonService } from '../procurement/comparison.service';
import type { CurrenciesService } from '../currencies/currencies.service';
import { PiiErasureService } from './pii-erasure.service';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { signToken } from '../auth/auth.token';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { PiiResidualErasureController } from './pii-residual-erasure.controller';
import { CommunicationDraftWorkflow } from '../communication/communication-draft.workflow';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PiiFileErasureService } from './pii-file-erasure.service';

const suite = process.env.BUG158_RESIDUAL_PG_TESTS === 'true' ? describe : describe.skip;
suite('residual erasure operations on PostgreSQL: spans, native writers, HTTP access and process restarts', () => {
  const tenantId = randomUUID(), subjectId = randomUUID(), jobId = randomUUID(), companyId = randomUUID();
  const email = `${randomUUID()}@example.test`;
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic-operator', displayName: 'Synthetic', roles: ['system_admin'],
    permissions: ['compliance.manage', 'companies.read', 'companies.write', 'rfq.read', 'rfq.write', 'inbox.read', 'inbox.write'] };
  const context = new TenantContextService(), requestContext = new RequestContextService();
  const run = <T>(work: () => T, user = actor) => context.run(tenantId, () => requestContext.run({ requestId: randomUUID(),
    auth: { source: 'session', actorUserId: user.id, sessionId: randomUUID(), authorizationEpoch: 1 } }, work));
  let base: PrismaService, db: PrismaService, audit: AuditService, service: PiiResidualErasureService;
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    await base.tenant.create({ data: { id: tenantId, slug: `residual-${tenantId}`, name: 'Synthetic', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.authUser.create({ data: { id: subjectId, tenantId, login: email, email, displayName: 'Synthetic subject', rolesJson: [], permissionsJson: [] } });
    await base.dataErasureJob.create({ data: { id: jobId, tenantId, targetUserId: subjectId, targetEmail: email, requestedBy: 'synthetic', status: 'completed' } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
    audit = new AuditService(db, context, requestContext);
    service = new PiiResidualErasureService(db, context, requestContext, audit, new EmailConnectorAccessService(db),
      { withRfqWriteLock: (_id: string, fn: () => Promise<unknown>) => fn(), reloadFromDb: async () => undefined } as unknown as RfqsService,
      { invalidateCommittedThreadCache: () => undefined } as unknown as InboxService);
  });
  afterAll(async () => { await base?.$disconnect(); });
  const activity = async (body = 'other party; PRIVATE-SYNTHETIC; keep') => base.crmActivity.create({ data: { tenantId, companyId, title: 'Synthetic activity', body, date: new Date(), type: 'note', createdBy: 'synthetic' } });
  const selection = (id: string, value: string) => ({ idempotencyKey: randomUUID(), targets: [{ family: 'crm_activities', id,
    subjectConfirmed: true, notEvidence: true, fields: [{ field: 'body', sourceDigest: residualDigest(value), spans: [{ start: 13, end: 30 }] }] }] });

  it('redacts exact spans atomically and replays concurrent confirmation without duplicate logs', async () => {
    const row = await activity(); const body = selection(row.id, row.body!);
    const preview = await run(() => service.preview(jobId, body, actor));
    const results = await Promise.all([1, 2].map(() => run(() => service.confirm(jobId, preview.operationId, { previewDigest: preview.previewDigest }, actor))));
    expect(results[0]).toEqual(results[1]);
    expect((await base.crmActivity.findUniqueOrThrow({ where: { id: row.id } })).body).toBe('other party; [Erased]; keep');
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: row.id } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: preview.operationId } })).toBe(1);
    const saved = await base.piiResidualOperation.findUniqueOrThrow({ where: { id: preview.operationId } });
    expect(JSON.stringify(saved)).not.toContain('PRIVATE-SYNTHETIC');
    expect((await base.dataErasureJob.findUniqueOrThrow({ where: { id: jobId } })).status).toBe('completed');
    await expect(run(() => service.preview(jobId, { ...body, targets: [] }, actor))).rejects.toThrow();
    const conflicting = { ...body, targets: [{ ...body.targets[0]!, fields: [{ field: 'body', sourceDigest: residualDigest(row.body), wholeField: true }] }] };
    await expect(run(() => service.preview(jobId, conflicting, actor))).rejects.toThrow('Idempotency');
  });
  it('rejects stale values and rolls back every field when durable audit fails', async () => {
    const row = await activity(), preview = await run(() => service.preview(jobId, selection(row.id, row.body!), actor));
    await base.crmActivity.update({ where: { id: row.id }, data: { body: 'changed' } });
    await expect(run(() => service.confirm(jobId, preview.operationId, { previewDigest: preview.previewDigest }, actor))).rejects.toThrow('changed');
    const next = await activity(), nextPreview = await run(() => service.preview(jobId, selection(next.id, next.body!), actor));
    const fault = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('synthetic audit unavailable'));
    try { await expect(run(() => service.confirm(jobId, nextPreview.operationId, { previewDigest: nextPreview.previewDigest }, actor))).rejects.toThrow('synthetic audit'); }
    finally { fault.mockRestore(); }
    expect((await base.crmActivity.findUniqueOrThrow({ where: { id: next.id } })).body).toBe(next.body);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: next.id } })).toBe(0);
    expect((await base.piiResidualOperation.findUniqueOrThrow({ where: { id: nextPreview.operationId } })).state).toBe('preview');
  });
  it('requires a session and binds operation lookup to its actor', async () => {
    const row = await activity(), preview = await run(() => service.preview(jobId, selection(row.id, row.body!), actor));
    const other = { ...actor, id: randomUUID() };
    await expect(run(() => service.get(jobId, preview.operationId, other), other)).rejects.toThrow('not found');
    await expect(context.run(tenantId, () => requestContext.run({ requestId: randomUUID(), auth: { source: 'api_token', actorUserId: actor.id } },
      () => service.get(jobId, preview.operationId, actor)))).rejects.toThrow('session');
    const denied = { ...actor, permissions: [] };
    await expect(run(() => service.get(jobId, preview.operationId, denied), denied)).rejects.toThrow();
  });
  it.each(['link-first', 'erase-first'])('serializes the actual legacy comparison writer: %s', async order => {
    const contact = await base.crmContact.create({ data: { companyId, email, fullName: 'Synthetic subject' } });
    const rfq = await base.salesRfq.create({ data: { tenantId, rfqNo: randomUUID(), requesterCompanyId: companyId, requesterContactId: contact.id,
      requesterCompanyName: 'Synthetic', requesterContactName: 'Private name', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() } });
    const preview = await run(() => service.preview(jobId, { idempotencyKey: randomUUID(), targets: [{ family: 'sales_rfqs', id: rfq.id,
      contactId: contact.id, subjectConfirmed: true, notEvidence: true, fields: [{ field: 'requesterContactName', sourceDigest: residualDigest('Private name'), wholeField: true }] }] }, actor));
    const comparison = new ProcurementComparisonService(db, context, audit, {} as CurrenciesService);
    const link = () => run(() => comparison.createDemandGroup({ label: 'Synthetic reference', sourceRfqIds: [rfq.id], items: [{ description: 'Synthetic', needQty: 1, uom: 'pcs' }] }, actor));
    const erase = () => run(() => service.confirm(jobId, preview.operationId, { previewDigest: preview.previewDigest }, actor));
    if (order === 'link-first') {
      await link();
      await expect(erase()).rejects.toThrow('changed');
      expect((await base.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } })).requesterContactName).toBe('Private name');
    } else {
      let signal!: () => void, release!: () => void;
      const entered = new Promise<void>(resolve => { signal = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      const original = audit.recordEventDurably.bind(audit);
      const barrier = jest.spyOn(audit, 'recordEventDurably').mockImplementationOnce(async (...args) => {
        signal(); await gate; return original(...args);
      });
      const erasing = erase();
      try {
        await entered;
        const linking = link();
        release();
        await Promise.all([erasing, linking]);
      } finally { release(); barrier.mockRestore(); }
      expect((await base.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } })).requesterContactName).toBeNull();
    }
    expect(await base.procDemandGroup.count({ where: { tenantId, sourceRfqIdsJson: { array_contains: [rfq.id] } } })).toBe(1);
  });

  function nativeServices() {
    const inbox = new InboxService({} as never, db, audit, context, {} as never);
    const rfqs = new RfqsService(inbox, db, audit, {} as never, context, {} as never);
    return { inbox, rfqs, service: new PiiResidualErasureService(db, context, requestContext, audit, new EmailConnectorAccessService(db), rfqs, inbox) };
  }
  const whole = (family: string, id: string, field: string, value: string | null, extra = {}) => ({ idempotencyKey: randomUUID(), targets:[{family,id,subjectConfirmed:true,notEvidence:true,...extra,fields:[{field,sourceDigest:residualDigest(value),wholeField:true}]}] });
  it('enforces session-only HTTP access, tenant isolation and the company ACL on the real controller', async () => {
    const old = process.env.AUTH_SESSION_SECRET; process.env.AUTH_SESSION_SECRET='synthetic-residual-http-secret-only';
    let app: any;
    try {
      const profile=new DeploymentProfileService({NODE_ENV:'test',DEPLOYMENT_PROFILE:'legacy_saas'});
      const auth=new AuthService(db,audit,{} as never,context,{} as never,{} as never,undefined,profile);
      const restricted={...actor,id:randomUUID(),login:randomUUID(),roles:['sales_manager'],permissions:actor.permissions};
      const denied={...actor,id:randomUUID(),login:randomUUID(),roles:[`denied-${randomUUID()}`],permissions:[]};
      for(const u of [actor,restricted,denied]) {
        await base.authRole.upsert({where:{code:u.roles[0]!},create:{code:u.roles[0]!,tenantId,displayName:'Synthetic',description:'Synthetic review',permissionsJson:u.permissions},update:{tenantId,permissionsJson:u.permissions}});
        await base.authUser.create({data:{id:u.id,tenantId,login:u.login,email:`${u.id}@example.test`,displayName:'Synthetic',rolesJson:u.roles,permissionsJson:u.permissions}});
      }
      await run(()=>auth.reloadFromDb());
      const module=await Test.createTestingModule({controllers:[PiiResidualErasureController],providers:[AuthGuard,PermissionsGuard,{provide:AuthService,useValue:{authenticateBearerToken:auth.authenticateBearerToken.bind(auth)}},{provide:RequestContextService,useValue:requestContext},{provide:PiiResidualErasureService,useValue:service},{provide:PiiFileErasureService,useValue:new PiiFileErasureService(db,service,audit)}]}).compile();
      app=module.createNestApplication();
      const middleware=new TenantInjectionMiddleware(auth,context,db,profile);
      app.use((req:any,res:any,next:any)=>requestContext.run({requestId:randomUUID()},()=>middleware.use(req,res,next)));await app.init();
      const row=await activity(), input=selection(row.id,row.body!); const path=`/pii-erasure/jobs/${jobId}/residual/preview`;
      await request(app.getHttpServer()).post(path).send(input).expect(401);
      await request(app.getHttpServer()).post(path).auth(signToken(denied,process.env.AUTH_SESSION_SECRET),{type:'bearer'}).send(input).expect(403);
      const pat=(await run(()=>auth.createApiToken(actor,{name:'Synthetic'}, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
      await request(app.getHttpServer()).post(path).auth(pat,{type:'bearer'}).send(input).expect(403);
      await request(app.getHttpServer()).post(path).auth(signToken(restricted,process.env.AUTH_SESSION_SECRET),{type:'bearer'}).send(input).expect(404);
      const bearer=signToken(actor,process.env.AUTH_SESSION_SECRET);
      await request(app.getHttpServer()).post(path.replace(jobId,randomUUID())).auth(bearer,{type:'bearer'}).send(input).expect(404);
      const preview=await request(app.getHttpServer()).post(path).auth(bearer,{type:'bearer'}).send(input).expect(201);
      const result=await request(app.getHttpServer()).post(`/pii-erasure/jobs/${jobId}/residual/operations/${preview.body.operationId}/confirm`).auth(bearer,{type:'bearer'}).send({previewDigest:preview.body.previewDigest}).expect(201);
      expect(result.body.completeErasure).toBe(false);expect(JSON.stringify(result.body)).not.toContain('PRIVATE-SYNTHETIC');
    } finally {await app?.close();if(old===undefined)delete process.env.AUTH_SESSION_SECRET;else process.env.AUTH_SESSION_SECRET=old;}
  });
  it('fences RFQ and Inbox persistence from stale cached values in both orders', async () => {
    const {rfqs,inbox,service:native}=nativeServices();
    const contact=await base.crmContact.create({data:{companyId,email,fullName:'Synthetic'}});
    const rfq=await base.salesRfq.create({data:{tenantId,rfqNo:randomUUID(),requesterCompanyId:companyId,requesterContactId:contact.id,requesterCompanyName:'Synthetic',responsibleUserName:'Synthetic',status:'new',notes:'PRIVATE-RFQ',receivedAt:new Date()}});
    const stale=await run(()=>(rfqs as any).getRfqRecord(rfq.id));
    const p=await run(()=>native.preview(jobId,whole('sales_rfqs',rfq.id,'notes','PRIVATE-RFQ',{contactId:contact.id}),actor));
    await run(()=>native.confirm(jobId,p.operationId,{previewDigest:p.previewDigest},actor));
    expect(await run(()=>(rfqs as any).writeRfqWith(db,stale))).toBe(0);
    expect((await run(()=>(rfqs as any).getRfqRecord(rfq.id))).rfq.notes).not.toContain('PRIVATE-RFQ');
    const fresh=await run(()=>(rfqs as any).getRfqRecord(rfq.id)); fresh.rfq.notes='EDIT-FIRST';
    const p2=await run(()=>native.preview(jobId,whole('sales_rfqs',rfq.id,'notes',null,{contactId:contact.id}),actor));
    await run(()=>(rfqs as any).writeRfqWith(db,fresh));
    await expect(run(()=>native.confirm(jobId,p2.operationId,{previewDigest:p2.previewDigest},actor))).rejects.toThrow();
    const thread=await base.salesIntakeThread.create({data:{tenantId,sourceType:'phone',status:'new',latestMessagePreview:'PRIVATE-THREAD'}});
    const cached=await run(()=>inbox.getThreadRecordInternal(thread.id));
    const tp=await run(()=>native.preview(jobId,whole('sales_intake_threads',thread.id,'latestMessagePreview','PRIVATE-THREAD'),actor));
    await run(()=>native.confirm(jobId,tp.operationId,{previewDigest:tp.previewDigest},actor));
    await expect(run(()=>(inbox as any).persistThread(cached))).rejects.toThrow('changed');
    const now=await run(()=>inbox.getThreadRecordInternal(thread.id));expect(now.thread.latestMessagePreview).not.toContain('PRIVATE-THREAD');
    const tp2=await run(()=>native.preview(jobId,whole('sales_intake_threads',thread.id,'latestMessagePreview',null),actor));
    now.thread.latestMessagePreview='EDIT-FIRST';await run(()=>(inbox as any).persistThread(now));
    await expect(run(()=>native.confirm(jobId,tp2.operationId,{previewDigest:tp2.previewDigest},actor))).rejects.toThrow();
  });
  it.each(['approve-first','erase-first'])('serializes draft approval with erasure: %s', async order => {
    const {service:native}=nativeServices();
    const thread=await base.salesIntakeThread.create({data:{tenantId,sourceType:'phone',status:'new'}});
    const msg=await base.salesIntakeMessage.create({data:{threadId:thread.id,direction:'draft',state:'approval_required',bodyText:'PRIVATE-DRAFT',revision:1,receivedAt:new Date(),preparerUserId:subjectId}});
    const p=await run(()=>native.preview(jobId,whole('sales_intake_messages',msg.id,'bodyText',msg.bodyText),actor));
    const drafts=new CommunicationDraftWorkflow(db,context,{} as never,audit);
    if(order==='approve-first') {await run(()=>drafts.approve(thread.id,msg.id,1,actor));await expect(run(()=>native.confirm(jobId,p.operationId,{previewDigest:p.previewDigest},actor))).rejects.toThrow('changed');}
    else {await run(()=>native.confirm(jobId,p.operationId,{previewDigest:p.previewDigest},actor));await expect(run(()=>drafts.approve(thread.id,msg.id,1,actor))).rejects.toThrow();}
    const saved=await base.salesIntakeMessage.findUniqueOrThrow({where:{id:msg.id}});expect(saved.bodyText).toBe(order==='approve-first'?'PRIVATE-DRAFT':'[Erased]');
  });
  it('replays a lost confirmation response from a restarted process without duplicate logs', async () => {
    const row=await activity();const p=await run(()=>service.preview(jobId,selection(row.id,row.body!),actor));
    const payload={tenantId,actor,jobId,operationId:p.operationId,previewDigest:p.previewDigest};
    const child = `
      const {PrismaService}=require('./dist/database/prisma.service');
      const {wrapPrismaServiceWithTenantGuard}=require('./dist/database/tenant-guard.proxy');
      const {TenantContextService}=require('./dist/common/tenant-context.service');
      const {RequestContextService}=require('./dist/common/request-context.service');
      const {AuditService}=require('./dist/users/audit.service');
      const {EmailConnectorAccessService}=require('./dist/email/email-connector-access.service');
      const {PiiResidualErasureService}=require('./dist/pii-erasure/pii-residual-erasure.service');
      const p=JSON.parse(process.env.SYNTHETIC_PROOF_INPUT);
      (async()=>{const c=new TenantContextService(),r=new RequestContextService(),base=new PrismaService(c);await base.connectIfConfigured();
      const db=wrapPrismaServiceWithTenantGuard(base),a=new AuditService(db,c,r);
      const s=new PiiResidualErasureService(db,c,r,a,new EmailConnectorAccessService(db),{withRfqWriteLock:(_id,fn)=>fn(),reloadFromDb:async()=>{}},{invalidateCommittedThreadCache:()=>{}});
      try {const result=await c.run(p.tenantId,()=>r.run({requestId:'synthetic',auth:{source:'session',actorUserId:p.actor.id}},()=>s.confirm(p.jobId,p.operationId,{previewDigest:p.previewDigest},p.actor)));console.log('PROOF:'+JSON.stringify({pid:process.pid,result}));}finally{await base.$disconnect();}})().catch(e=>{console.error(e.message);process.exitCode=1;});
    `;
    const execute=async()=>{const out=await promisify(execFile)(process.execPath,['-e',child],{cwd:process.cwd(),env:{...process.env,SYNTHETIC_PROOF_INPUT:JSON.stringify(payload)},timeout:90_000});return JSON.parse(out.stdout.split('\n').find(x=>x.startsWith('PROOF:'))!.slice(6));};
    const first=await execute(),second=await execute();expect(first.pid).not.toBe(second.pid);expect(first.result).toEqual(second.result);
    expect(await base.piiAnonymizationLog.count({where:{tenantId,entityId:row.id}})).toBe(1);
    expect(await base.authAuditEvent.count({where:{tenantId,entityId:p.operationId}})).toBe(1);
    expect((await base.crmActivity.findUniqueOrThrow({where:{id:row.id}})).body).toBe('other party; [Erased]; keep');
  }, 300_000); // two children, each loads the compiled API; 20 s each was not enough on a busy host
  it('requires genuine same-job subject evidence after native erasure', async () => {
    const uid=randomUUID(),jid=randomUUID(),mail=`${uid}@example.test`;
    await base.authUser.create({data:{id:uid,tenantId,login:mail,email:mail,displayName:'Synthetic subject',rolesJson:[],permissionsJson:[]}});
    await base.dataErasureJob.create({data:{id:jid,tenantId,targetUserId:uid,targetEmail:mail,requestedBy:'synthetic',status:'pending',erasureScope:['auth_user']}});
    const ai=await base.aiInteractionLog.create({data:{tenantId,userId:uid,source:'help',question:'PRIVATE-AI',answer:'keep'}});
    await run(()=>new PiiErasureService(db,audit).executeJob(tenantId,jid,actor));
    const log=await base.piiAnonymizationLog.findFirstOrThrow({where:{tenantId,erasureJobId:jid,entityTable:'auth_users',entityId:uid}});
    const input=()=>whole('ai_interaction_logs',ai.id,'question',ai.question);
    for(const patch of [{erasureJobId:randomUUID()},{entityId:randomUUID()},{fieldsErased:['displayName']}]) {
      await base.piiAnonymizationLog.update({where:{id:log.id},data:patch});
      await expect(run(()=>service.preview(jid,input(),actor))).rejects.toThrow('identity');
      await base.piiAnonymizationLog.update({where:{id:log.id},data:{erasureJobId:jid,entityId:uid,fieldsErased:log.fieldsErased}});
    }
    const p=await run(()=>service.preview(jid,input(),actor));await run(()=>service.confirm(jid,p.operationId,{previewDigest:p.previewDigest},actor));
    expect((await base.aiInteractionLog.findUniqueOrThrow({where:{id:ai.id}})).question).toBe('[Erased]');
  });
  it('refuses to erase an RFQ through a contact that is not its requester', async () => {
    const requester = await base.crmContact.create({ data: { companyId, email, fullName: 'Synthetic requester' } });
    const other = await base.crmContact.create({ data: { companyId, email, fullName: 'Synthetic other' } });
    const rfq = await base.salesRfq.create({ data: { tenantId, rfqNo: randomUUID(), requesterCompanyId: companyId, requesterContactId: requester.id,
      requesterCompanyName: 'Synthetic', requesterContactName: 'Private name', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date() } });
    const selection = { idempotencyKey: randomUUID(), targets: [{ family: 'sales_rfqs', id: rfq.id, contactId: other.id, subjectConfirmed: true, notEvidence: true,
      fields: [{ field: 'requesterContactName', sourceDigest: residualDigest('Private name'), wholeField: true }] }] };
    await expect(run(() => service.preview(jobId, selection, actor))).rejects.toThrow('RFQ contact changed');
    expect((await base.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } })).requesterContactName).toBe('Private name');
  });
  // Last on purpose: it rewrites the shared subject's email and adds an erasure log for it.
  it('retains a non-new RFQ and supports same-user AI erasure after same-job identity evidence', async () => {
    const contact = await base.crmContact.create({ data: { companyId, email, fullName: 'Synthetic subject' } });
    const rfq = await base.salesRfq.create({ data: { tenantId, rfqNo: randomUUID(), requesterCompanyId: companyId, requesterContactId: contact.id,
      requesterCompanyName: 'Synthetic', requesterContactName: 'Private name', responsibleUserName: 'Synthetic', status: 'under_review', receivedAt: new Date() } });
    const preview = await run(() => service.preview(jobId, { idempotencyKey: randomUUID(), targets: [{ family: 'sales_rfqs', id: rfq.id,
      contactId: contact.id, subjectConfirmed: true, notEvidence: true, fields: [{ field: 'requesterContactName', sourceDigest: residualDigest('Private name'), wholeField: true }] }] }, actor));
    const result = await run(() => service.confirm(jobId, preview.operationId, { previewDigest: preview.previewDigest }, actor));
    expect(JSON.stringify(result.results)).toContain('preserved');
    expect((await base.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } })).requesterContactName).toBe('Private name');
    await base.authUser.update({ where: { id: subjectId }, data: { email: `deleted-${subjectId}@erased.invalid` } });
    await base.piiAnonymizationLog.create({ data: { tenantId, erasureJobId: jobId, entityTable: 'auth_users', entityId: subjectId, fieldsErased: ['email'] } });
    const ai = await base.aiInteractionLog.create({ data: { tenantId, userId: subjectId, source: 'help', question: 'Private question', answer: 'Keep answer' } });
    const aiPreview = await run(() => service.preview(jobId, { idempotencyKey: randomUUID(), targets: [{ family: 'ai_interaction_logs', id: ai.id,
      subjectConfirmed: true, notEvidence: true, fields: [{ field: 'question', sourceDigest: residualDigest(ai.question), wholeField: true }] }] }, actor));
    await run(() => service.confirm(jobId, aiPreview.operationId, { previewDigest: aiPreview.previewDigest }, actor));
    const saved = await base.aiInteractionLog.findUniqueOrThrow({ where: { id: ai.id } });
    expect(saved.question).toBe('[Erased]'); expect(saved.answer).toBe('Keep answer');
  });
});
