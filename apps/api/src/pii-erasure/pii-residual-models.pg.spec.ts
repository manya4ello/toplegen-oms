import { PricingService } from '../pricing/pricing.service';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuthService } from '../auth/auth.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { QuotationsService } from '../quotations/quotations.service';
import type { QuotationRecord } from '../quotations/quotations.seed';
import { TasksService } from '../tasks/tasks.service';
import { SupportService } from '../support/support.service';
import { SavedViewsService } from '../saved-views/saved-views.service';
import { CompaniesService } from '../companies/companies.service';
import { DocumentGenerationService } from '../document-generation/document-generation.service';
import { PiiResidualErasureService } from './pii-residual-erasure.service';
import { PiiResidualErasureController } from './pii-residual-erasure.controller';
import { CURRENT_TEXT_KIND, CURRENT_TEXT_POLICY, identityDigest, parseCurrentTextSelection, residualDigest, type CurrentTextTarget, type ResidualFieldSelection } from './pii-residual-erasure.types';

const suite = process.env.BUG158_MODELS_PG_TESTS === 'true' ? describe : describe.skip;
suite('residual erasure of current text: native writers on guarded PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), companyId = randomUUID();
  const context = new TenantContextService(), requests = new RequestContextService();
  let base: PrismaService, db: PrismaService, auth: AuthService, audit: AuditService, service: PiiResidualErasureService;
  let quotations: QuotationsService, tasks: TasksService, support: SupportService, views: SavedViewsService, controller: PiiResidualErasureController, actor: AuthUser;
  let taskSeq = 0;
  const run = <T>(fn: () => T, who = actor) => context.run(who.tenantId, () => requests.run({ requestId: randomUUID(), auth: { source: 'session', actorUserId: who.id, sessionId: randomUUID(), authorizationEpoch: 0 } }, fn));
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Isolated guarded PostgreSQL required');
    base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `u12-${id}`, name: 'Synthetic U12', isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await base.crmCompany.create({ data: { id: companyId, tenantId, displayName: 'Synthetic', legalName: 'Synthetic' } });
    const operator = await base.authUser.create({ data: { tenantId, login: randomUUID(), email: `${randomUUID()}@example.test`, displayName: 'Synthetic operator', rolesJson: ['system_admin'] } });
    audit = new AuditService(db, context, requests);
    auth = new AuthService(db, audit, {} as never, context, {} as never, {} as never);
    actor = auth.identityActorFromRecord(operator);
    const rfqs = { withRfqWriteLock: (_id: string, fn: () => Promise<unknown>) => fn(), reloadFromDb: async () => undefined };
    const pricing = new PricingService(db, audit, { get: () => '10' } as never, context);
    quotations = new QuotationsService(rfqs as never, db, {} as never, audit, pricing, {} as never, context, {} as never, {} as never, {} as never);
    tasks = new TasksService(db, context, audit, {} as never);
    support = new SupportService(db, context); views = new SavedViewsService(db, context);
    service = new PiiResidualErasureService(db, context, requests, audit, new EmailConnectorAccessService(db), rfqs as never,
      { invalidateCommittedThreadCache: () => undefined } as never, undefined, undefined, undefined, quotations, auth);
    controller = new PiiResidualErasureController(service, {} as never);
  });
  afterAll(async () => { await base?.$disconnect(); });

  async function subject(self = false) {
    const user = self ? await base.authUser.findUniqueOrThrow({ where: { id: actor.id } }) : await base.authUser.create({ data: {
      tenantId, login: randomUUID(), email: `${randomUUID()}@example.test`, displayName: 'א 😀 Олег | Jane', rolesJson: [] } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetUserId: user.id, targetEmail: user.email!, requestedBy: 'synthetic', status: 'completed' } });
    return { user, job };
  }
  const whole = (field: string, value: string | null): ResidualFieldSelection => ({ field, sourceDigest: residualDigest(value), wholeField: true });
  const span = (field: string, value: string): ResidualFieldSelection => ({ field, sourceDigest: residualDigest(value), spans: [{ start: 4, end: 8 }] });
  const target = (family: CurrentTextTarget['family'], id: string, fields: ResidualFieldSelection[]): CurrentTextTarget => ({ family, id, fields, subjectConfirmed: true, notEvidence: true, effect: 'field-redaction' });
  const body = (targets: CurrentTextTarget[]) => ({ kind: CURRENT_TEXT_KIND, idempotencyKey: randomUUID(), targets });
  const preview = (job: string, targets: CurrentTextTarget[]) => run(() => controller.preview(job, body(targets), actor));
  const confirm = (job: string, p: { operationId: string; previewDigest: string }) => run(() => controller.confirm(job, p.operationId, { previewDigest: p.previewDigest }, actor));
  async function task(userId: string, overrides: Partial<Prisma.TaskUncheckedCreateInput> = {}) {
    const seq = ++taskSeq;
    return base.task.create({ data: { tenantId, taskSeq: seq, taskNo: `U12-${seq}`, title: 'א 😀 Олег | Jane', notes: 'א 😀 Олег | Jane', creatorId: actor.id,
      assigneeId: userId, assigneeName: 'Private role', executorId: userId, executorName: 'Private role', controlVersion: 1,
      nextAction: 'Continue', responsibleRoleCode: 'sales', sourceType: 'email', sourceId: randomUUID(), ...overrides } });
  }
  async function quote() {
    return base.salesQuotation.create({ data: { tenantId, quotationNo: `U12-${randomUUID()}`, status: 'draft', currentRevisionNo: 1,
      requesterCompanyId: companyId, requesterCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', currencyCode: 'USD', totalAmount: 'USD 0', validUntil: '2030-01-01',
      notes: 'א 😀 Олег | Jane', customerMessage: 'א 😀 Олег | Jane', revisionsJson: [{ revisionId: randomUUID(), revisionNo: 1, status: 'draft', currencyCode: 'USD',
        validUntil: '2030-01-01', createdAt: new Date().toISOString(), lines: [], subtotal: 'USD 0', totalAmount: 'USD 0', vat: { basis: 'undetermined', ratePct: 0 } }], timelineJson: [] } });
  }

  it('controller dispatch, canonical JSONB replay, exact Unicode span and TaskEvent preservation', async () => {
    const s = await subject(), t = await task(s.user.id);
    const event = await base.taskEvent.create({ data: { tenantId, taskId: t.id, eventType: 'created', actorType: 'human', actorId: actor.id, actorName: 'Evidence', detailJson: { original: t.title } } });
    const selection = body([target('tasks', t.id, [span('title', t.title), whole('assigneeName', t.assigneeName)])]);
    const p = await run(() => controller.preview(s.job.id, selection, actor));
    expect(p.policyVersion).toBe(CURRENT_TEXT_POLICY);
    const persisted = await base.piiResidualOperation.findUniqueOrThrow({ where: { id: p.operationId } });
    expect(persisted.requestDigest).toBe(identityDigest({ jobId: s.job.id, selection: parseCurrentTextSelection(persisted.selectionJson), policy: CURRENT_TEXT_POLICY }));
    const first = await confirm(s.job.id, p);
    expect(await confirm(s.job.id, p)).toEqual(first);
    expect(await run(() => controller.get(s.job.id, p.operationId, actor))).toEqual(first);
    const saved = await base.task.findUniqueOrThrow({ where: { id: t.id } });
    expect(saved).toMatchObject({ title: 'א 😀 [Erased] | Jane', assigneeName: null, assigneeId: t.assigneeId, executorName: t.executorName, status: t.status, dueDate: t.dueDate, nextAction: t.nextAction });
    expect(await base.taskEvent.findUnique({ where: { id: event.id } })).toEqual(event);
    expect(await base.piiAnonymizationLog.count({ where: { tenantId, entityId: t.id } })).toBe(1);
    expect(await base.authAuditEvent.count({ where: { tenantId, entityId: p.operationId } })).toBe(1);
    await run(() => tasks.updateTask(t.id, { notes: 'Fresh edit after reload' }, actor));
    expect((await base.task.findUniqueOrThrow({ where: { id: t.id } })).notes).toBe('Fresh edit after reload');
  });

  it('another AI author permits selected personal spans, old payload keeps old meaning', async () => {
    const s = await subject(), value = 'א 😀 Олег | Jane';
    const log = await base.aiInteractionLog.create({ data: { tenantId, userId: actor.id, source: 'help', question: value, answer: value } });
    const old = await run(() => service.preview(s.job.id, { idempotencyKey: randomUUID(), targets: [{ family: 'ai_interaction_logs', id: log.id, subjectConfirmed: true, notEvidence: true, fields: [span('question', value)] }] }, actor));
    expect(JSON.stringify(old.results)).toContain('interaction_not_subject');
    await confirm(s.job.id, old);
    const p = await preview(s.job.id, [target('ai_interaction_logs', log.id, [span('question', value), span('answer', value)])]);
    await confirm(s.job.id, p);
    expect(await base.aiInteractionLog.findUnique({ where: { id: log.id } })).toMatchObject({ userId: actor.id, question: 'א 😀 [Erased] | Jane', answer: 'א 😀 [Erased] | Jane' });
  });

  it('explicit RFQ without matching contact and CRM author text retain adjacent persons', async () => {
    const s = await subject(), value = 'א 😀 Олег | Jane';
    const rfq = await base.salesRfq.create({ data: { tenantId, rfqNo: randomUUID(), requesterCompanyId: companyId, requesterCompanyName: 'Synthetic', responsibleUserName: 'Synthetic', status: 'new', receivedAt: new Date(), notes: value } });
    const activity = await base.crmActivity.create({ data: { tenantId, companyId, date: new Date(), type: 'note', title: value, body: value, createdBy: value } });
    const p = await preview(s.job.id, [target('sales_rfqs', rfq.id, [span('notes', value)]), target('crm_activities', activity.id, [span('body', value), span('createdBy', value)])]);
    await confirm(s.job.id, p);
    expect((await base.salesRfq.findUniqueOrThrow({ where: { id: rfq.id } })).notes).toBe('א 😀 [Erased] | Jane');
    expect(await base.crmActivity.findUnique({ where: { id: activity.id } })).toMatchObject({ title: value, body: 'א 😀 [Erased] | Jane', createdBy: 'א 😀 [Erased] | Jane' });
  });

  it('in-flight native task writer is rejected after erasure; no late TaskEvent is appended', async () => {
    const s = await subject(), t = await task(s.user.id);
    const native = tasks as unknown as { getTaskState(id: string): Promise<import('../tasks/tasks.types').TaskItem> };
    const original = native.getTaskState.bind(tasks);
    let entered!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { resume = resolve; });
    const delayed = jest.spyOn(native, 'getTaskState').mockImplementationOnce(async id => { const row = await original(id); entered(); await gate; return row; });
    const p = await preview(s.job.id, [target('tasks', t.id, [span('notes', t.notes!)])]);
    const writing = run(() => tasks.updateTask(t.id, { notes: t.notes }, actor));
    const rejected = expect(writing).rejects.toThrow('changed');
    try { await ready; await confirm(s.job.id, p); } finally { resume(); delayed.mockRestore(); }
    await rejected;
    expect((await base.task.findUniqueOrThrow({ where: { id: t.id } })).notes).toBe('א 😀 [Erased] | Jane');
    expect(await base.taskEvent.count({ where: { tenantId, taskId: t.id } })).toBe(0);
  });

  it('native CRM writer that already read the old source cannot restore it', async () => {
    const s = await subject(), value = 'א 😀 Олег | Jane';
    const activity = await base.crmActivity.create({ data: { tenantId, companyId, date: new Date(), type: 'note', title: value, body: value, createdBy: actor.displayName } });
    const companies = new CompaniesService(db, audit, context);
    const p = await preview(s.job.id, [target('crm_activities', activity.id, [span('body', value)])]);
    let entered!: () => void, resume!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { resume = resolve; });
    const original = db.crmActivity.updateMany.bind(db.crmActivity);
    const delayed = jest.spyOn(db.crmActivity, 'updateMany').mockImplementationOnce((async (args: Parameters<typeof original>[0]) => {
      entered(); await gate; return original(args);
    }) as never);
    const writing = run(() => companies.updateActivity(companyId, activity.id, { body: value }, actor));
    const rejected = expect(writing).rejects.toThrow('changed');
    try { await ready; await confirm(s.job.id, p); } finally { resume(); delayed.mockRestore(); }
    await rejected;
    expect((await base.crmActivity.findUniqueOrThrow({ where: { id: activity.id } })).body).toBe('א 😀 [Erased] | Jane');
  });

  it('nonadmin author recovers only the exact completed receipt after erasing its own authorship label', async () => {
    const user = await base.authUser.create({ data: { tenantId, login: randomUUID(), email: `${randomUUID()}@example.test`, displayName: 'Synthetic private author',
      rolesJson: ['commercial_director'] } });
    const owner = auth.identityActorFromRecord(user);
    expect(owner.roles).not.toContain('system_admin');
    expect(owner.permissions).toEqual(expect.arrayContaining(['compliance.manage', 'companies.read', 'companies.write']));
    const company = await base.crmCompany.create({ data: { tenantId, displayName: 'Synthetic author company', legalName: 'Synthetic', managerUserId: user.id } });
    const activity = await base.crmActivity.create({ data: { tenantId, companyId: company.id, date: new Date(), type: 'note', title: 'Keep title', body: 'Keep body', createdBy: user.displayName } });
    const job = await base.dataErasureJob.create({ data: { tenantId, targetUserId: user.id, targetEmail: user.email!, requestedBy: 'synthetic', status: 'completed' } });
    const selection = body([target('crm_activities', activity.id, [whole('createdBy', activity.createdBy)])]);
    const p = await run(() => controller.preview(job.id, selection, owner), owner);
    const receipt = await run(() => controller.confirm(job.id, p.operationId, { previewDigest: p.previewDigest }, owner), owner);
    expect(await run(() => controller.get(job.id, p.operationId, owner), owner)).toEqual(receipt);
    expect(await run(() => controller.confirm(job.id, p.operationId, { previewDigest: p.previewDigest }, owner), owner)).toEqual(receipt);
    expect(await run(() => controller.preview(job.id, selection, owner), owner)).toEqual(receipt);
    expect(JSON.stringify(receipt)).not.toContain(user.displayName);
    expect(await base.crmActivity.findUnique({ where: { id: activity.id } })).toMatchObject({ createdBy: '[Erased]', body: 'Keep body' });
    await expect(run(() => controller.preview(job.id, body([target('crm_activities', activity.id, [whole('body', activity.body)])]), owner), owner)).rejects.toThrow('Only the author');
    await expect(run(() => controller.review(job.id, { kind: CURRENT_TEXT_KIND, family: 'crm_activities', id: activity.id, subjectConfirmed: true }, owner), owner)).rejects.toThrow('Only the author');
    await expect(run(() => controller.get(job.id, p.operationId, actor))).rejects.toThrow('not found');
    await base.authUser.update({ where: { id: owner.id }, data: { rolesJson: [] } });
    await expect(run(() => controller.get(job.id, p.operationId, owner), owner)).rejects.toThrow('compliance');
  });

  it('role IDs override assertion; inaccessible task and mixed unauthorized batch have no effects', async () => {
    const s = await subject(), t = await task(actor.id), value = t.title;
    const p = await preview(s.job.id, [target('tasks', t.id, [whole('assigneeName', t.assigneeName)])]);
    expect(JSON.stringify(p.results)).toContain('role_not_subject'); await confirm(s.job.id, p);
    const secret = await base.supportTicket.create({ data: { tenantId: otherTenant, ticketNo: randomUUID(), subject: value, createdById: actor.id, createdByName: 'Other tenant' } });
    await expect(preview(s.job.id, [target('tasks', t.id, [span('title', value)]), target('support_tickets', secret.id, [span('subject', value)])])).rejects.toThrow();
    expect((await base.task.findUniqueOrThrow({ where: { id: t.id } })).title).toBe(value);
    const denied = { ...actor, permissions: actor.permissions.filter(p => p !== 'tasks.read') };
    await base.authUser.update({ where: { id: actor.id }, data: { rolesJson: [], permissionsJson: denied.permissions } });
    try { await expect(preview(s.job.id, [target('tasks', t.id, [span('title', value)])])).rejects.toThrow(); }
    finally { await base.authUser.update({ where: { id: actor.id }, data: { rolesJson: ['system_admin'], permissionsJson: [] } }); }
  });

  it('stale source, unknown JSON field, duplicates, tampering and audit failure reject atomically', async () => {
    const s = await subject(), t = await task(s.user.id), pick = target('tasks', t.id, [span('title', t.title)]);
    for (const selection of [body([pick, pick]), body([{ ...pick, fields: [whole('filters', '{}')] }]), { ...body([pick]), unknown: {} }]) {
      await expect(run(() => controller.preview(s.job.id, selection, actor))).rejects.toThrow();
    }
    const p = await preview(s.job.id, [pick]);
    await base.task.update({ where: { id: t.id }, data: { title: 'changed' } });
    await expect(confirm(s.job.id, p)).rejects.toThrow('changed');
    const t2 = await task(s.user.id), p2 = await preview(s.job.id, [target('tasks', t2.id, [span('title', t2.title)])]);
    await expect(run(() => service.confirm(s.job.id, p2.operationId, { previewDigest: '0'.repeat(64) }, actor))).rejects.toThrow();
    const fail = jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('Synthetic audit failure'));
    try { await expect(confirm(s.job.id, p2)).rejects.toThrow('Synthetic audit'); } finally { fail.mockRestore(); }
    expect((await base.task.findUniqueOrThrow({ where: { id: t2.id } })).title).toBe(t2.title);
    expect((await base.piiResidualOperation.findUniqueOrThrow({ where: { id: p2.operationId } })).state).toBe('preview');
  });

  it('support native visibility excludes internal messages and preserves same-assignment erased snapshot', async () => {
    const s = await subject(), value = 'א 😀 Олег | Jane';
    const ticket = await run(() => support.createTicket(tenantId, { id: s.user.id, name: 'Private', role: 'tenant' }, { subject: value, description: value }));
    await base.supportTicket.update({ where: { id: ticket.id }, data: { assignedToId: s.user.id, assignedToName: 'Private' } });
    const internal = await base.supportTicketMessage.create({ data: { ticketId: ticket.id, authorId: s.user.id, authorName: 'Private', authorRole: 'staff', body: value, isInternal: true } });
    await expect(run(() => controller.review(s.job.id, { kind: CURRENT_TEXT_KIND, family: 'support_ticket_messages', id: internal.id, subjectConfirmed: true }, actor))).rejects.toThrow('not found');
    const message = await base.supportTicketMessage.findFirstOrThrow({ where: { ticketId: ticket.id, isInternal: false } });
    const p = await preview(s.job.id, [target('support_tickets', ticket.id, [span('subject', value), whole('assignedToName', 'Private')]), target('support_ticket_messages', message.id, [span('body', value), whole('authorName', 'Private')])]);
    await confirm(s.job.id, p);
    await run(() => support.updateTicket(ticket.id, { assignedToId: s.user.id, assignedToName: 'Private', priority: 'high' }, tenantId));
    expect(await base.supportTicket.findUnique({ where: { id: ticket.id } })).toMatchObject({ subject: 'א 😀 [Erased] | Jane', assignedToName: null, priority: 'high' });
    expect(await base.supportTicketMessage.findUnique({ where: { id: message.id } })).toMatchObject({ body: 'א 😀 [Erased] | Jane', authorName: '[Erased]' });
    expect(await base.supportTicketMessage.findUnique({ where: { id: internal.id } })).toEqual(internal);
  });

  it('deletes exact own private view; shared views survive, private other-owner access stays denied', async () => {
    const self = await subject(true), other = await subject();
    for (const scope of ['private', 'team', 'everyone']) {
      const view = await run(() => views.create({ entityType: 'quotations', name: 'Private query', filters: { q: 'Synthetic' }, scope: scope as 'private' | 'team' | 'everyone' }, actor));
      const review = await run(() => service.review(self.job.id, { kind: CURRENT_TEXT_KIND, family: 'user_saved_views', id: view.id, subjectConfirmed: true }, actor)) as { sourceDigest: string };
      const p = await preview(self.job.id, [{ ...target('user_saved_views', view.id, []), effect: 'private-view-deletion', sourceDigest: review.sourceDigest }]);
      const first = await confirm(self.job.id, p); expect(await confirm(self.job.id, p)).toEqual(first);
      if (scope === 'private') {
        expect(await base.userSavedView.findUnique({ where: { id: view.id } })).toBeNull();
        await expect(run(() => views.update(view.id, { name: 'Stale restoration' }, actor))).rejects.toThrow();
      } else expect(await base.userSavedView.findUnique({ where: { id: view.id } })).not.toBeNull();
    }
    const foreignPrivate = await base.userSavedView.create({ data: { tenantId, userId: other.user.id, entityType: 'quotations', name: 'Other private' } });
    await expect(run(() => service.review(other.job.id, { kind: CURRENT_TEXT_KIND, family: 'user_saved_views', id: foreignPrivate.id, subjectConfirmed: true }, actor))).rejects.toThrow('not found');
  });

  it('quotation stale cache cannot restore text; normal fresh native writer still works', async () => {
    const s = await subject(), q = await quote();
    const native = quotations as unknown as { getQuotationRecord(id: string): Promise<QuotationRecord>; writeQuotationWith(tx: Prisma.TransactionClient, value: QuotationRecord): Promise<number> };
    const stale = await run(() => native.getQuotationRecord(q.id));
    const p = await preview(s.job.id, [target('sales_quotations', q.id, [span('notes', q.notes!)])]);
    await confirm(s.job.id, p);
    await expect(run(() => native.writeQuotationWith(db, stale))).rejects.toThrow('changed');
    expect((await run(() => native.getQuotationRecord(q.id))).quotation.notes).toBe('א 😀 [Erased] | Jane');
    await run(() => quotations.updateValidUntil(q.id, '2031-01-01', actor));
    expect(await base.salesQuotation.findUnique({ where: { id: q.id } })).toMatchObject({ notes: 'א 😀 [Erased] | Jane', validUntil: '2031-01-01', customerMessage: q.customerMessage });
  });

  it.each(['issued', 'sent', 'accepted'])('preserves %s quote regardless of operator assertion', async state => {
    const s = await subject(), q = await quote();
    await base.salesQuotation.update({ where: { id: q.id }, data: { documentStatusLegal: state } });
    const p = await preview(s.job.id, [target('sales_quotations', q.id, [whole('notes', q.notes)])]);
    expect(JSON.stringify(p.results)).toContain('operational_or_document_evidence'); await confirm(s.job.id, p);
    expect((await base.salesQuotation.findUniqueOrThrow({ where: { id: q.id } })).notes).toBe(q.notes);
  });

  it('generated document between preview/confirm protects source; native late pre-erasure render is rejected', async () => {
    const s = await subject(), q = await quote(), p = await preview(s.job.id, [target('sales_quotations', q.id, [whole('notes', q.notes)])]);
    const pdf = Buffer.from('%PDF-1.7\nSynthetic U12\n%%EOF');
    await base.docGeneratedDocument.create({ data: { tenantId, entityType: 'quotation', entityId: q.id, documentType: 'quotation', language: 'en', version: 1,
      title: 'Synthetic', htmlContent: '<p>Synthetic</p>', sendStatus: 'created', createdByLogin: 'synthetic', sourceRevisionId: 'synthetic-r1', sourceRevisionNo: 1,
      renderSnapshotJson: { synthetic: true }, pdfContent: new Uint8Array(pdf), artifactSize: pdf.length, artifactSha256: createHash('sha256').update(pdf).digest('hex') } });
    await expect(confirm(s.job.id, p)).rejects.toThrow('changed');
    const fresh = await quote(), p2 = await preview(s.job.id, [target('sales_quotations', fresh.id, [whole('notes', fresh.notes)])]);
    await confirm(s.job.id, p2);
    const documents = new DocumentGenerationService(db, quotations, {} as never, {} as never, audit, {} as never, context, {} as never, {} as never, {} as never);
    const native = documents as unknown as { createPersistentArtifactWithRetry(entityType: string, id: string, type: string, lang: string, build: () => Promise<never>, version: number): Promise<unknown> };
    const build = jest.fn(async (): Promise<never> => { throw new Error('Must not render stale source'); });
    await expect(run(() => native.createPersistentArtifactWithRetry('quotation', fresh.id, 'quotation', 'en', build, fresh.participantsVersion))).rejects.toThrow('Quotation changed');
    expect(build).not.toHaveBeenCalled();
  });
});
