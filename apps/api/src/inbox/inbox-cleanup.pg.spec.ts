import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { CaptureService } from '../capture/capture.service';
import { IdempotencyService } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { InboxCleanupService } from './inbox-cleanup.service';
import { InboxMachineMessagePolicyService } from './inbox-machine-message-policy.service';
import { InboxOutcomeService } from './inbox-outcome.service';

jest.setTimeout(120_000);

// Only a disposable database named twice may be written to.
const describePostgres =
  process.env.TEST_POSTGRES_URL && process.env.DATABASE_URL === process.env.TEST_POSTGRES_URL ? describe : describe.skip;

describePostgres('Inbox cleanup on real PostgreSQL', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'inbox-cleanup-pg@example.test',
    displayName: 'Inbox Cleanup PG User',
    roles: ['system_admin'],
    permissions: ['inbox.read', 'inbox.write', 'tasks.oversee'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  const previewAll = () => cleanup.preview({ before: '2026-12-31T23:59:59.999Z' }, actor);
  let prisma: PrismaService;
  let cleanup: InboxCleanupService;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'Inbox Cleanup PG Tenant',
        slug: `inbox-cleanup-pg-${tenantId}`,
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
    const audit = new AuditService(prisma, tenantContext as never, { get: () => null } as never);
    const tasks = new TasksService(
      prisma,
      tenantContext as never,
      audit,
      new HandoffsService(prisma, tenantContext as never, audit),
    );
    const outcomes = new InboxOutcomeService(
      prisma,
      tenantContext as never,
      new IdempotencyService(prisma),
      { requireThreadCapabilities: async () => undefined, rememberCommittedOutcome: () => undefined } as never,
      new CaptureService(prisma, tenantContext as never, tasks),
      tasks,
      audit,
    );
    cleanup = new InboxCleanupService(prisma, tenantContext as never, new InboxMachineMessagePolicyService(), outcomes);
  });

  afterEach(async () => {
    await prisma.apiIdempotencyKey.deleteMany({ where: { tenantId } });
    await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
    await prisma.inboxCleanupItem.deleteMany({ where: { tenantId } });
    await prisma.inboxCleanupRun.deleteMany({ where: { tenantId } });
    await prisma.captureEvent.deleteMany({ where: { tenantId } });
    await prisma.captureRecord.deleteMany({ where: { tenantId } });
    await prisma.taskEvent.deleteMany({ where: { tenantId } });
    await prisma.handoff.deleteMany({ where: { tenantId } });
    await prisma.task.deleteMany({ where: { tenantId } });
    await prisma.salesIntakeMessage.deleteMany({ where: { thread: { tenantId } } });
    await prisma.salesIntakeThread.deleteMany({ where: { tenantId } });
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await prisma.$disconnect();
    }
    process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
  });

  /** A thread whose controlled task exists only because the classifier failed: what cleanup corrects. */
  async function failedClassification(sequence: number) {
    const [threadId, messageId, taskId, captureId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await prisma.task.create({
      data: {
        id: taskId,
        tenantId,
        taskSeq: 900_000_000 + sequence,
        taskNo: `TASK-CLEANUP-${sequence}`,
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
        dedupNamespace: `cleanup:${captureId}`,
        dedupKeyHash: captureId.replaceAll('-', ''),
        actionability: 'actionable',
        classificationStatus: 'failed',
        ambiguityJson: { failureCause: 'provider_error' },
        disposition: 'controlled_new',
        controlledTaskId: taskId,
        primaryEntityType: 'inbox_thread',
        primaryEntityId: threadId,
      },
    });
    await prisma.salesIntakeThread.create({
      data: {
        id: threadId,
        tenantId,
        sourceType: 'email',
        subject: `Historical classifier failure ${sequence}`,
        status: 'new',
        linkedEntityType: 'capture',
        linkedEntityId: captureId,
        messages: {
          create: {
            id: messageId,
            direction: 'incoming',
            senderText: 'customer@example.test',
            bodyText: 'Historical message',
            receivedAt: new Date('2026-07-01T00:00:00.000Z'),
            parsedJson: {},
          },
        },
      },
    });
    return { threadId, taskId, captureId };
  }

  const noteByPerson = (taskId: string) =>
    prisma.taskEvent.create({
      data: {
        id: randomUUID(),
        tenantId,
        taskId,
        eventType: 'note_added',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
      },
    });

  it('previews a task a person already touched as excluded, and apply leaves its thread alone', async () => {
    const fixture = await failedClassification(4);
    await noteByPerson(fixture.taskId);

    const preview = await previewAll();
    expect(preview).toMatchObject({ candidateCount: 1, eligibleCount: 0, excludedCount: 1 });

    await cleanup.apply(preview.runId, { previewToken: preview.previewToken }, actor);
    expect(await prisma.salesIntakeThread.findUnique({ where: { id: fixture.threadId } })).toMatchObject({
      status: 'new',
    });
    expect(await prisma.captureEvent.count({ where: { tenantId, captureId: fixture.captureId } })).toBe(0);
  });

  it('excludes a task changed by a person after preview and preserves the thread', async () => {
    const fixture = await failedClassification(1);
    const preview = await previewAll();
    await noteByPerson(fixture.taskId);

    const result = await cleanup.apply(preview.runId, { previewToken: preview.previewToken }, actor);

    expect(result.results).toEqual([expect.objectContaining({ threadId: fixture.threadId, status: 'excluded' })]);
    expect(await prisma.salesIntakeThread.findUnique({ where: { id: fixture.threadId } })).toMatchObject({
      status: 'new',
    });
    expect(await prisma.inboxCleanupItem.findFirst({ where: { tenantId, runId: preview.runId } })).toMatchObject({
      applyStatus: 'excluded_at_apply',
    });
  });

  it('resumes bounded pages without duplicate corrections, keeps report evidence and protects its thread', async () => {
    const first = await failedClassification(2);
    const second = await failedClassification(3);
    const preview = await previewAll();
    const { runId, previewToken } = preview;

    const pageOne = await cleanup.apply(runId, { previewToken, limit: 1 }, actor);
    expect(pageOne.processedCount).toBe(1);
    expect(pageOne.remainingCount).toBe(1);

    const pageTwo = await cleanup.apply(runId, { previewToken, cursor: pageOne.nextCursor ?? undefined, limit: 1 }, actor);
    expect(pageTwo.remainingCount).toBe(0);

    expect(
      await prisma.captureEvent.count({
        where: {
          tenantId,
          captureId: { in: [first.captureId, second.captureId] },
          eventType: 'classification_corrected',
        },
      }),
    ).toBe(2);
    const reportItems = await prisma.inboxCleanupItem.findMany({ where: { tenantId, runId, applyStatus: 'applied' } });
    expect(reportItems).toHaveLength(2);
    expect(reportItems.every((item) => item.priorStateJson && item.resultStateJson)).toBe(true);
    await expect(prisma.salesIntakeThread.delete({ where: { id: first.threadId } })).rejects.toThrow();
  });
});
