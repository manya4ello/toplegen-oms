import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { TasksService } from './tasks.service';

const pg = process.env.QUALITY_ACTION_PG_TESTS === 'true' && process.env.TEST_POSTGRES_URL ? describe : describe.skip;

pg('corrective action database contract', () => {
  const tenantId = 'quality-' + randomUUID();
  const foreign = tenantId + '-other';
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'quality@example.test', displayName: 'Quality reviewer',
    roles: ['director'], permissions: ['tasks.read', 'tasks.write', 'tasks.oversee', 'dashboard.read'] };
  const context = new TenantContextService();
  const run = <T>(fn: () => T) => context.run(tenantId, fn);
  let db: PrismaClient;
  let tasks: TasksService;
  beforeAll(() => {
    db = new PrismaClient({ datasources: { db: { url: process.env.TEST_POSTGRES_URL } } });
    tasks = new TasksService(db as never, context, { recordEvent: jest.fn() } as never, { cancelPendingForEntity: jest.fn() } as never);
  });
  afterAll(async () => {
    await db.taskEvent.deleteMany({ where: { tenantId } });
    await db.task.deleteMany({ where: { tenantId } });
    await db.supportTicket.deleteMany({ where: { tenantId: { in: [tenantId, foreign] } } });
    await db.$disconnect();
  });
  it('isolates sources by tenant and accepts exactly one decision at the displayed revision', async () => {
    const [ticket, other] = await Promise.all([tenantId, foreign].map(tenant => db.supportTicket.create({ data: {
      tenantId: tenant, ticketNo: 'Q-' + randomUUID(), subject: 'Synthetic service defect', createdById: actor.id, createdByName: actor.displayName } })));
    const task = await db.task.create({ data: { tenantId, taskNo: 'TASK-Q1', taskSeq: 1, title: 'Review service defect',
      sourceType: 'manual', controlVersion: 1, assigneeId: actor.id, creatorId: actor.id, nextAction: 'Check the source', responsibleRoleCode: 'director' } });
    const start = { action: 'start' as const, sourceKind: 'support_ticket' as const, containment: 'Rolled back release', customerImpact: 'Delayed reports' };
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: { ...start, reference: other!.id } }, actor))).rejects.toMatchObject({ status: 404 });
    await run(() => tasks.updateTask(task.id, { correctiveAction: { ...start, reference: ticket!.ticketNo } }, actor));
    const verifyLater = { action: 'plan' as const, revision: 1, cause: 'Invalid input', similarCases: 'Two previous releases checked',
      measure: 'Added input check', criterion: 'Ten correct reports', dueDate: '2099-09-01' };
    const results = await Promise.allSettled([
      run(() => tasks.updateTask(task.id, { correctiveAction: verifyLater }, actor)),
      run(() => tasks.updateTask(task.id, { correctiveAction: verifyLater }, actor)),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(await db.taskEvent.count({ where: { tenantId, taskId: task.id } })).toBe(2);
    await expect(db.task.update({ where: { id: task.id }, data: { status: 'done' } })).rejects.toThrow();
    const verify = { action: 'verify' as const, revision: 2, outcome: 'insufficient' as const, observation: 'Only three reports', nextDueDate: '2099-09-02' };
    const lostSourceAccess: AuthUser = { ...actor, permissions: ['tasks.write', 'tasks.oversee'] };
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: verify }, lostSourceAccess))).rejects.toMatchObject({ status: 403 });
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: verify }, { ...actor, principalType: 'service' }))).rejects.toMatchObject({ status: 403 });
    expect((await run(() => tasks.updateTask(task.id, { correctiveAction: verify }, actor))).correctiveAction?.phase).toBe('planned');
    const ineffective = { ...verify, revision: 3, outcome: 'ineffective' as const, observation: 'One defect recurred', nextDueDate: '2099-09-03' };
    expect((await run(() => tasks.updateTask(task.id, { correctiveAction: ineffective }, actor))).correctiveAction?.phase).toBe('rework');
    await run(() => tasks.updateTask(task.id, { correctiveAction: { ...verifyLater, revision: 4, measure: 'Validate both input paths' } }, actor));
    const close = await Promise.allSettled([
      run(() => tasks.updateTask(task.id, { status: 'done' }, actor)),
      run(() => tasks.updateTask(task.id, { correctiveAction: {
        action: 'verify', revision: 5, outcome: 'effective', observation: 'All ten reports matched record RUN-10' } }, actor)),
    ]);
    expect(close[0]).toMatchObject({ status: 'rejected', reason: { status: 409 } });
    expect(close[1]?.status).toBe('fulfilled');
    const done = await run(() => tasks.getTask(task.id, actor));
    expect(done).toMatchObject({ status: 'done', correctiveAction: { reference: ticket!.id, phase: 'closed' } });
    expect(await db.taskEvent.count({ where: { tenantId, taskId: task.id, eventType: 'corrective_action_verify' } })).toBe(3);
    expect(await db.supportTicket.findUniqueOrThrow({ where: { id: ticket!.id } })).toMatchObject({ status: 'new' });
    const pending = await db.task.create({ data: { tenantId, taskNo: 'TASK-Q2', taskSeq: 2, title: 'Assess a different consequence',
      sourceType: 'manual', controlVersion: 1, assigneeId: actor.id, nextAction: 'Assess', responsibleRoleCode: 'director' } });
    await run(() => tasks.updateTask(pending.id, { correctiveAction: { ...start, reference: ticket!.id } }, actor));
    await db.supportTicket.delete({ where: { id: ticket!.id } });
    await expect(run(() => tasks.updateTask(pending.id, { correctiveAction: {
      action: 'not_required', revision: 1, rationale: 'Reviewed source' } }, actor))).rejects.toMatchObject({ status: 404 });
    expect(await db.task.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: 'open' });
  });
});
