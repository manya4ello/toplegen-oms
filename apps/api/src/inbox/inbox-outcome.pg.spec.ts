import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { CaptureService } from '../capture/capture.service';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { InboxWorkMatchService } from './inbox-work-match.service';
import { InboxOutcomeService } from './inbox-outcome.service';

jest.setTimeout(120_000);

// Only a disposable database named twice may be written to.
const describePostgres =
  process.env.TEST_POSTGRES_URL && process.env.DATABASE_URL === process.env.TEST_POSTGRES_URL ? describe : describe.skip;

describePostgres('Inbox outcome on real PostgreSQL', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'inbox-outcome-pg@example.test',
    displayName: 'Inbox Outcome PG User',
    roles: ['system_admin'],
    permissions: ['inbox.read', 'inbox.write', 'tasks.oversee'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;
  let tasks: TasksService;
  let capture: CaptureService;
  let service: InboxOutcomeService;

  const outcomeService = (auditBoundary: unknown) =>
    new InboxOutcomeService(
      prisma,
      tenantContext as never,
      new IdempotencyService(prisma),
      { requireThreadCapabilities: async () => undefined, rememberCommittedOutcome: () => undefined } as never,
      capture,
      tasks,
      auditBoundary as never,
    );

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Inbox Outcome PG Tenant',
        slug: `inbox-outcome-pg-${tenantId}`,
        defaultCurrency: 'ILS',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    audit = new AuditService(prisma, tenantContext as never, { get: () => null } as never);
    tasks = new TasksService(prisma, tenantContext as never, audit, new HandoffsService(prisma, tenantContext as never, audit));
    capture = new CaptureService(prisma, tenantContext as never, tasks);
    service = outcomeService(audit);
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.apiIdempotencyKey.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.captureEvent.deleteMany({ where: { tenantId } });
      await prisma.captureRecord.deleteMany({ where: { tenantId } });
      await prisma.taskEvent.deleteMany({ where: { tenantId } });
      await prisma.handoff.deleteMany({ where: { tenantId } });
      await prisma.task.deleteMany({ where: { tenantId } });
      await prisma.salesIntakeMessage.deleteMany({ where: { thread: { tenantId } } });
      await prisma.salesIntakeThread.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
    }
    process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
  });

  async function createFixture() {
    const [threadId, messageId, taskId, captureId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await prisma.task.create({
      data: {
        id: taskId,
        tenantId,
        taskSeq: Math.floor(Math.random() * 1_000_000_000),
        taskNo: `TASK-PG-${taskId.slice(0, 8)}`,
        title: 'Classify Inbox item',
        status: 'open',
        creatorName: 'Toplegen',
        controlVersion: 1,
        processKey: 'inbox',
        sourceType: 'email',
        sourceId: messageId,
        executorType: 'human',
        executorId: actor.id,
        executorName: actor.displayName,
        assigneeId: actor.id,
        assigneeName: actor.displayName,
        responsibleRoleCode: 'system_admin',
        nextAction: 'Review Inbox item',
      },
    });
    await prisma.taskEvent.create({
      data: { id: randomUUID(), tenantId, taskId, eventType: 'created', actorType: 'system', actorName: 'Toplegen' },
    });
    await prisma.captureRecord.create({
      data: {
        id: captureId,
        tenantId,
        sourceType: 'email',
        dedupNamespace: `pg:${captureId}`,
        dedupKeyHash: captureId.replaceAll('-', ''),
        actionability: 'actionable',
        classificationStatus: 'succeeded',
        disposition: 'controlled_new',
        controlledTaskId: taskId,
        primaryEntityType: 'inbox_thread',
        primaryEntityId: threadId,
      },
    });
    const thread = await prisma.salesIntakeThread.create({
      data: {
        id: threadId,
        tenantId,
        sourceType: 'email',
        subject: 'Delivery Status Notification',
        status: 'new',
        linkedEntityType: 'capture',
        linkedEntityId: captureId,
        messages: {
          create: { id: messageId, direction: 'incoming', bodyText: 'Message not delivered', receivedAt: new Date() },
        },
      },
    });
    return { threadId, messageId, taskId, captureId, version: thread.updatedAt };
  }
  type Fixture = Awaited<ReturnType<typeof createFixture>>;

  it('previews a later RFQ without closing work, protects human activity, and restores a rejected match only once',async()=>{
    const old=process.env.INBOX_MATCH_APPLY;
    const match=new InboxWorkMatchService(prisma,tenantContext as never,capture,tasks);
    const company=await prisma.crmCompany.create({data:{tenantId,legalName:'Fixture company',displayName:'Fixture company'}});
    const email='match@example.invalid';
    await prisma.crmContact.create({data:{companyId:company.id,fullName:'Fixture contact',email}});
    const fixtures=await Promise.all([createFixture(),createFixture()]);
    const number='RFQ-947';
    try{
      for(const f of fixtures){
        await prisma.salesIntakeThread.update({where:{id:f.threadId},data:{subject:'Fw: '+number}});
        await prisma.salesIntakeMessage.update({where:{id:f.messageId},data:{externalSenderId:email,bodyText:'SKU CUT-10 qty 2 pcs'}});
        expect((await match.evaluate(f.threadId,f.captureId)).result?.state).toBe('new');
      }
      await prisma.salesRfq.create({data:{tenantId,rfqNo:number,requesterCompanyId:company.id,requesterCompanyName:company.displayName,responsibleUserName:actor.displayName,status:'open',receivedAt:new Date(),lines:{create:{lineNo:1,requestedText:'CUT-10',quantity:2,uomCode:'pcs'}}}});
      process.env.INBOX_MATCH_APPLY='false';
      for(const f of fixtures)expect(await match.evaluate(f.threadId,f.captureId,true)).toMatchObject({closed:false,result:{state:'handled'}});
      await prisma.taskEvent.create({data:{tenantId,taskId:fixtures[1]!.taskId,eventType:'updated',actorType:'human',actorName:actor.displayName}});
      process.env.INBOX_MATCH_APPLY='true';
      const [untouched,taken]=fixtures;
      expect((await match.evaluate(taken!.threadId,taken!.captureId,true)).closed).toBe(false);
      expect((await domainState(taken!)).task).toBe('open');
      expect((await match.evaluate(untouched!.threadId,untouched!.captureId,true)).closed).toBe(true);
      expect(await domainState(untouched!)).toEqual({thread:'archived',capture:'non_actionable',task:'canceled'});
      await match.undo(untouched!.threadId,actor);
      await match.undo(untouched!.threadId,actor);
      expect((await match.evaluate(untouched!.threadId,untouched!.captureId,true)).closed).toBe(false);
      expect(await domainState(untouched!)).toEqual({thread:'new',capture:'controlled_new',task:'open'});
    }finally{
      if(old===undefined)delete process.env.INBOX_MATCH_APPLY;else process.env.INBOX_MATCH_APPLY=old;
      await prisma.salesRfqLine.deleteMany({where:{rfq:{tenantId,rfqNo:number}}});
      await prisma.salesRfq.deleteMany({where:{tenantId,rfqNo:number}});
      await prisma.crmContact.deleteMany({where:{companyId:company.id}});
      await prisma.crmCompany.delete({where:{id:company.id}});
    }
  });
  const setNoActionRequired = (fixture: Fixture, key: string, using = service) =>
    using.setOutcome(
      fixture.threadId,
      { outcome: 'no_action_required', expectedVersion: fixture.version.toISOString() },
      actor,
      `pg-${key}-${fixture.threadId}`,
    );
  const correctionEvents = (fixture: Fixture) =>
    prisma.captureEvent.count({
      where: { tenantId, captureId: fixture.captureId, eventType: 'classification_corrected' },
    });
  const domainState = async (fixture: Fixture) => {
    const [thread, captureRow, task] = await Promise.all([
      prisma.salesIntakeThread.findUnique({ where: { id: fixture.threadId } }),
      prisma.captureRecord.findUnique({ where: { id: fixture.captureId } }),
      prisma.task.findUnique({ where: { id: fixture.taskId } }),
    ]);
    return { thread: thread?.status, capture: captureRow?.disposition, task: task?.status };
  };

  it('commits thread, capture, task, correction event and audit as one outcome', async () => {
    const fixture = await createFixture();
    const result = await setNoActionRequired(fixture, 'success');

    expect(result).toMatchObject({
      threadStatus: 'archived',
      captureId: fixture.captureId,
      canceledTaskId: fixture.taskId,
      providerEffect: 'none',
    });
    expect(await domainState(fixture)).toEqual({ thread: 'archived', capture: 'non_actionable', task: 'canceled' });
    expect(await correctionEvents(fixture)).toBe(1);
    expect(
      await prisma.authAuditEvent.count({
        where: { tenantId, entityId: fixture.threadId, action: 'inbox.outcome_set' },
      }),
    ).toBe(1);
  });

  it('allows one winner and one correction event for two commands on the same inspected version', async () => {
    const fixture = await createFixture();
    const settled = await Promise.allSettled([
      setNoActionRequired(fixture, 'race-a'),
      setNoActionRequired(fixture, 'race-b'),
    ]);
    expect(settled.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    expect(settled.filter((item) => item.status === 'rejected')).toHaveLength(1);
    expect(await correctionEvents(fixture)).toBe(1);
  });

  it('rejects a command on an outdated version and writes nothing', async () => {
    const fixture = await createFixture();
    await prisma.salesIntakeThread.update({ where: { id: fixture.threadId }, data: { subject: 'Changed by a person' } });

    await expect(setNoActionRequired(fixture, 'stale')).rejects.toMatchObject({
      response: { code: 'INBOX_OUTCOME_VERSION_CONFLICT' },
    });

    expect(await domainState(fixture)).toEqual({ thread: 'new', capture: 'controlled_new', task: 'open' });
    expect(await correctionEvents(fixture)).toBe(0);
  });

  it('rolls back every domain write when the durable audit boundary fails', async () => {
    const fixture = await createFixture();
    const failing = outcomeService({
      recordEventDurably: async () => {
        throw new Error('audit unavailable');
      },
      rememberEvent: () => undefined,
    });

    await expect(setNoActionRequired(fixture, 'rollback', failing)).rejects.toThrow('audit unavailable');

    expect(await domainState(fixture)).toEqual({ thread: 'new', capture: 'controlled_new', task: 'open' });
    expect(await correctionEvents(fixture)).toBe(0);
  });
});
