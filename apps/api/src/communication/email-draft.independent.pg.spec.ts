import { Test } from '@nestjs/testing';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { TenantInjectionMiddleware } from '../common/tenant-injection.middleware';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { CommunicationService } from './communication.service';
import { CommunicationPolicyService } from './communication-policy.service';
import { EmailDraftService } from './email-draft.service';
import { EmailDraftController } from './email-draft.controller';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
const enabled=process.env.FEAT063_PG_TESTS==='true';
(enabled?describe:describe.skip)('FEAT063 independent actual guarded source/draft boundary',()=>{
 jest.setTimeout(45000);
 const tenantId=randomUUID(),otherTenant=randomUUID(),actorId=randomUUID(),context=new TenantContextService(),profile=new DeploymentProfileService({NODE_ENV:'test',DEPLOYMENT_PROFILE:'legacy_saas'});
 let db:PrismaService,guarded:PrismaService,auth:AuthService,audit:AuditService,service:EmailDraftService,communication:CommunicationService,app:any,actor:any,full:string,restricted:string;
 const ids:Record<string,string>={},recipient='explicit@example.test',send=jest.fn(),prepare=jest.fn();
 const completion=()=>({choices:[{message:{content:JSON.stringify({subject:'Synthetic draft',body:'Synthetic body'})}}]});const provider=jest.fn(async()=>completion());
 let revision:any;
 const input=(kind='rfq')=>({entityType:kind,entityId:ids[kind],recipient,senderIdentityId:'synthetic-owned-sender',lang:'en',intent:'reply',tone:'neutral',persona:'sales',...(kind==='quotation'?{revisionId:revision.revisionId,revisionNo:1,revisionSnapshotHash:quotationRevisionSnapshotHash(revision)}:{})});
 beforeAll(async()=>{
  const url=process.env.TEST_POSTGRES_URL;if(!url||url!==process.env.DATABASE_URL||!['localhost','127.0.0.1'].includes(new URL(url).hostname))throw Error('Owned matching loopback DB required');process.env.DATABASE_AUTO_CONNECT='true';
  db=new PrismaService(context);await db.connectIfConfigured();guarded=wrapPrismaServiceWithTenantGuard(db);
  for(const id of [tenantId,otherTenant])await db.tenant.create({data:{id,slug:id,name:'Synthetic FEAT063',trialEndsAt:new Date('2030-01-01')}});
  await db.authUser.create({data:{id:actorId,tenantId,login:actorId,displayName:'Synthetic',rolesJson:['system_admin']}});
  audit=new AuditService(guarded,context,{get:()=>undefined} as never);auth=new AuthService(guarded,audit,{} as never,context,{} as never,{} as never,undefined,profile);await context.run(tenantId,()=>auth.reloadFromDb());actor=auth.identityActorFromRecord(await db.authUser.findUniqueOrThrow({where:{id:actorId}}));
  full=(await context.run(tenantId,()=>auth.createApiToken(actor,{name:'Synthetic full'}, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
  const limitedRow=await db.authUser.create({data:{tenantId,login:randomUUID(),displayName:'Synthetic reader',rolesJson:[]}});await context.run(tenantId,()=>auth.reloadFromDb());restricted=(await context.run(tenantId,()=>auth.createApiToken(auth.identityActorFromRecord(limitedRow),{name:'Synthetic restricted principal'}, undefined, { source: 'session', actorUserId: (auth.identityActorFromRecord(limitedRow)).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
  await db.communicationPolicy.create({data:{tenantId,roleCode:'system_admin',channel:'email',action:'reply',riskLevel:'normal',autonomyMode:'autonomous'}});
  const company=await db.crmCompany.create({data:{tenantId,legalName:'Synthetic',displayName:'Synthetic'}});await db.crmContact.create({data:{companyId:company.id,fullName:'Synthetic contact',email:recipient}});
  const rfq=await db.salesRfq.create({data:{tenantId,rfqNo:'SYNTHETIC-RFQ',requesterCompanyName:'Synthetic',responsibleUserName:'Synthetic',status:'new',receivedAt:new Date(),notes:'PRIVATE-SENTINEL'}});ids.rfq=rfq.id;
  const qid=randomUUID();revision={revisionId:randomUUID(),revisionNo:1,status:'draft',currencyCode:'USD',validUntil:'2030-01-01',paymentTerms:'Net30',incoterm:'EXW',participants:{quoteRecipient:{companyId:company.id,name:'Synthetic'}},lines:[{requestedText:'Synthetic item',quantity:1,uom:'pcs',cost:'PRIVATE-SENTINEL',unitPrice:'999'}]};
  await db.salesQuotation.create({data:{id:qid,tenantId,quotationNo:'SYNTHETIC-Q',status:'draft',currentRevisionNo:1,requesterCompanyName:'Synthetic',responsibleUserName:'Synthetic',currencyCode:'USD',totalAmount:'999',validUntil:'2030-01-01',revisionsJson:[revision],timelineJson:[]}});ids.quotation=qid;
  const order=await db.salesOrder.create({data:{tenantId,orderNo:'SYNTHETIC-SO',status:'new',customerCompanyName:'Synthetic',responsibleUserName:'Synthetic',currencyCode:'USD',totalAmount:'999',promisedDate:'2030-01-01',linkedQuotationNo:'',linkedRfqNo:'',paymentTerms:'Net30',incoterm:'EXW',balanceSummary:'PRIVATE-SENTINEL',nextAction:'PRIVATE-SENTINEL',linesJson:[{productName:'Synthetic item',quantity:1,uom:'pcs',cost:'PRIVATE-SENTINEL'}],fulfillmentJson:{},linkedQuotationJson:{},linkedShipmentsJson:[],timelineJson:[]}});ids.sales_order=order.id;
  const inquiry=await db.procSupplierInquiry.create({data:{tenantId,inquiryNo:'SYNTHETIC-INQ',status:'draft',supplierCompanyName:'Synthetic',linkedOrderNo:'',responsibleUser:'Synthetic',requestedAt:new Date(),linesCount:0,notes:'PRIVATE-SENTINEL'}});ids.supplier_inquiry=inquiry.id;
  const claim=await db.claim.create({data:{tenantId,claimNo:'SYNTHETIC-CLAIM',status:'open',claimType:'from_customer',causeType:'defect',clientCompanyId:company.id,clientCompanyName:'Synthetic',responsibleUser:'Synthetic',notes:'PRIVATE-SENTINEL',timelineJson:[]}});ids.claim=claim.id;
  const policies=new CommunicationPolicyService(guarded,context,audit);communication=new CommunicationService(guarded,context,policies,{send,prepare,listEmailIdentities:async()=>[{id:'synthetic-owned-sender',ready:true}]} as never,audit);
  service=new EmailDraftService(guarded,context,auth,{getClientBundle:async()=>({config:{model:'synthetic'},client:{chat:{completions:{create:provider}}}}),estimateCost:()=>null} as never,communication,policies,new EmailConnectorAccessService(guarded),audit);
  const rc=new RequestContextService();const module=await Test.createTestingModule({controllers:[EmailDraftController],providers:[AuthGuard,PermissionsGuard,{provide:AuthService,useValue:{authenticateBearerToken:auth.authenticateBearerToken.bind(auth)}},{provide:EmailDraftService,useValue:service},{provide:RequestContextService,useValue:rc}]}).compile();app=module.createNestApplication();const mw=new TenantInjectionMiddleware(auth,context,guarded,profile);app.use((req:any,res:any,next:()=>void)=>rc.run({requestId:randomUUID()},()=>mw.use(req,res,next)));await app.init();
 });
 afterAll(async()=>{if(app)await app.close();if(db){for(const tid of [tenantId,otherTenant]){await db.aiInteractionLog.deleteMany({where:{tenantId:tid}});await db.salesIntakeMessage.deleteMany({where:{thread:{tenantId:tid}}});await db.salesIntakeThread.deleteMany({where:{tenantId:tid}});await db.authAuditEvent.deleteMany({where:{tenantId:tid}});await db.claim.deleteMany({where:{tenantId:tid}});await db.procSupplierInquiry.deleteMany({where:{tenantId:tid}});await db.salesOrder.deleteMany({where:{tenantId:tid}});await db.salesQuotation.deleteMany({where:{tenantId:tid}});await db.salesRfq.deleteMany({where:{tenantId:tid}});await db.crmCompany.deleteMany({where:{tenantId:tid}});await db.communicationPolicy.deleteMany({where:{tenantId:tid}});await db.authUser.deleteMany({where:{tenantId:tid}});await db.emailSecurityState.deleteMany({where:{tenantId:tid}});await db.tenant.deleteMany({where:{id:tid}})}await db.$disconnect()}});
 afterEach(()=>{provider.mockReset().mockImplementation(async()=>completion())});
 it.each(['rfq','quotation','sales_order','supplier_inquiry','claim'])('actual guarded %s creates only native draft under autonomous policy',async kind=>{
  const response=await request(app.getHttpServer()).post('/communication/ai-email-draft').set('Authorization',`Bearer ${full}`).send(input(kind)).expect(201);expect(response.body.state).toBe('draft');expect(response.body.estimatedCostUsd).toBeNull();const row=await db.salesIntakeMessage.findUniqueOrThrow({where:{id:response.body.id}});expect(row.preparerType).toBe('ai_assistant');expect(row.sentAt).toBeNull();expect(JSON.stringify(provider.mock.calls)).not.toContain('PRIVATE-SENTINEL');expect(JSON.stringify(await db.aiInteractionLog.findMany({where:{tenantId}}))).not.toContain(recipient);expect(send).not.toHaveBeenCalled();expect(prepare).not.toHaveBeenCalled();
 });
 it('denies unauthenticated, restricted grant, foreign source and mismatched quotation recipient before provider',async()=>{
  await request(app.getHttpServer()).post('/communication/ai-email-draft').send(input()).expect(401);
  await request(app.getHttpServer()).post('/communication/ai-email-draft').set('Authorization',`Bearer ${restricted}`).send(input()).expect(403);
  const foreign=await db.salesRfq.create({data:{tenantId:otherTenant,rfqNo:'FOREIGN',requesterCompanyName:'Synthetic',responsibleUserName:'Synthetic',status:'new',receivedAt:new Date()}});
  await request(app.getHttpServer()).post('/communication/ai-email-draft').set('Authorization',`Bearer ${full}`).send({...input(),entityId:foreign.id}).expect(404);
  await request(app.getHttpServer()).post('/communication/ai-email-draft').set('Authorization',`Bearer ${full}`).send({...input('quotation'),recipient:'other@example.test'}).expect(403);expect(provider).not.toHaveBeenCalled();
 });
 for(const cause of ['source','permissions','recipient'] as const)it(`held provider revalidates actual ${cause} before saving`,async()=>{
  let enter!:()=>void,release!:(x:any)=>void;const started=new Promise<void>(r=>enter=r);provider.mockImplementation(()=>{enter();return new Promise(r=>release=r)});const before=await db.salesIntakeMessage.count({where:{thread:{tenantId}}});const pending=context.run(tenantId,()=>service.generate(input(cause==='recipient'?'quotation':'rfq'),actor)).then(()=>null,e=>e);await started;
  try{if(cause==='source')await db.salesRfq.update({where:{id:ids.rfq},data:{status:'closed'}});else if(cause==='permissions')await db.authUser.update({where:{id:actorId},data:{rolesJson:[]}});else await db.crmContact.updateMany({where:{email:recipient},data:{email:'changed@example.test'}});release(completion());expect(await pending).toBeInstanceOf(Error);expect(await db.salesIntakeMessage.count({where:{thread:{tenantId}}})).toBe(before);expect(send).not.toHaveBeenCalled()}finally{release(completion());await pending;if(cause==='permissions')await db.authUser.update({where:{id:actorId},data:{rolesJson:['system_admin']}});if(cause==='recipient')await db.crmContact.updateMany({where:{email:'changed@example.test'},data:{email:recipient}})}
 });
 it('held provider rejects actual conversation change without overwriting previous draft',async()=>{
  const old=await context.run(tenantId,()=>db.$transaction(tx=>communication.prepareAiEmailDraft({recipient,subject:'Original thread',text:'Previous human text',entityType:'rfq',entityId:ids.rfq},actor,tx)));
  let enter!:()=>void,release!:(x:any)=>void;const started=new Promise<void>(r=>enter=r);provider.mockImplementation(()=>{enter();return new Promise(r=>release=r)});
  const pending=context.run(tenantId,()=>service.generate({...input(),threadId:old.threadId},actor)).then(()=>null,e=>e);await started;
  try{await db.salesIntakeThread.update({where:{id:old.threadId},data:{subject:'Newer conversation'}});release(completion());expect(await pending).toBeInstanceOf(Error);expect(await db.salesIntakeMessage.count({where:{threadId:old.threadId}})).toBe(1);expect((await db.salesIntakeMessage.findUniqueOrThrow({where:{id:old.id}})).bodyText).toBe('Previous human text');expect(send).not.toHaveBeenCalled()}finally{release(completion());await pending}
 });
 it('explicit unlinked revision cannot fall back to historical header company',async()=>{
  const original=revision;const company=await db.crmContact.findFirstOrThrow({where:{email:recipient,company:{tenantId}},select:{companyId:true}});
  revision={...revision,participants:{quoteRecipient:{companyId:null,name:'Unlinked recipient'}}};
  try{await db.salesQuotation.update({where:{id:ids.quotation},data:{requesterCompanyId:company.companyId,revisionsJson:[revision]}});await request(app.getHttpServer()).post('/communication/ai-email-draft').set('Authorization',`Bearer ${full}`).send(input('quotation')).expect(403);expect(provider).not.toHaveBeenCalled()}finally{revision=original;await db.salesQuotation.update({where:{id:ids.quotation},data:{requesterCompanyId:null,revisionsJson:[original]}})}
 });
 it('persistence failure after generated draft rolls back thread/message/audit',async()=>{const before=await db.salesIntakeMessage.count({where:{thread:{tenantId}}});const spy=jest.spyOn(db,'$transaction');const original=db.$transaction.bind(db);spy.mockImplementationOnce((async(work:any,opts:any)=>original(async(tx:any)=>{await work(tx);throw Error('synthetic persistence failure')},opts)) as any);try{await expect(context.run(tenantId,()=>service.generate(input(),actor))).rejects.toThrow('synthetic persistence failure');expect(await db.salesIntakeMessage.count({where:{thread:{tenantId}}})).toBe(before);expect(send).not.toHaveBeenCalled()}finally{spy.mockRestore()}});
});