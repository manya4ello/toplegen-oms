import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { AuthService } from '../auth/auth.service';
import { signToken } from '../auth/auth.token';
import type { AuthUser } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { CaptureService } from '../capture/capture.service';
import { DeploymentProfileService } from '../common/deployment-profile.service';
import { IdempotencyService } from '../common/idempotency.service';
import { RequestContextService } from '../common/request-context.service';
import { PrismaService } from '../database/prisma.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { InboxController } from './inbox.controller';
import { InboxDraftService } from './inbox-draft.service';
import { InboxEntityLinkService } from './inbox-entity-link.service';
import { InboxService } from './inbox.service';
import { InboxSupplierOfferWorkflowService } from './inbox-supplier-offer-workflow.service';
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
  let match: InboxWorkMatchService;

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
    match = new InboxWorkMatchService(prisma, tenantContext as never, capture, tasks, new EmailConnectorAccessService(prisma));
  });

  it('serves the PostgreSQL preview through the guarded internal Inbox HTTP route', async () => {
    const secret = `fixture-${randomUUID()}`;
    const previousSecret = process.env.AUTH_SESSION_SECRET;
    process.env.AUTH_SESSION_SECRET = secret;
    const profile = new DeploymentProfileService({
      DEPLOYMENT_PROFILE: 'single_company', NODE_ENV: 'test',
      SINGLE_COMPANY_TENANT_NAME: 'Synthetic Inbox', SINGLE_COMPANY_TENANT_SLUG: 'inbox-outcome-http',
    });
    profile.selectTenant(tenantId);
    const auth = new AuthService(prisma, audit, {} as never, tenantContext as never, {} as never, {} as never, undefined, profile);
    const module = await Test.createTestingModule({
      controllers: [InboxController],
      providers: [
        AuthGuard, PermissionsGuard, RequestContextService,
        { provide: AuthService, useValue: { authenticateBearerToken: auth.authenticateBearerToken.bind(auth) } },
        { provide: InboxWorkMatchService, useValue: match },
        { provide: InboxService, useValue: {} },
        { provide: InboxDraftService, useValue: {} },
        { provide: InboxEntityLinkService, useValue: {} },
        { provide: InboxSupplierOfferWorkflowService, useValue: {} },
        { provide: InboxOutcomeService, useValue: service },
      ],
    }).compile();
    const app = module.createNestApplication({ logger: false });
    try {
      await app.init();
      const inboxReader: AuthUser = {
        ...actor, id: randomUUID(), login: 'mail-reader@example.invalid', roles: ['sales'], permissions: ['inbox.read'],
      };
      await prisma.authUser.create({ data: {
        id: inboxReader.id, tenantId, login: inboxReader.login, displayName: inboxReader.displayName,
        rolesJson: inboxReader.roles, permissionsJson: inboxReader.permissions,
      } });
      for (const ownerUserId of [actor.id, inboxReader.id]) {
        await prisma.salesIntakeThread.create({ data: {
          tenantId, sourceType: 'email', status: 'new', ownerUserId,
          subject: ownerUserId === actor.id ? 'Reviewable email' : 'Other inbox email',
          createdAt: new Date('2026-11-01T09:00:00.000Z'),
          messages: { create: { direction: 'incoming', bodyText: 'Synthetic message', receivedAt: new Date('2026-11-01T09:00:00.000Z') } },
        } });
      }
      const url = '/inbox/threads/work-match/preview?from=2026-11-01&to=2026-11-01';
      await request(app.getHttpServer()).get(url).expect(401);
      await request(app.getHttpServer()).get(url)
        .set('Authorization', `Bearer ${signToken(inboxReader, secret)}`).expect(403);
      const token = signToken(actor, secret);
      const report = await request(app.getHttpServer()).get(url).set('Authorization', `Bearer ${token}`).expect(200);
      expect(report.body).toMatchObject({
        counts: { handled: 0, wouldClose: 0, differences: 0, new: 2 }, next: null,
        items: [{ subject: 'Reviewable email', state: 'new', reasons: ['sender_unknown'] }],
        from: '2026-11-01T00:00:00.000Z', to: '2026-11-01T23:59:59.999Z',
      });
      await request(app.getHttpServer()).get('/inbox/threads/work-match/preview?from=2026-11-31&to=2026-12-01')
        .set('Authorization', `Bearer ${token}`).expect(400);
    } finally {
      await app.close();
      if (previousSecret === undefined) delete process.env.AUTH_SESSION_SECRET;
      else process.env.AUTH_SESSION_SECRET = previousSecret;
    }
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

  it('pages a read-only UTC period with Inbox visibility, evidence and distinct summary dates', async () => {
    const from = '2026-11-22';
    const to = '2026-11-26';
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T23:59:59.999Z`);
    const email = 'period-sender@example.invalid';
    const company = await prisma.crmCompany.create({
      data: { tenantId, legalName: 'Preview Parts', displayName: 'Preview Parts' },
    });
    await prisma.crmContact.create({ data: { companyId: company.id, fullName: 'Fixture Contact', email } });
    const otherTenantId = randomUUID();
    const applySetting = process.env.INBOX_MATCH_APPLY;
    process.env.INBOX_MATCH_APPLY = 'true';
    try {
      for (const rfqNo of ['RFQ-942', 'RFQ-943']) {
        await prisma.salesRfq.create({
          data: {
            tenantId, rfqNo, requesterCompanyId: company.id,
            requesterCompanyName: company.displayName, responsibleUserName: actor.displayName,
            status: 'open', receivedAt: start,
            lines: { create: { lineNo: 1, requestedText: 'PREV-20', quantity: 2, uomCode: 'pcs' } },
          },
        });
      }
      const [matchFixture, differenceFixture, revokedFixture, workedFixture, deferredFixture] = await Promise.all([
        createFixture(), createFixture(), createFixture(), createFixture(), createFixture(),
      ]);
      for (const [fixture, subject, qty, createdAt] of [
        [matchFixture, 'Fwd: RFQ-942', 2, start],
        [differenceFixture, 'New topic about RFQ-942', 3, end],
        [revokedFixture, 'RFQ-943', 2, end],
        [workedFixture, 'RFQ-942', 2, end],
        [deferredFixture, 'RFQ-943', 2, end],
      ] as const) {
        await prisma.salesIntakeThread.update({
          where: { id: fixture.threadId },
          data: { subject, ownerUserId: actor.id, createdAt },
        });
        await prisma.salesIntakeMessage.update({
          where: { id: fixture.messageId },
          data: { externalSenderId: email, bodyText: `SKU PREV-20 qty ${qty} pcs` },
        });
      }
      await prisma.salesIntakeThread.update({
        where: { id: revokedFixture.threadId },
        data: {
          workMatchState: 'handled', workMatchAppliedAt: start, workMatchRevokedAt: end,
          workMatchJson: { state: 'handled', reasons: ['all_items_match'] },
        },
      });
      await prisma.salesIntakeThread.update({
        where: { id: differenceFixture.threadId },
        data: { workMatchState: 'differences' },
      });
      await prisma.taskEvent.create({
        data: { tenantId, taskId: workedFixture.taskId, eventType: 'updated', actorType: 'human', actorName: actor.displayName },
      });
      await prisma.captureRecord.update({
        where: { id: deferredFixture.captureId },
        data: { disposition: 'history_deferred' },
      });
      await prisma.salesIntakeThread.createMany({
        data: [
          ...Array.from({ length: 20 }, () => ({
            tenantId, sourceType: 'email', status: 'open', createdAt: start, ownerUserId: actor.id,
          })),
          { tenantId, sourceType: 'email', status: 'open', createdAt: end, ownerUserId: randomUUID(), subject: 'Private email' },
          { tenantId, sourceType: 'email', status: 'archived', createdAt: start },
          { tenantId, sourceType: 'email', status: 'open', createdAt: new Date(+start - 1) },
          { tenantId, sourceType: 'email', status: 'open', createdAt: new Date(+end + 1) },
          { tenantId, sourceType: 'manual', status: 'open', createdAt: start },
          { tenantId: otherTenantId, sourceType: 'email', status: 'open', createdAt: start, ownerUserId: actor.id },
        ],
      });
      const multiple = await prisma.salesIntakeThread.create({
        data: {
          tenantId, sourceType: 'email', status: 'open', createdAt: end, ownerUserId: actor.id,
          subject: 'RFQ-942 and RFQ-943',
          messages: { create: { direction: 'incoming', externalSenderId: email, bodyText: 'SKU PREV-20 qty 2 pcs', receivedAt: end } },
        },
      });

      const first = await match.preview(actor, from, to);
      expect(first.next).not.toBeNull();
      expect(first.next).not.toMatch(/^[\da-f-]{36}$/i);
      await expect(match.preview({ ...actor, id: randomUUID() }, from, to, first.next!)).rejects.toThrow('Invalid or expired cursor');
      await expect(match.preview(actor, from, from, first.next!)).rejects.toThrow('Invalid or expired cursor');
      // Archiving an already-scanned row cannot shift the next page's starting position.
      const scanned = first.items.find((item) => !item.subject)!;
      await prisma.salesIntakeThread.update({ where: { id: scanned.threadId }, data: { status: 'archived' } });
      await prisma.salesIntakeThread.create({
        data: {
          id: 'ffffffff-ffff-ffff-ffff-ffffffffffff', tenantId, sourceType: 'email',
          status: 'open', createdAt: start, ownerUserId: actor.id, subject: 'Late provider import',
          messages: { create: { direction: 'incoming', bodyText: 'Late mail', receivedAt: start, persistedAt: new Date(Date.now() + 1000) } },
        },
      });
      const second = await match.preview(actor, from, to, first.next!);
      expect(second.next).toBeNull();
      expect(first).toMatchObject({ from: start, to: end });
      const items = first.items.concat(second.items);
      expect(new Set(items.map((item) => item.threadId)).size).toBe(26);
      expect(first.counts.handled + second.counts.handled).toBe(4);
      expect(first.counts.wouldClose + second.counts.wouldClose).toBe(1);
      expect(first.counts.differences + second.counts.differences).toBe(1);
      expect(first.counts.new + second.counts.new).toBe(22);
      expect(items).toEqual(expect.arrayContaining([
        expect.objectContaining({ threadId: matchFixture.threadId, state: 'handled', closure: { eligible: true }, reasons: ['all_items_match'], targetNumber: 'RFQ-942', createdAt: start }),
        expect.objectContaining({ threadId: differenceFixture.threadId, state: 'differences', reasons: ['unverified_text', 'quantity:PREV-20'], createdAt: end }),
        expect.objectContaining({ threadId: revokedFixture.threadId, state: 'handled', closure: { eligible: false, reason: 'match_revoked' } }),
        expect.objectContaining({ threadId: workedFixture.threadId, state: 'handled', closure: { eligible: false, reason: 'task_human_modified' } }),
        expect.objectContaining({ threadId: deferredFixture.threadId, state: 'handled', closure: { eligible: false, reason: 'capture_not_open' } }),
        expect.objectContaining({ threadId: multiple.id, state: 'new', reasons: ['ambiguous'] }),
      ]));
      expect(items.some((item) => item.subject === 'Private email')).toBe(false);
      expect(await match.summary(from, to)).toEqual({ from: start, to: end, handled: 1, differences: 1, revoked: 1, preview: 0 });
      expect(await match.summary(from, from)).toMatchObject({ handled: 1, differences: 0, revoked: 0 });
      expect(await match.summary(to, to)).toMatchObject({ handled: 0, differences: 1, revoked: 1 });
      expect(await domainState(matchFixture)).toEqual({ thread: 'new', capture: 'controlled_new', task: 'open' });
      expect(await correctionEvents(matchFixture)).toBe(0);
      expect(await prisma.inboxThreadRead.count({ where: { tenantId } })).toBe(0);
      await expect(match.preview(actor, '2026-11-31', '2026-12-01')).rejects.toThrow('Invalid report period');
      await expect(match.summary('2026-02-29', '2026-03-01')).rejects.toThrow('Invalid report period');
      await expect(match.preview(actor, from, to, '-'.repeat(36))).rejects.toThrow('Invalid or expired cursor');
    } finally {
      if (applySetting === undefined) delete process.env.INBOX_MATCH_APPLY;
      else process.env.INBOX_MATCH_APPLY = applySetting;
      await prisma.salesIntakeThread.deleteMany({ where: { tenantId: otherTenantId } });
      await prisma.salesRfqLine.deleteMany({ where: { rfq: { tenantId, requesterCompanyId: company.id } } });
      await prisma.salesRfq.deleteMany({ where: { tenantId, requesterCompanyId: company.id } });
      await prisma.crmContact.deleteMany({ where: { companyId: company.id } });
      await prisma.crmCompany.delete({ where: { id: company.id } });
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
