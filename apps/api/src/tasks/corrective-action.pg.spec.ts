import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TasksService } from './tasks.service';

const pg = process.env.QUALITY_ACTION_PG_TESTS === 'true' && process.env.TEST_POSTGRES_URL ? describe : describe.skip;

pg('corrective action database contract', () => {
  const tenantId = 'quality-' + randomUUID();
  const foreign = tenantId + '-other';
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'quality@example.test', displayName: 'Quality reviewer',
    roles: ['director'], permissions: ['tasks.read', 'tasks.write', 'tasks.oversee', 'dashboard.read', 'claim.read'], principalType: 'human' };
  const owner: AuthUser = { id: randomUUID(), tenantId, login: 'case-owner@example.test', displayName: 'Case owner',
    roles: ['sales_manager'], permissions: ['tasks.read', 'tasks.write', 'claim.read'], principalType: 'human' };
  const context = new TenantContextService();
  const run = <T>(fn: () => T) => context.run(tenantId, fn);
  let db: PrismaClient;
  let tasks: TasksService;
  beforeAll(async () => {
    db = new PrismaClient({ datasources: { db: { url: process.env.TEST_POSTGRES_URL } } });
    const audit = { recordEvent: jest.fn() } as never;
    tasks = new TasksService(db as never, context, audit, new HandoffsService(db as never, context, audit));
    await db.authUser.create({ data: { id: owner.id, tenantId, login: owner.login, displayName: owner.displayName, rolesJson: owner.roles } });
  });
  afterAll(async () => {
    await db.handoff.deleteMany({ where: { tenantId } });
    await db.taskEvent.deleteMany({ where: { tenantId } });
    await db.task.deleteMany({ where: { tenantId } });
    await db.supportTicket.deleteMany({ where: { tenantId: { in: [tenantId, foreign] } } });
    await db.claim.deleteMany({ where: { tenantId } });
    await db.authUser.deleteMany({ where: { tenantId } });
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

  it('returns a recurring customer claim issue to the assigned owner before closing on later shipment evidence', async () => {
    const claim = await db.claim.create({ data: {
      tenantId, claimNo: 'CL-QA-104', status: 'accepted', claimType: 'from_customer', causeType: 'wrong_item',
      clientCompanyId: randomUUID(), clientCompanyName: 'Pine Mill Supply', responsibleUser: owner.displayName, timelineJson: [],
    } });
    const task = await run(() => tasks.createTask({
      title: 'Prevent mixed bearing sizes in replacement shipments', assigneeId: owner.id, responsibleRoleCode: owner.roles[0]!,
      nextAction: 'Check picking slips and monitor replacement shipments',
      correctiveAction: { action: 'start', sourceKind: 'claim', reference: claim.claimNo,
        containment: 'Separated the mixed bin and sent two inspected replacements', customerImpact: 'Customer assembly paused for one shift' },
    }, actor));
    expect(task).toMatchObject({ claimId: claim.id, claimNo: claim.claimNo, assigneeId: owner.id, correctiveAction: { reference: claim.id } });
    const plan = { action: 'plan' as const, revision: 1, dueDate: '2099-11-10',
      cause: 'Two bearing sizes shared a receiving bin', similarCases: 'Checked 12 picking slips and found one earlier substitution',
      measure: 'Separate bearing stock and scan the bin at picking', criterion: 'Zero wrong sizes in 10 consecutive dispatches, including replacements' };
    await run(() => tasks.updateTask(task.id, { correctiveAction: plan }, owner));
    const recurrence = { action: 'verify' as const, revision: 2, outcome: 'ineffective' as const, nextDueDate: '2099-11-18',
      observation: 'Dispatch QA-05 contained the wrong size. The replacement flow bypassed the bin scan.' };
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: recurrence }, { ...actor, principalType: 'ai' }))).rejects.toMatchObject({ status: 403 });
    await run(() => tasks.updateTask(task.id, { correctiveAction: recurrence }, actor));

    const queue = await run(() => tasks.getMyTasks(owner.id));
    expect(queue.items).toContainEqual(expect.objectContaining({ id: task.id, assigneeId: owner.id, status: 'in_progress',
      dueDate: '2099-11-18T00:00:00.000Z', correctiveAction: expect.objectContaining({ revision: 3, phase: 'rework' }) }));
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: { ...recurrence, revision: 3, outcome: 'effective' } }, actor)))
      .rejects.toMatchObject({ status: 409 });
    await run(() => tasks.updateTask(task.id, { correctiveAction: { ...plan, revision: 3, dueDate: '2099-11-18',
      measure: 'Require a size scan for regular and replacement dispatches' } }, owner));
    const closed = await run(() => tasks.updateTask(task.id, { correctiveAction: {
      action: 'verify', revision: 4, outcome: 'effective', observation: 'QA-06 through QA-15 passed, including three replacement dispatches',
    } }, actor));
    expect(closed).toMatchObject({ status: 'done', assigneeId: owner.id, completedAt: expect.any(String),
      correctiveAction: { revision: 5, phase: 'closed', review: { actorId: actor.id } } });
    expect(closed.history.filter(event => event.eventType === 'corrective_action_verify')).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorId: actor.id, detail: expect.objectContaining({ assigneeId: owner.id,
        correctiveAction: expect.objectContaining({ plan: expect.objectContaining({ measure: plan.measure }),
          review: expect.objectContaining({ observation: recurrence.observation }) }) }) }),
    ]));
    expect(await db.claim.findUniqueOrThrow({ where: { id: claim.id } })).toMatchObject({ status: 'accepted', timelineJson: [] });
  });

  it('keeps the assigned software-defect plan open until the monitoring sample meets its criterion', async () => {
    const reference = 'DEF-EXPORT-218';
    const task = await run(() => tasks.createTask({
      title: 'Prevent truncated invoice exports during rollover', assigneeId: owner.id, responsibleRoleCode: owner.roles[0]!,
      nextAction: 'Verify export totals against the ledger',
      correctiveAction: { action: 'start', sourceKind: 'software_defect', reference,
        containment: 'Paused the export job and reconciled the partial files', customerImpact: 'Three customers received their invoices a day late' },
    }, actor));
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: {
      action: 'not_required', revision: 1, rationale: 'Reviewed the original export incident', sourceReviewed: true,
    } }, { ...actor, principalType: 'ai' }))).rejects.toMatchObject({ status: 403 });
    const plan = { action: 'plan' as const, revision: 1, dueDate: '2099-12-01',
      cause: 'The exporter acknowledged a file before its final page was committed', similarCases: 'Audited 30 exports and found two prior partial files',
      measure: 'Commit every page and reconcile the row count before publishing', criterion: 'Seven daily exports including a month rollover match the ledger' };
    await run(() => tasks.updateTask(task.id, { correctiveAction: plan }, owner));
    const followUp = { action: 'verify' as const, revision: 2, outcome: 'insufficient' as const, nextDueDate: '2099-12-08',
      observation: 'Runs EX-01 to EX-03 match totals, but the month rollover has not occurred', sourceReviewed: true };
    await expect(run(() => tasks.updateTask(task.id, { correctiveAction: { ...followUp, sourceReviewed: false } }, actor)))
      .rejects.toMatchObject({ status: 400 });
    await run(() => tasks.updateTask(task.id, { correctiveAction: followUp }, actor));

    const queue = await run(() => tasks.getMyTasks(owner.id));
    expect(queue.items).toContainEqual(expect.objectContaining({ id: task.id, status: 'in_progress', dueDate: '2099-12-08T00:00:00.000Z',
      assigneeId: owner.id, correctiveAction: expect.objectContaining({ revision: 3, phase: 'planned',
        plan: expect.objectContaining({ criterion: plan.criterion }), review: expect.objectContaining({ outcome: 'insufficient' }) }) }));
    const closed = await run(() => tasks.updateTask(task.id, { correctiveAction: { action: 'verify', revision: 3,
      outcome: 'effective', observation: 'EX-01 to EX-07 match every ledger total, including the rollover on EX-06', sourceReviewed: true,
    } }, actor));
    expect(closed).toMatchObject({ status: 'done', assigneeId: owner.id, correctiveAction: { reference, revision: 4, phase: 'closed',
      externalSourceReviewed: true, review: { actorId: actor.id, outcome: 'effective' } } });
    expect(closed.history.filter(event => event.eventType === 'corrective_action_verify').map(event => event.detail)).toEqual(expect.arrayContaining([
      expect.objectContaining({ assigneeId: owner.id, dueDate: '2099-12-08T00:00:00.000Z', correctiveAction: expect.objectContaining({
        review: expect.objectContaining({ observation: followUp.observation }),
      }) }),
    ]));
    expect((await run(() => tasks.getMyTasks(owner.id))).items.some(item => item.id === task.id)).toBe(false);
  });
});
