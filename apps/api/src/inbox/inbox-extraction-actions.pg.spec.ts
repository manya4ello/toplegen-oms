import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Prisma } from '@prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { CaptureService } from '../capture/capture.service';
import { RequestContextService } from '../common/request-context.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CompaniesService } from '../companies/companies.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { PricingService } from '../pricing/pricing.service';
import { ProductsService } from '../products/products.service';
import { QuotationsService } from '../quotations/quotations.service';
import { RETENTION_POLICY_VERSION } from '../retention-policy/retention-category-policy';
import { RetentionPrivatePayloadsService } from '../retention-policy/retention-private-payloads.service';
import { RfqsService } from '../rfqs/rfqs.service';
import type { ReviewedRfqIntakeCommand } from '../rfqs/rfqs.types';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';
import { AuditService } from '../users/audit.service';
import { senderMetadataHash } from './extraction/inbox-candidates-receipt';
import { parseExtractionActionPrepare } from './extraction/inbox-extraction-actions.contract';
import type { ExtractionActionPrepare } from './extraction/inbox-extraction-actions.contract';
import { buildExtractionReviewBaseline, canonicalReviewJson } from './extraction/inbox-extraction-review-snapshot';
import { InboxExtractionSourceService } from './extraction/inbox-extraction-source.service';
import { InboxExtractionActionsService } from './inbox-extraction-actions.service';
import { InboxExtractionReviewService } from './inbox-extraction-review.service';

jest.mock('../procurement/supplier-document-extraction.service', () => ({
  SupplierDocumentExtractionService: class {},
}));
jest.mock('../ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('./inbox.service', () => ({ InboxService: class {} }));

const describePg = process.env.FEAT066_INBOX_EXTRACTION_ACTIONS_PG_TESTS === 'true' ? describe : describe.skip;
const digest = (value: unknown) =>
  createHash('sha256')
    .update(canonicalReviewJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
jest.setTimeout(30_000);

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
/** Observes a promise at once, so an early rejection behind a barrier is not unhandled. */
const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ status: 'fulfilled' as const, value }),
    (reason) => ({ status: 'rejected' as const, reason }),
  );
const winners = <T extends { status: string }>(results: T[]) => results.filter((one) => one.status === 'fulfilled');
const loser = <T extends { status: string }>(results: T[]) => results.find((one) => one.status === 'rejected');
const REUSED = { response: { code: 'EMAIL_ACTION_OPERATION_REUSED' } };
const CONSUMED = { response: { code: 'EMAIL_ACTION_ITEMS_CONSUMED' } };
const WITHHELD = { schemaVersion: 1, status: 'withheld', reason: 'current_action_access_required' };

type Hook = (
  context: { db: Prisma.TransactionClient; original: (...args: any[]) => Promise<any> },
  ...args: any[]
) => Promise<unknown>;
type Hooks = Record<string, Record<string, Hook>>;

describePg('Controlled actions from reviewed extraction on real PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), role = `actions-${randomUUID()}`;
  const permissions: PermissionCode[] = [
    'inbox.read',
    'inbox.write',
    'products.read',
    'companies.read',
    'rfq.read',
    'rfq.write',
    'products.write',
    'companies.write',
    'sales_order.read',
    'sales_order.manage',
    'quotation.read',
    'quotation.manage',
    'pricing.cost.read',
    'pricing.margin.read',
    'pricing.supplier_terms.read',
  ];
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: `actions-${randomUUID()}`,
    displayName: 'Synthetic action operator',
    roles: [role],
    permissions,
  };
  const tenant = new TenantContextService();
  const run = <T>(work: () => T) => tenant.run(tenantId, work);
  let prisma: PrismaService,
    source: InboxExtractionSourceService,
    reviews: InboxExtractionReviewService,
    actions: InboxExtractionActionsService;
  let directory: string;
  let products: ProductsService,
    companies: CompaniesService,
    audit: AuditService,
    rfqs: RfqsService,
    quotations: QuotationsService;
  let salesOrders: SalesOrdersService;
  let access: EmailConnectorAccessService;
  const uploadsRoot = path.resolve(process.cwd(), 'uploads');

  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    )
      throw new Error('Actions PG requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL and auto-connect');
    prisma = new PrismaService(tenant);
    await prisma.connectIfConfigured();
    for (const id of [tenantId, otherTenant])
      await prisma.tenant.create({
        data: {
          id,
          slug: `actions-${id}`,
          name: 'Synthetic action proof',
          trialEndsAt: new Date('2030-01-01'),
          isTestTenant: true,
        },
      });
    await run(async () => {
      await prisma.authRole.create({
        data: {
          tenantId,
          code: role,
          displayName: 'Synthetic actions',
          description: 'Owned PG fixture',
          isSystem: false,
          permissionsJson: permissions,
        },
      });
      await prisma.authUser.create({
        data: {
          id: actor.id,
          tenantId,
          login: actor.login,
          displayName: actor.displayName,
          rolesJson: actor.roles,
          permissionsJson: [],
        },
      });
    });
    audit = new AuditService(prisma, tenant, new RequestContextService());
    access = new EmailConnectorAccessService(prisma);
    const attachments = new AttachmentsService(prisma, audit, tenant, undefined, access);
    source = new InboxExtractionSourceService(prisma, attachments, {} as never, access);
    reviews = new InboxExtractionReviewService(
      prisma,
      source,
      access,
      attachments,
      audit,
      new EmailExtractionSettingsService(prisma, tenant, audit),
    );
    products = new ProductsService(prisma, audit, tenant);
    companies = new CompaniesService(prisma, audit, tenant);
    rfqs = makeRfqs();
    quotations = makeQuotations(rfqs);
    salesOrders = makeSalesOrders();
    actions = actionsService();
    fs.mkdirSync(uploadsRoot, { recursive: true });
    directory = fs.mkdtempSync(path.join(uploadsRoot, 'feat066-actions-'));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (prisma)
      await run(() =>
        prisma.authRole.updateMany({ where: { tenantId, code: role }, data: { permissionsJson: permissions } }),
      );
  });
  afterAll(async () => {
    await prisma?.$disconnect();
    if (
      directory &&
      path.resolve(directory).startsWith(uploadsRoot + path.sep) &&
      path.basename(directory).startsWith('feat066-actions-')
    )
      fs.rmSync(directory, { recursive: true, force: true });
  });

  function makeRfqs(capabilityAccess = access) {
    const inbox = {
      requireThreadCapabilities: (id: string, who: AuthUser, caps: any) =>
        capabilityAccess.requireThreadCapabilities(who, id, caps),
      getThreadRecordInternal: async (id: string) => {
        const saved = await prisma.salesIntakeThread.findFirstOrThrow({
          where: { tenantId, id },
          include: { messages: true },
        });
        return { ...saved, thread: { ...saved, receivedAt: (saved as any).receivedAt.toISOString() }, messages: saved.messages };
      },
      invalidateCommittedThreadCache: jest.fn(),
      convertToRfq: jest.fn(async () => {
        throw new Error('Postcommit thread rewrite is forbidden');
      }),
    };
    return new RfqsService(
      inbox as never,
      prisma,
      audit,
      {} as never,
      tenant,
      new HandoffsService(prisma, tenant, audit),
      new CaptureService(prisma, tenant, {} as never),
      capabilityAccess,
    );
  }
  function makeQuotations(nativeRfqs = rfqs) {
    return new QuotationsService(
      nativeRfqs,
      prisma,
      {} as never,
      audit,
      new PricingService(prisma, audit, { get: () => '10' } as never, tenant),
      {} as never,
      tenant,
      new HandoffsService(prisma, tenant, audit),
      new CurrenciesService(prisma, audit, tenant),
      {} as never,
    );
  }
  function makeSalesOrders() {
    return new SalesOrdersService(
      prisma,
      quotations,
      audit,
      { refreshOrderMargins: jest.fn() } as never,
      {} as never,
      tenant,
      {} as never,
      new HandoffsService(prisma, tenant, audit),
    );
  }
  function actionsService(
    overrides: Partial<{
      client: PrismaService;
      reviews: InboxExtractionReviewService;
      products: ProductsService;
      companies: CompaniesService;
      rfqs: RfqsService;
      quotations: QuotationsService;
      salesOrders: SalesOrdersService;
    }> = {},
  ) {
    const use = { client: prisma, reviews, products, companies, rfqs, quotations, salesOrders, ...overrides };
    return new InboxExtractionActionsService(
      use.client,
      use.reviews,
      use.products,
      use.companies,
      audit,
      use.rfqs,
      use.quotations,
      use.salesOrders,
    );
  }

  /** A service whose transactions run through hooks on chosen model methods, for faults inside the commit. */
  function hookedService(hooks: Hooks, onFirstAdvisoryLock?: () => Promise<void>) {
    const client = new Proxy(prisma, {
      get(target, key) {
        if (key === '$transaction')
          return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: any) => {
            let enteredFence = false;
            return target.$transaction(
              (tx) =>
                work(
                  new Proxy(tx, {
                    get(db, property) {
                      const value: any = Reflect.get(db, property);
                      if (property === '$executeRaw' && onFirstAdvisoryLock)
                        return async (...args: any[]) => {
                          if (!enteredFence && String(args[0]).includes('pg_advisory_xact_lock')) {
                            enteredFence = true;
                            await onFirstAdvisoryLock();
                          }
                          return value.apply(db, args);
                        };
                      const modelHooks = hooks[String(property)];
                      if (!modelHooks) return typeof value === 'function' ? value.bind(db) : value;
                      return new Proxy(value, {
                        get(model, method) {
                          const member = Reflect.get(model, method);
                          const hook = modelHooks[String(method)];
                          if (!hook) return typeof member === 'function' ? member.bind(model) : member;
                          return (...args: any[]) =>
                            hook({ db, original: (...again: any[]) => member.apply(model, again) }, ...args);
                        },
                      });
                    },
                  }),
                ),
              options,
            );
          };
        const value: unknown = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return actionsService({ client });
  }
  /** Holds both contenders at the operation fence until each has reached it. */
  function fenceBarrier(hooks: Hooks = {}) {
    let reached = 0;
    const gate = deferred();
    const service = hookedService(hooks, async () => {
      reached++;
      if (reached === 2) gate.resolve();
      await gate.promise;
    });
    return { service, reached: () => reached };
  }
  async function expectLockWait(pid: number) {
    let waiting = false;
    for (let attempt = 0; attempt < 80 && !waiting; attempt++) {
      const rows = await prisma.$queryRaw<
        Array<{ waiting: boolean }>
      >`SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=${pid}`;
      waiting = rows[0]?.waiting === true;
      if (!waiting) await prisma.$executeRaw`SELECT pg_sleep(0.025)`;
    }
    expect(waiting).toBe(true);
  }

  type ReviewSource = {
    thread: { id: string };
    message: { id: string; senderText: string | null };
    product: { id: string };
    command: { expectedSourceHash: string };
  };
  async function acceptItem(
    f: ReviewSource,
    itemId: string,
    expectedItemRevision: number,
    expectedRevision: number,
    extra: { expectedGeneration?: number; facts?: object; reason?: string } = {},
  ) {
    return run(() =>
      reviews.updateReview(f.thread.id, f.message.id, actor, {
        operationId: randomUUID(),
        expectedGeneration: 1,
        expectedSourceHash: f.command.expectedSourceHash,
        expectedRevision,
        command: 'item',
        itemId,
        expectedItemRevision,
        action: 'accept',
        productChoice: { kind: 'catalog', productId: f.product.id, selection: 'manual' },
        ...extra,
      }),
    );
  }
  async function chooseCompany(
    f: ReviewSource, companyId: string, reason: string, expectedRevision: number, expectedGeneration: number,
  ) {
    return run(() =>
      reviews.updateReview(f.thread.id, f.message.id, actor, {
        operationId: randomUUID(),
        expectedGeneration,
        expectedSourceHash: f.command.expectedSourceHash,
        expectedRevision,
        command: 'counterparty',
        expectedCounterpartyRevision: 0,
        expectedSenderHash: senderMetadataHash(f.message.senderText),
        choice: { kind: 'company', companyId, contactId: null, selection: 'manual' },
        reason,
      }),
    );
  }

  // updateReview returns the saved projection. Carry its revision into the next
  // command, just as a client can, without reopening the complete review between edits.
  async function reviewGeneration(
    f: ReviewSource,
    items: { id: string }[],
    initialRevision: number,
    generation: number,
    companyId: string,
    reason: string,
  ) {
    let revision = initialRevision;
    for (const item of items) {
      const saved = await acceptItem(f, item.id, 0, revision, { expectedGeneration: generation });
      revision = saved.revision;
    }
    return chooseCompany(f, companyId, reason, revision, generation);
  }

  /** A fully reviewed two-mention source, with a prepared-ready `rfq.create` command. */
  async function fixture(legacy = false, withAttachment = false) {
    return run(async () => {
      const connector = await prisma.emailConnector.create({
        data: {
          tenantId,
          provider: 'GOOGLE',
          providerMailboxId: randomUUID(),
          ownership: 'ORGANIZATION',
          lifecycle: 'ACTIVE',
          canonicalEmail: `${randomUUID()}@example.invalid`,
        },
      });
      const grant = await prisma.emailConnectorGrant.create({
        data: { tenantId, connectorId: connector.id, userId: actor.id, canRead: true, canManage: true },
      });
      const company = await prisma.crmCompany.create({
        data: { tenantId, legalName: 'Synthetic customer', displayName: 'Synthetic customer' },
      });
      const product = await prisma.catalogProduct.create({
        data: { tenantId, defaultName: 'Synthetic product', baseUomCode: 'pcs', isActive: true },
      });
      const thread = await prisma.salesIntakeThread.create({
        data: { tenantId, sourceType: 'email', ownerUserId: actor.id, status: 'new', subject: 'Reviewed SKU' },
      });
      const bytes = Buffer.from('retained unsupported attachment bytes');
      // Seal the complete contiguous descriptor set in one transaction, as
      // ordinary intake does. Keep the deferred completeness guard enabled.
      const { message, manifest } = await prisma.$transaction(async (tx) => {
        const message = await tx.salesIntakeMessage.create({
          data: {
            threadId: thread.id,
            connectorId: connector.id,
            channel: 'email',
            direction: 'incoming',
            senderText: 'sender@example.invalid',
            bodyText: 'SKU SKU',
            receivedAt: new Date(),
            emailAttachmentDescriptorHash: digest(thread.id),
            emailAttachmentDescriptorCount: withAttachment ? 1 : 0,
            emailAttachmentDescriptorStatus: 'accepted',
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDeclaredTotalSize: withAttachment ? BigInt(bytes.length) : 0n,
          },
        });
        const manifest = withAttachment
          ? await tx.salesIntakeEmailAttachment.create({
              data: {
                tenantId,
                threadId: thread.id,
                messageId: message.id,
                ordinal: 0,
                provider: 'imap',
                connectorId: connector.id,
                providerMessageId: message.id,
                providerPartPath: '0',
                fileName: 'evidence.bin',
                mimeType: 'application/octet-stream',
                declaredSize: bytes.length,
                status: 'observed',
              },
            })
          : null;
        return { message, manifest };
      });
      let file: string | null = null;
      if (manifest) {
        file = path.join(directory, manifest.id);
        fs.writeFileSync(file, bytes);
        const contentHash = createHash('sha256').update(bytes).digest('hex');
        const attachment = await prisma.attachment.create({
          data: {
            tenantId,
            entityType: 'sales_intake_message',
            entityId: message.id,
            fileName: 'evidence.bin',
            mimeType: 'application/octet-stream',
            fileSize: bytes.length,
            contentHash,
            storageKey: file,
            uploadedBy: actor.displayName,
            uploadedByUserId: actor.id,
          },
        });
        await prisma.$transaction(async (tx) => {
          const token = randomUUID();
          await tx.salesIntakeEmailAttachment.updateMany({
            where: { tenantId, id: manifest.id, status: 'observed' },
            data: { processingLeaseToken: token, processingLeaseUntil: new Date(Date.now() + 60000) },
          });
          await tx.salesIntakeEmailAttachment.updateMany({
            where: { tenantId, id: manifest.id, processingLeaseToken: token },
            data: {
              status: 'stored',
              attachmentId: attachment.id,
              actualSize: bytes.length,
              contentHash,
              processingLeaseToken: null,
              processingLeaseUntil: null,
            },
          });
        });
      }
      const task = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0::bigint))`);
        const last = await tx.task.findFirst({
          where: { tenantId },
          orderBy: { taskSeq: 'desc' },
          select: { taskSeq: true },
        });
        const sequence = (last?.taskSeq ?? 0) + 1;
        return tx.task.create({
          data: {
            tenantId,
            taskSeq: sequence,
            taskNo: `ACT-${sequence}`,
            title: 'Synthetic controlled intake',
            status: 'open',
            assigneeId: actor.id,
            controlVersion: 1,
            sourceType: 'email',
            sourceId: message.id,
          },
        });
      });
      await prisma.captureRecord.create({
        data: {
          tenantId,
          sourceType: 'email',
          dedupNamespace: 'actions-fixture',
          dedupKeyHash: digest(thread.id),
          primaryEntityType: 'inbox_thread',
          primaryEntityId: thread.id,
          controlledTaskId: task.id,
          operationalLinks: { create: { entityType: 'inbox_thread', entityId: thread.id, role: 'primary' } },
        },
      });
      await prisma.salesIntakeThread.updateMany({
        where: { tenantId, id: thread.id },
        data: { linkedEntityType: 'task', linkedEntityId: task.id },
      });
      const snapshot = await source.captureSnapshot(thread.id, message.id, actor);
      const receipt = {
        ...source.toSnapshotJson(
          snapshot,
          {
            sourceHash: snapshot.sourceHash,
            sourceSchemaVersion: snapshot.sourceSchemaVersion,
            sourceCoverage: {
              status: withAttachment ? 'partial' : 'complete',
              declaredAttachmentCount: withAttachment ? 1 : 0,
              representedAttachmentCount: withAttachment ? 1 : 0,
              unrepresentedAttachmentCount: 0,
              sources: [],
            },
            windows: [],
            inputCharCount: 7,
            inputTruncated: false,
            outcome: 'ready',
          },
          1,
        ),
        matching: {
          schemaVersion: 1,
          matcherVersion: 'inbox-candidates-v1',
          policy: null,
          policyStatus: 'unavailable',
          sender: {
            schemaVersion: 1,
            senderHash: senderMetadataHash(message.senderText),
            status: 'not_evaluated',
            reason: 'companies_permission_required',
          },
          rerank: { status: 'not_requested', reason: null },
        },
      };
      const job = await prisma.emailExtractionJob.create({
        data: {
          tenantId,
          threadId: thread.id,
          messageId: message.id,
          requestedByUserId: actor.id,
          sourceContentHash: legacy ? snapshot.bodyHash : snapshot.sourceHash,
          sourceSchemaVersion: legacy ? null : snapshot.sourceSchemaVersion,
          sourceSnapshotJson: legacy ? Prisma.DbNull : (receipt as Prisma.InputJsonObject),
          status: 'completed',
          generation: 1,
          promptVersion: 'synthetic-actions',
          inputCharCount: 7,
          completedAt: new Date(),
        },
      });
      for (let ordinal = 0; ordinal < 2; ordinal++)
        await prisma.emailExtractedItem.create({
          data: {
            tenantId,
            jobId: job.id,
            ordinal,
            rawText: 'SKU',
            sku: 'SKU',
            quantity: '2.5',
            unit: 'pcs',
            confidence: '0.9',
            matchStatus: 'ambiguous',
            sourceEvidenceJson: legacy
              ? Prisma.DbNull
              : {
                  sourceId: 'body',
                  windowId: 'body:w0',
                  quote: 'SKU',
                  start: ordinal * 4,
                  end: ordinal * 4 + 3,
                  segments: [],
                },
            matchCandidatesJson: legacy
              ? Prisma.JsonNull
              : {
                  schemaVersion: 1,
                  matcherVersion: 'inbox-candidates-v1',
                  matching: { schemaVersion: 1, outcome: 'unknown', reason: 'policy_unavailable' },
                  rerank: null,
                  candidates: [],
                  truncated: false,
                },
          },
        });
      const saved = await prisma.emailExtractionJob.findFirstOrThrow({
        where: { tenantId, id: job.id },
        include: { items: { orderBy: { ordinal: 'asc' } } },
      });
      const baseline = legacy
        ? null
        : await prisma.emailExtractionReview.create({
          data: {
            tenantId,
            jobId: job.id,
            generation: 1,
            sourceSchemaVersion: snapshot.sourceSchemaVersion,
            sourceContentHash: snapshot.sourceHash,
            completedAt: saved.completedAt,
            ...buildExtractionReviewBaseline(saved),
          },
        });
      const reviewSource = { thread, message, product, command: { expectedSourceHash: snapshot.sourceHash } };
      await reviewGeneration(
        reviewSource, saved.items, baseline?.revision ?? 0, 1, company.id, 'Operator selected customer',
      );
      const review = await prisma.emailExtractionReview.findFirstOrThrow({
        where: { tenantId, jobId: job.id, generation: 1 },
      });
      const command: ExtractionActionPrepare = {
        operationId: randomUUID(),
        reviewId: review.id,
        expectedGeneration: 1,
        expectedSourceHash: snapshot.sourceHash,
        expectedOriginalHash: review.originalSnapshotHash,
        expectedReviewRevision: review.revision,
        expectedCounterpartyRevision: 1,
        items: saved.items.map((item) => ({ originalItemId: item.id, expectedRevision: 1 })),
        kind: 'rfq.create',
        operatorInput: {
          responsibleUserId: actor.id,
          responsibleRoleCode: role,
          nextAction: 'Source reviewed SKU',
          sourceNotes: 'Explicit operator intake fields',
        },
      };
      return { thread, message, company, product, job, review, command, grant, receipt, items: saved.items, file, bytes };
    });
  }
  type Fixture = Omit<Awaited<ReturnType<typeof fixture>>, 'command'> & {
    command: Pick<ExtractionActionPrepare, 'operationId' | 'expectedSourceHash'>;
  };

  const prepare = (f: Fixture, command: unknown = f.command, who = actor) =>
    run(() => actions.prepare(f.thread.id, f.message.id, who, command));
  const lookup = (f: Fixture, query: unknown = { operationId: f.command.operationId }, who = actor) =>
    run(() => actions.lookup(f.thread.id, f.message.id, who, query));
  const confirmCommand = (p: any) => ({
    actionId: p.actionId,
    preparedHash: p.preparedHash,
    operationId: randomUUID(),
    confirmed: true,
  });
  const confirm = (f: Fixture, command: unknown, who = actor, service = actions) =>
    run(() => service.confirm(f.thread.id, f.message.id, who, command));
  const businessCounts = () =>
    run(async () => ({
      rfqs: await prisma.salesRfq.count({ where: { tenantId } }),
      tasks: await prisma.task.count({ where: { tenantId } }),
      captures: await prisma.captureRecord.count({ where: { tenantId } }),
      handoffs: await prisma.handoff.count({ where: { tenantId } }),
      products: await prisma.catalogProduct.count({ where: { tenantId } }),
      companies: await prisma.crmCompany.count({ where: { tenantId } }),
      audits: await prisma.authAuditEvent.count({ where: { tenantId } }),
    }));
  type Counts = Awaited<ReturnType<typeof businessCounts>>;
  /** The counts after one native row plus its single success audit. */
  const plusOne = (before: Counts, key: keyof Counts) => ({ ...before, [key]: before[key] + 1, audits: before.audits + 1 });

  const actionRow = (id: string) =>
    run(() => prisma.emailExtractionAction.findFirstOrThrow({ where: { tenantId, id } }));
  const actionsOfReview = (reviewId: string) =>
    run(() => prisma.emailExtractionAction.count({ where: { tenantId, reviewId } }));
  const actionsOfOperation = (operationId: string) =>
    run(() =>
      prisma.emailExtractionAction.findMany({
        where: { tenantId, OR: [{ prepareOperationId: operationId }, { confirmOperationId: operationId }] },
      }),
    );
  const expectUnapplied = async (actionId: string) =>
    expect(await actionRow(actionId)).toMatchObject({ committedAt: null });
  const updateAction = (id: string, data: Prisma.EmailExtractionActionUpdateManyMutationInput) =>
    run(() => prisma.emailExtractionAction.updateMany({ where: { tenantId, id }, data }));
  const setGrant = (f: Fixture, data: Prisma.EmailConnectorGrantUpdateManyMutationInput) =>
    run(() => prisma.emailConnectorGrant.updateMany({ where: { tenantId, id: f.grant.id }, data }));
  const revokeMailbox = (f: Fixture) => setGrant(f, { isActive: false });
  const dropPermission = (permission: PermissionCode, db: any = prisma) =>
    run(() =>
      db.authRole.updateMany({
        where: { tenantId, code: role },
        data: { permissionsJson: permissions.filter((value) => value !== permission) },
      }),
    );
  const changeBody = (f: Fixture, bodyText: string, db: any = prisma) =>
    run(() => db.salesIntakeMessage.updateMany({ where: { id: f.message.id, threadId: f.thread.id }, data: { bodyText } }));
  const moveJob = (f: Fixture, status: 'failed' | 'processing') =>
    run(() =>
      prisma.emailExtractionJob.updateMany({ where: { tenantId, id: f.job.id }, data: { generation: 2, status } }),
    );
  const captureOf = (f: Fixture) =>
    run(() =>
      prisma.captureRecord.findFirstOrThrow({
        where: { tenantId, primaryEntityType: 'inbox_thread', primaryEntityId: f.thread.id },
      }),
    );
  const taskRow = (id: string) => run(() => prisma.task.findFirstOrThrow({ where: { tenantId, id } }));
  const threadRow = (f: Fixture) =>
    run(() => prisma.salesIntakeThread.findFirstOrThrow({ where: { tenantId, id: f.thread.id } }));
  const linkThread = (f: Fixture, linkedEntityType: string, linkedEntityId: string | null) =>
    run(() =>
      prisma.salesIntakeThread.updateMany({
        where: { tenantId, id: f.thread.id },
        data: { linkedEntityType, linkedEntityId },
      }),
    );
  const addOperator = async (f: Fixture, displayName = 'Other operator'): Promise<AuthUser> => {
    const other: AuthUser = { ...actor, id: randomUUID(), login: `other-${randomUUID()}`, displayName };
    await run(async () => {
      await prisma.authUser.create({
        data: { id: other.id, tenantId, login: other.login, displayName, rolesJson: other.roles, permissionsJson: [] },
      });
      await prisma.emailConnectorGrant.create({
        data: { tenantId, connectorId: f.grant.connectorId, userId: other.id, canRead: true, canManage: true },
      });
    });
    return other;
  };
  const addOwner = (displayName: string) =>
    run(() =>
      prisma.authUser.create({ data: { tenantId, login: `owner-${randomUUID()}`, displayName, rolesJson: [role] } }),
    );
  /** Replaces the job's items and opens an unreviewed generation 2 review, as a real refresh does. */
  const startGenerationTwo = (
    f: Fixture,
    items = f.items,
    rewrite: (old: Fixture['items'][number], ordinal: number) => object = (old) => ({
      sourceEvidenceJson: old.sourceEvidenceJson as Prisma.InputJsonValue,
    }),
  ) =>
    run(() =>
      prisma.$transaction(async (tx) => {
        await reviews.fenceActionSource(tx, f.thread.id, f.message.id, actor, f.review.id, true);
        await tx.emailExtractedItem.deleteMany({ where: { tenantId, jobId: f.job.id } });
        await tx.emailExtractionJob.updateMany({
          where: { tenantId, id: f.job.id },
          data: { generation: 2, sourceSnapshotJson: { ...f.receipt, generation: 2 } as Prisma.InputJsonObject },
        });
        for (const [ordinal, old] of items.entries()) {
          const { id: _id, createdAt: _created, ...data } = old;
          await tx.emailExtractedItem.create({
            data: {
              ...data,
              matchCandidatesJson: old.matchCandidatesJson as Prisma.InputJsonValue,
              ...rewrite(old, ordinal),
            } as Prisma.EmailExtractedItemUncheckedCreateInput,
          });
        }
        const job = await tx.emailExtractionJob.findFirstOrThrow({
          where: { tenantId, id: f.job.id },
          include: { items: { orderBy: { ordinal: 'asc' } } },
        });
        const review = await tx.emailExtractionReview.create({
          data: {
            tenantId,
            jobId: job.id,
            generation: 2,
            sourceSchemaVersion: f.review.sourceSchemaVersion,
            sourceContentHash: f.command.expectedSourceHash,
            ...buildExtractionReviewBaseline(job),
          },
        });
        return { job, review };
      }),
    );
  const nativeIntake = (f: Fixture) =>
    ({
      ...(f.command as any).operatorInput,
      requesterCompanyId: f.company.id,
      lines: f.items.map(() => ({ productId: f.product.id, requestedText: 'SKU', quantity: 2.5, uom: 'pcs' })),
    }) as ReviewedRfqIntakeCommand;
  const rfqWithLines = (id: string) =>
    run(() =>
      prisma.salesRfq.findFirstOrThrow({
        where: { tenantId, id },
        include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] } },
      }),
    );
  const addTarget = (target: Awaited<ReturnType<typeof rfqWithLines>>) => ({
    id: target.id,
    updatedAt: target.updatedAt.toISOString(),
    lineIds: target.lines.map((line) => line.id),
    linesHash: digest(target.lines),
  });

  describe('retention', () => {
    it('minimizes only expired unapplied preparation, keeping source review and rejecting execution', async () => {
      const f = await fixture();
      const live: any = await prepare(f);
      const minimized = { preparedJson: { retention: 'retention-minimized/v1' } };
      await expect(
        run(() => prisma.emailExtractionAction.update({ where: { id: live.actionId }, data: minimized })),
      ).rejects.toThrow('immutable');
      f.command = { ...f.command, operationId: randomUUID() };
      const expiredId = randomUUID();
      const requestHash = createHash('sha256')
        .update(
          canonicalReviewJson({
            threadId: f.thread.id,
            messageId: f.message.id,
            command: parseExtractionActionPrepare(f.command),
          }),
        )
        .digest('hex');
      // Insert a distinct, valid historical intent. Never bypass immutability to age one.
      await prisma.$executeRaw`INSERT INTO email_extraction_actions SELECT
        (jsonb_populate_record(NULL::email_extraction_actions, to_jsonb(a) || jsonb_build_object(
          'id', ${expiredId}::text, 'prepareOperationId', ${f.command.operationId}::text,
          'prepareRequestHash', ${requestHash}::text, 'createdAt', '2020-01-01T00:00:00Z', 'expiresAt', '2020-01-01T00:15:00Z'))).*
        FROM email_extraction_actions a WHERE a.id = ${live.actionId}::uuid`;
      const prepared = { ...live, actionId: expiredId };
      const activation = { mode: 'active', revision: 1, activatedBy: actor.id, activatedAt: new Date() } as const;
      await run(() =>
        prisma.retentionExecutionState.upsert({
          where: { tenantId },
          create: { tenantId, policyVersion: RETENTION_POLICY_VERSION, approvedRunId: randomUUID(), ...activation },
          update: { approvedRunId: randomUUID(), ...activation },
        }),
      );
      const adapter = new RetentionPrivatePayloadsService(prisma);
      const now = new Date('2030-01-01');
      const preview = await run(() => adapter.preview(tenantId, 'extraction_action', null, 100, now));
      const candidate = preview.items.find((item) => item.id === prepared.actionId)!;
      expect(candidate.eligible).toBe(true);
      const saved = await actionRow(prepared.actionId);
      const reviewRow = () =>
        run(() => prisma.emailExtractionReview.findUniqueOrThrow({ where: { id: saved.reviewId } }));
      const review = await reviewRow();
      expect(await run(() => adapter.cleanup(tenantId, candidate, 1, now))).toMatchObject({ status: 'cleaned' });
      expect(await lookup(f)).toMatchObject({ status: 'expired', payloadMinimized: true, prepared: null });
      expect(await prepare(f)).toMatchObject({ status: 'expired', payloadMinimized: true });
      await expect(confirm(f, confirmCommand(prepared))).rejects.toThrow();
      expect(await reviewRow()).toEqual(review);
      const retired = await actionRow(saved.id);
      expect(retired.consumptionAnchorsJson).toEqual(saved.consumptionAnchorsJson);
      expect(retired.prepareOperationId).toBe(saved.prepareOperationId);
      await expect(
        run(() =>
          prisma.emailExtractionAction.update({
            where: { id: saved.id },
            data: { preparedJson: saved.preparedJson as Prisma.InputJsonValue },
          }),
        ),
      ).rejects.toThrow('immutable');
      await confirm(f, confirmCommand(live));
      await expect(
        run(() => prisma.emailExtractionAction.update({ where: { id: live.actionId }, data: minimized })),
      ).rejects.toThrow('immutable');
      await run(() => prisma.retentionExecutionState.delete({ where: { tenantId } }));
    });
  });

  describe('preparation', () => {
    it('durably prepares distinct same-product mentions with exact effects, database TTL and no business writes', async () => {
      const f = await fixture(), before = await businessCounts();
      expect(await prepare(f)).toMatchObject({
        status: 'prepared',
        eligibility: { eligible: true },
        prepared: {
          items: [{ reviewed: { facts: { quantity: '2.5' } } }, { reviewed: { facts: { quantity: '2.5' } } }],
          effects: { rfq: { lineCount: 2 }, handoff: { operation: 'none' } },
        },
      });
      const saved = await run(() =>
        prisma.emailExtractionAction.findFirstOrThrow({
          where: { tenantId, prepareOperationId: f.command.operationId },
        }),
      );
      expect(saved.expiresAt.getTime() - saved.createdAt.getTime()).toBe(900000);
      const [clock] = await prisma.$queryRaw<
        Array<{ valid: boolean }>
      >`SELECT "createdAt" <= clock_timestamp() AND "createdAt" > clock_timestamp() - interval '1 minute' AS valid FROM email_extraction_actions WHERE id=${saved.id}::uuid`;
      expect(clock!.valid).toBe(true);
      expect(saved.consumptionAnchorsJson).toEqual(
        f.items.map((item) => ({
          reviewId: f.review.id,
          originalItemId: item.id,
          family: 'rfq',
          targetScope: 'new-document',
        })),
      );
      expect(await businessCounts()).toEqual(before);
    });

    it('returns one immutable action for parallel same-key calls and a lost acknowledgement; changed payload or actor conflicts', async () => {
      const f = await fixture();
      const [left, right] = await Promise.all([prepare(f), prepare(f)]);
      expect(left).toEqual(right);
      expect(await lookup(f)).toEqual(left);
      await expect(
        prepare(f, { ...f.command, operatorInput: { ...f.command.operatorInput, nextAction: 'Changed' } }),
      ).rejects.toThrow();
      await expect(prepare(f, f.command, await addOperator(f))).rejects.toThrow();
      expect(await actionsOfReview(f.review.id)).toBe(1);
    });

    it('conflicts on an operation of another readable source, and checks access to the current source first', async () => {
      const first = await fixture(), second = await fixture(), before = await businessCounts();
      const original = await prepare(first);
      const reused = { ...second.command, operationId: first.command.operationId };
      await expect(prepare(second, reused)).rejects.toMatchObject({ status: 409, ...REUSED });
      await setGrant(second, { isActive: false, canRead: false, canManage: false });
      await expect(prepare(second, reused)).rejects.toMatchObject({ status: 403 });
      expect(await prepare(first)).toEqual(original);
      expect(
        await run(() =>
          prisma.emailExtractionAction.count({ where: { tenantId, prepareOperationId: first.command.operationId } }),
        ),
      ).toBe(1);
      expect(await businessCounts()).toEqual(before);
    });

    it('gives concurrent different-source collisions one action and one 409 after both reach the operation fence', async () => {
      const first = await fixture(),
        second = await fixture(),
        before = await businessCounts(),
        operationId = randomUUID();
      let inserts = 0;
      const { service, reached } = fenceBarrier({
        emailExtractionAction: {
          create: async ({ original }, ...args) => {
            inserts++;
            return original(...args);
          },
        },
      });
      const results = await Promise.allSettled(
        [first, second].map((f) =>
          run(() => service.prepare(f.thread.id, f.message.id, actor, { ...f.command, operationId })),
        ),
      );
      expect(reached()).toBe(2);
      expect(inserts).toBe(1);
      expect(winners(results)).toHaveLength(1);
      expect(loser(results)).toMatchObject({ status: 'rejected', reason: { status: 409, ...REUSED } });
      const saved = await run(() =>
        prisma.emailExtractionAction.findFirstOrThrow({ where: { tenantId, prepareOperationId: operationId } }),
      );
      const winner = saved.reviewId === first.review.id ? first : second;
      const fulfilled = results.find((result) => result.status === 'fulfilled');
      expect(fulfilled).toMatchObject({ status: 'fulfilled' });
      if (fulfilled?.status !== 'fulfilled') throw new Error('No winning action');
      expect(await lookup(winner, { operationId })).toEqual(fulfilled.value);
      expect(await prepare(winner, { ...winner.command, operationId })).toEqual(fulfilled.value);
      expect(
        await run(() => prisma.emailExtractionAction.count({ where: { tenantId, prepareOperationId: operationId } })),
      ).toBe(1);
      expect(await businessCounts()).toEqual(before);
    });

    it.each(['unreviewed', 'rejected', 'unresolved', 'foreign-item', 'stale-review', 'stale-item'] as const)(
      'rejects a %s command without a usable intent',
      async (mode) => {
        const f = await fixture();
        let command: unknown = f.command;
        if (mode === 'stale-review') command = { ...f.command, expectedReviewRevision: 0 };
        else if (mode === 'stale-item')
          command = { ...f.command, items: [{ originalItemId: f.items[0]!.id, expectedRevision: 0 }] };
        else if (mode === 'foreign-item')
          command = { ...f.command, items: [{ originalItemId: randomUUID(), expectedRevision: 1 }] };
        else {
          const state = f.review.currentStateJson as unknown as { items: Array<Record<string, unknown>> };
          if (mode === 'unresolved') state.items[0]!.productChoice = { kind: 'unresolved' };
          else state.items[0]!.disposition = mode;
          await run(() =>
            prisma.emailExtractionReview.updateMany({
              where: { tenantId, id: f.review.id },
              data: { currentStateJson: state as Prisma.InputJsonObject },
            }),
          );
        }
        await expect(prepare(f, command)).rejects.toThrow();
        expect(await actionsOfReview(f.review.id)).toBe(0);
      },
    );

    it("rejects another source's review command", async () => {
      const f = await fixture(), other = await fixture();
      await expect(run(() => actions.prepare(other.thread.id, other.message.id, actor, f.command))).rejects.toThrow();
    });

    it('lookup is read only, denies the current mailbox and withholds every hidden company value', async () => {
      const f = await fixture();
      expect(await lookup(f)).toEqual({ schemaVersion: 1, status: 'not_observed', acknowledgement: 'unknown' });
      await prepare(f);
      await run(() =>
        prisma.crmCompany.updateMany({ where: { tenantId, id: f.company.id }, data: { isActive: false } }),
      );
      expect(await lookup(f)).toEqual(WITHHELD);
      await setGrant(f, { canRead: false });
      await expect(lookup(f)).rejects.toThrow();
      expect(await actionsOfReview(f.review.id)).toBe(1);
    });

    it('requires a new explicit prepare for new, reordered or wider-quote items; the old operation stays historical', async () => {
      const f = await fixture();
      await prepare(f);
      const refreshed = await startGenerationTwo(f, [...f.items].reverse(), (_old, ordinal) => ({
        ordinal,
        sourceEvidenceJson: { sourceId: 'body', windowId: 'body:w0', quote: 'SKU SKU', start: 0, end: 7, segments: [] },
      }));
      expect(await lookup(f)).toMatchObject({
        status: 'prepared',
        eligibility: { eligible: false },
        prepared: { source: { generation: 1 } },
      });
      expect(await prepare(f)).toMatchObject({
        eligibility: { eligible: false },
        prepared: { review: { id: f.review.id } },
      });
      const newItems = refreshed.job.items;
      // No equivalence by SKU, ordinal or wider quote; generation 2 must be reviewed.
      await expect(
        prepare(f, {
          ...f.command,
          operationId: randomUUID(),
          reviewId: refreshed.review.id,
          expectedGeneration: 2,
          expectedOriginalHash: refreshed.review.originalSnapshotHash,
          expectedReviewRevision: 0,
          expectedCounterpartyRevision: 0,
          items: newItems.map((item) => ({ originalItemId: item.id, expectedRevision: 0 })),
        }),
      ).rejects.toThrow();
      expect(newItems.every((item) => !f.items.some((old) => old.id === item.id))).toBe(true);
      expect(await actionsOfReview(refreshed.review.id)).toBe(0);
    });

    it('PostgreSQL rejects changed payload, foreign review ancestry, a foreign original and a malformed receipt', async () => {
      const f = await fixture();
      await prepare(f);
      const saved = await run(() =>
        prisma.emailExtractionAction.findFirstOrThrow({
          where: { tenantId, prepareOperationId: f.command.operationId },
        }),
      );
      for (const data of [
        { preparedHash: 'c'.repeat(64) },
        { reviewRevision: 99 },
        { consumptionAnchorsJson: [] },
        { createdAt: new Date(0) },
      ])
        await expect(updateAction(saved.id, data)).rejects.toThrow();
      const { receiptJson: _receipt, ...data } = saved;
      const copy: any = { ...data, id: randomUUID(), prepareOperationId: randomUUID(), receiptJson: Prisma.DbNull };
      await expect(prisma.emailExtractionAction.create({ data: { ...copy, tenantId: otherTenant } })).rejects.toThrow();
      await expect(
        run(() =>
          prisma.emailExtractionAction.create({
            data: {
              ...copy,
              consumptionAnchorsJson: [
                { reviewId: f.review.id, originalItemId: randomUUID(), family: 'rfq', targetScope: 'new-document' },
              ],
            },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        updateAction(saved.id, { confirmOperationId: randomUUID(), committedAt: new Date(), receiptJson: {} }),
      ).rejects.toThrow();
    });

    it('keeps expired preparation readable under database time; an applied receipt survives a generation change', async () => {
      const f = await fixture();
      await prepare(f);
      const saved = await run(() =>
        prisma.emailExtractionAction.findFirstOrThrow({
          where: { tenantId, prepareOperationId: f.command.operationId },
        }),
      );
      const { receiptJson: _receipt, ...data } = saved;
      const [clock] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp()::timestamp(3) AS now`;
      const expired = await run(() =>
        prisma.emailExtractionAction.create({
          data: {
            ...(data as any),
            id: randomUUID(),
            prepareOperationId: randomUUID(),
            createdAt: new Date(clock!.now.getTime() - 16 * 60000),
            expiresAt: new Date(clock!.now.getTime() - 60000),
            receiptJson: Prisma.DbNull,
          },
        }),
      );
      expect(await lookup(f, { actionId: expired.id })).toMatchObject({
        eligibility: { eligible: false, reason: 'expired' },
      });
      const applied: any = await confirm(f, confirmCommand({ actionId: saved.id, preparedHash: saved.preparedHash }));
      const receipt = applied.receipt;
      await moveJob(f, 'failed');
      expect(await lookup(f)).toMatchObject({ status: 'applied', receipt, prepared: { source: { generation: 1 } } });
      await expect(updateAction(saved.id, { receiptJson: { changed: true } })).rejects.toThrow();
    });

    it('keeps a null schema version explicit for known legacy provenance, with the source fence still mandatory', async () => {
      const f = await fixture(true);
      expect(await prepare(f)).toMatchObject({
        prepared: { source: { provenance: 'legacy', sourceSchemaVersion: null } },
      });
      await changeBody(f, 'changed');
      expect(await lookup(f)).toMatchObject({ eligibility: { eligible: false } });
      await expect(prepare(f, { ...f.command, operationId: randomUUID() })).rejects.toThrow();
    });

    it('rolls back the intent when stored-file bytes drift after insertion, and later drift makes it ineligible', async () => {
      const f = await fixture(false, true), before = await businessCounts();
      let inserted = false;
      const faulty = hookedService({
        emailExtractionAction: {
          create: async ({ original }, ...args) => {
            const result = await original(...args);
            inserted = true;
            fs.writeFileSync(f.file!, Buffer.from('changed bytes'));
            return result;
          },
        },
      });
      try {
        await expect(run(() => faulty.prepare(f.thread.id, f.message.id, actor, f.command))).rejects.toThrow();
        expect(inserted).toBe(true);
        expect(await actionsOfReview(f.review.id)).toBe(0);
        expect(await businessCounts()).toEqual(before);
      } finally {
        fs.writeFileSync(f.file!, f.bytes);
      }
      await prepare(f);
      fs.writeFileSync(f.file!, Buffer.from('later byte drift'));
      expect(await lookup(f)).toMatchObject({ eligibility: { eligible: false } });
      await expect(prepare(f, { ...f.command, operationId: randomUUID() })).rejects.toThrow();
    });

    it('recovers a commit whose response was lost without inserting a second intent', async () => {
      const f = await fixture();
      let first = true;
      const client = new Proxy(prisma, {
        get(target, key) {
          if (key === '$transaction')
            return async (work: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
              const result = await target.$transaction(work);
              if (first) {
                first = false;
                throw new Error('synthetic postcommit response loss');
              }
              return result;
            };
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      await expect(
        run(() => actionsService({ client }).prepare(f.thread.id, f.message.id, actor, f.command)),
      ).rejects.toMatchObject({ response: { acknowledgement: 'unknown', operationId: f.command.operationId } });
      const recovered = await lookup(f);
      expect(recovered).toMatchObject({ status: 'prepared' });
      expect(await prepare(f)).toEqual(recovered);
      expect(await actionsOfReview(f.review.id)).toBe(1);
    });

    it('pins ordered line content, header and customer when adding to an RFQ, and performs no append', async () => {
      const f = await fixture();
      const target = await run(() =>
        prisma.salesRfq.create({
          data: {
            tenantId,
            rfqNo: `ACT-RFQ-${randomUUID()}`,
            status: 'new',
            requesterCompanyId: f.company.id,
            requesterCompanyName: f.company.displayName,
            responsibleUserName: actor.displayName,
            receivedAt: new Date(),
            lines: { create: { lineNo: 1, requestedText: 'Previous line', quantity: '1', uomCode: 'pcs' } },
          },
          include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] } },
        }),
      );
      const command: ExtractionActionPrepare = {
        ...f.command,
        kind: 'rfq.add',
        operatorInput: {},
        target: addTarget(target),
      };
      const before = await businessCounts();
      expect(await prepare(f, command)).toMatchObject({
        prepared: { effects: { rfq: { operation: 'append', beforeLineCount: 1, afterLineCount: 3 } } },
      });
      expect(await businessCounts()).toEqual(before);
      await run(() =>
        prisma.salesRfqLine.update({
          where: { id: target.lines[0]!.id },
          data: { requestedText: 'Changed without count/header change' },
        }),
      );
      expect(await lookup(f)).toMatchObject({ eligibility: { eligible: false } });
      await expect(prepare(f, { ...command, operationId: randomUUID() })).rejects.toThrow();
    });

    it.each(['review', 'refresh', 'role', 'mailbox', 'body'] as const)(
      'serializes a concurrent %s change until prepare commits, and later reports the intent ineligible',
      async (kind) => {
        const f = await fixture();
        const gate = deferred(), reached = deferred(), mutationStarted = deferred();
        const original = reviews.assertActionSourceCurrent.bind(reviews);
        jest.spyOn(reviews, 'assertActionSourceCurrent').mockImplementationOnce(async (...args) => {
          await original(...args);
          reached.resolve();
          await gate.promise;
        });
        const prepared = prepare(f);
        await reached.promise;
        let pid = 0;
        const changed = run(() =>
          prisma.$transaction(async (tx) => {
            const [backend] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
            pid = backend!.pid;
            mutationStarted.resolve();
            if (kind === 'review')
              await tx.emailExtractionReview.updateMany({
                where: { tenantId, id: f.review.id },
                data: { revision: { increment: 1 } },
              });
            if (kind === 'refresh')
              await tx.emailExtractionJob.updateMany({
                where: { tenantId, id: f.job.id },
                data: { generation: { increment: 1 }, status: 'processing' },
              });
            if (kind === 'role') await dropPermission('rfq.write', tx);
            if (kind === 'mailbox')
              await tx.emailConnectorGrant.updateMany({
                where: { tenantId, id: f.grant.id },
                data: { canManage: false },
              });
            if (kind === 'body') await changeBody(f, 'changed source body', tx);
          }),
        );
        try {
          await mutationStarted.promise;
          await expectLockWait(pid);
        } finally {
          gate.resolve();
        }
        expect(await prepared).toMatchObject({ eligibility: { eligible: true } });
        await changed;
        expect(await lookup(f)).toMatchObject({ status: 'prepared', eligibility: { eligible: false } });
      },
    );
  });

  const productFields = () => ({
    defaultName: 'Explicit reviewed product',
    baseUom: 'PCS',
    isActive: true,
    internalCode: `ACT-${randomUUID()}`.toUpperCase(),
    manufacturerPartNumber: 'EXPLICIT-MPN',
    brand: '',
    manufacturer: '',
    category: '',
    description: 'Operator supplied',
    tracksSerial: false,
    tracksBatch: false,
  });
  const companyFields = () => ({
    legalName: 'Explicit Legal',
    displayName: 'Explicit Company',
    countryCode: 'IL',
    taxId: '000123',
    manager: '',
    city: '',
    roles: ['customer', 'supplier'],
    isActive: true,
  });
  async function canonicalFixture(kind: 'product' | 'company', attached = false) {
    const f = await fixture(false, attached);
    const current = await run(() => reviews.getReview(f.thread.id, f.message.id, actor));
    await run(() =>
      reviews.updateReview(f.thread.id, f.message.id, actor, {
        operationId: randomUUID(),
        command: 'proposal',
        action: 'create',
        expectedGeneration: 1,
        expectedSourceHash: f.command.expectedSourceHash,
        expectedRevision: (current as any).revision,
        itemId: kind === 'product' ? f.items[0]!.id : null,
        expectedTargetRevision: 1,
        expectedSenderHash: senderMetadataHash(f.message.senderText),
        payload:
          kind === 'product'
            ? {
                kind,
                value: {
                  name: 'Proposal only',
                  sku: 'EVIDENCE-SKU',
                  mpn: 'EVIDENCE-MPN',
                  brand: null,
                  description: null,
                  unit: 'pcs',
                },
              }
            : {
                kind,
                value: {
                  displayName: 'Proposal only',
                  senderEmail: 'sender@example.invalid',
                  senderDomain: 'example.invalid',
                },
              },
        reason: 'Operator explicitly proposed canon',
      }),
    );
    const review = await run(() =>
      prisma.emailExtractionReview.findFirstOrThrow({ where: { tenantId, id: f.review.id } }),
    );
    const state = review.currentStateJson as any;
    const proposal = await run(() =>
      prisma.emailExtractionEntityProposal.findFirstOrThrow({
        where: { tenantId, reviewId: review.id, kind, status: 'proposed' },
      }),
    );
    const command: any = {
      ...f.command,
      operationId: randomUUID(),
      kind: `${kind}.create`,
      expectedReviewRevision: review.revision,
      expectedCounterpartyRevision: state.counterparty.revision,
      items: kind === 'product' ? [{ originalItemId: f.items[0]!.id, expectedRevision: state.items[0]!.revision }] : [],
      proposal: { id: proposal.id, expectedRevision: proposal.revision },
      operatorInput: kind === 'product' ? productFields() : companyFields(),
      ...(kind === 'company' ? { expectedSenderHash: senderMetadataHash(f.message.senderText) } : {}),
    };
    return { ...f, canonicalCommand: command, proposal, exactReview: review };
  }
  const canonicalKinds = ['product', 'company'] as const;
  const canonKey = (kind: (typeof canonicalKinds)[number]) => (kind === 'product' ? 'products' : 'companies');
  const canonList = (kind: (typeof canonicalKinds)[number]): Promise<any> =>
    run(() => (kind === 'product' ? products.listProducts() : companies.listCompanies(undefined, undefined, actor)));

  describe('operation identity', () => {
    it('keeps an immutable uppercase-hash RFQ request replayable, with current access and conflicts still checked', async () => {
      const f = await fixture(), otherSource = await fixture(), prepared: any = await prepare(f);
      const template = await actionRow(prepared.actionId);
      const legacyCommand = { ...f.command, operationId: randomUUID().toUpperCase() };
      // Seed the immutable older wire hash (UUID case retained, text parsed/trimmed).
      const retained = await run(() =>
        prisma.emailExtractionAction.create({
          data: {
            ...template,
            id: randomUUID(),
            receiptJson: Prisma.DbNull,
            prepareOperationId: legacyCommand.operationId,
            prepareRequestHash: digest({ threadId: f.thread.id, messageId: f.message.id, command: legacyCommand }),
          } as Prisma.EmailExtractionActionUncheckedCreateInput,
        }),
      );
      const raw = {
        ...legacyCommand,
        operatorInput: { ...legacyCommand.operatorInput, nextAction: ` ${legacyCommand.operatorInput.nextAction} ` },
      };
      const before = await businessCounts(), expected = await lookup(f, { actionId: retained.id });
      expect(await prepare(f, raw)).toEqual(expected);
      expect(await lookup(f, { operationId: legacyCommand.operationId })).toEqual(expected);
      await expect(
        prepare(f, { ...raw, operatorInput: { ...raw.operatorInput, nextAction: 'Changed payload' } }),
      ).rejects.toMatchObject(REUSED);
      await expect(prepare(otherSource, raw)).rejects.toMatchObject(REUSED);
      await expect(prepare(f, raw, { ...actor, id: randomUUID() })).rejects.toThrow();
      await revokeMailbox(f);
      await expect(prepare(f, raw)).rejects.toMatchObject({ status: 403 });
      expect(await actionRow(retained.id)).toEqual(retained);
      expect(await businessCounts()).toEqual(before);
    });

    it('treats UUID casing as the same identity for prepare, confirm replay and recovery; changed identities conflict', async () => {
      const f = await canonicalFixture('product'), command = f.canonicalCommand;
      const upper = {
        ...command,
        operationId: command.operationId.toUpperCase(),
        reviewId: command.reviewId.toUpperCase(),
        proposal: { ...command.proposal, id: command.proposal.id.toUpperCase() },
        items: command.items.map((item: any) => ({ ...item, originalItemId: item.originalItemId.toUpperCase() })),
      };
      const p: any = await run(() =>
        actions.prepare(f.thread.id.toUpperCase(), f.message.id.toUpperCase(), { ...actor, id: actor.id.toUpperCase() }, upper),
      );
      expect(await prepare(f, command)).toEqual(p);
      const operation = {
        ...confirmCommand(p),
        actionId: p.actionId.toUpperCase(),
        operationId: randomUUID().toUpperCase(),
      };
      const applied: any = await confirm(f, operation), after = await businessCounts();
      expect(await confirm(f, operation)).toEqual(applied);
      expect(
        await confirm(f, { ...operation, actionId: p.actionId, operationId: operation.operationId.toLowerCase() }),
      ).toEqual(applied);
      expect(await lookup(f, { operationId: operation.operationId })).toEqual(applied);
      expect(await lookup(f, { actionId: operation.actionId })).toEqual(applied);
      await expect(confirm(f, { ...operation, preparedHash: 'f'.repeat(64) })).rejects.toMatchObject({
        response: { code: 'EMAIL_ACTION_PREPARED_HASH_CHANGED' },
      });
      await expect(confirm(f, { ...operation, operationId: randomUUID() })).rejects.toMatchObject({
        response: { code: 'EMAIL_ACTION_ALREADY_APPLIED' },
      });
      await expect(confirm(f, operation, { ...actor, id: randomUUID() })).rejects.toThrow();
      const other: any = await prepare(f, { ...command, operationId: randomUUID() });
      await expect(
        confirm(f, { ...confirmCommand(other), operationId: operation.operationId }),
      ).rejects.toMatchObject(REUSED);
      expect(await businessCounts()).toEqual(after);
    });

    it.each([false, true])(
      'confirm rejects an existing preparation UUID with no native effect (different source: %s)',
      async (differentSource) => {
        const first = await canonicalFixture('product'),
          second = differentSource ? await canonicalFixture('product') : first;
        const a: any = await prepare(first, first.canonicalCommand);
        const b: any = await prepare(second, { ...second.canonicalCommand, operationId: randomUUID() });
        const before = await businessCounts(), operation = { ...confirmCommand(a), operationId: b.operationId };
        await expect(confirm(first, operation)).rejects.toMatchObject(REUSED);
        await revokeMailbox(first);
        await expect(confirm(first, operation)).rejects.toMatchObject({ status: 403 });
        expect(await businessCounts()).toEqual(before);
        await expectUnapplied(a.actionId);
      },
    );

    it('prepare rejects a committed confirmation UUID from another source, after requested-source authority', async () => {
      const first = await canonicalFixture('product'), second = await canonicalFixture('product');
      const a: any = await prepare(first, first.canonicalCommand),
        operation = confirmCommand(a),
        applied = await confirm(first, operation);
      const before = await businessCounts(),
        command = { ...second.canonicalCommand, operationId: operation.operationId };
      await expect(prepare(second, command)).rejects.toMatchObject(REUSED);
      await revokeMailbox(second);
      await expect(prepare(second, command)).rejects.toMatchObject({ status: 403 });
      expect(await lookup(first, { operationId: operation.operationId })).toEqual(applied);
      expect(await actionsOfReview(second.review.id)).toBe(0);
      expect(await businessCounts()).toEqual(before);
    });

    it('gives concurrent different-source prepare and confirm one operation owner and at most one native effect', async () => {
      const first = await canonicalFixture('product'), second = await canonicalFixture('product');
      const p: any = await prepare(first, first.canonicalCommand),
        operationId = randomUUID(),
        before = await businessCounts();
      const { service, reached } = fenceBarrier();
      const outcomes = await Promise.allSettled([
        confirm(first, { ...confirmCommand(p), operationId }, actor, service),
        run(() =>
          service.prepare(second.thread.id, second.message.id, actor, { ...second.canonicalCommand, operationId }),
        ),
      ]);
      expect(reached()).toBe(2);
      expect(winners(outcomes)).toHaveLength(1);
      expect(loser(outcomes)).toMatchObject({ reason: { status: 409, ...REUSED } });
      const owners = await actionsOfOperation(operationId);
      expect(owners).toHaveLength(1);
      const committed = owners[0]!.confirmOperationId === operationId;
      expect(await businessCounts()).toEqual({
        ...before,
        products: before.products + Number(committed),
        audits: before.audits + Number(committed),
      });
      const winner = outcomes.find((outcome) => outcome.status === 'fulfilled');
      if (winner?.status !== 'fulfilled') throw new Error('No operation owner');
      expect(await lookup(committed ? first : second, { operationId })).toEqual(winner.value);
    });

    const confirmColumns = (confirmOperationId: string) => ({
      confirmOperationId,
      confirmRequestHash: 'a'.repeat(64),
      committedAt: new Date(),
      receiptJson: {},
    });

    it('the durable namespace guard rejects direct cross-column reuse in both ordering directions', async () => {
      const first = await canonicalFixture('product'), second = await canonicalFixture('product');
      const a: any = await prepare(first, first.canonicalCommand),
        b: any = await prepare(second, second.canonicalCommand);
      const before = await businessCounts();
      await expect(updateAction(a.actionId, confirmColumns(b.operationId))).rejects.toMatchObject({ code: 'P2002' });
      const operation = confirmCommand(a);
      await confirm(first, operation);
      const stored = await actionRow(b.actionId);
      await expect(
        run(() =>
          prisma.emailExtractionAction.create({
            data: {
              ...stored,
              id: randomUUID(),
              prepareOperationId: operation.operationId,
              receiptJson: Prisma.DbNull,
            } as Prisma.EmailExtractionActionUncheckedCreateInput,
          }),
        ),
      ).rejects.toMatchObject({ code: 'P2002' });
      expect(await businessCounts()).toEqual(plusOne(before, 'products'));
      expect(await actionsOfReview(second.review.id)).toBe(1);
    });

    it('the durable namespace guard serializes direct different-source cross-column writes', async () => {
      const first = await canonicalFixture('product'), second = await canonicalFixture('product');
      const a: any = await prepare(first, first.canonicalCommand),
        b: any = await prepare(second, second.canonicalCommand);
      const stored = await actionRow(b.actionId);
      const operationId = randomUUID(), before = await businessCounts();
      let reachedWrite = 0;
      const gate = deferred();
      const write = (work: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        run(() =>
          prisma.$transaction(async (tx) => {
            reachedWrite++;
            if (reachedWrite === 2) gate.resolve();
            await gate.promise;
            return work(tx);
          }),
        );
      const outcomes = await Promise.allSettled([
        write((tx) =>
          tx.emailExtractionAction.updateMany({ where: { tenantId, id: a.actionId }, data: confirmColumns(operationId) }),
        ),
        write((tx) =>
          tx.emailExtractionAction.create({
            data: {
              ...stored,
              id: randomUUID(),
              prepareOperationId: operationId,
              receiptJson: Prisma.DbNull,
            } as Prisma.EmailExtractionActionUncheckedCreateInput,
          }),
        ),
      ]);
      expect(reachedWrite).toBe(2);
      expect(winners(outcomes)).toHaveLength(1);
      expect(loser(outcomes)).toMatchObject({ reason: { code: 'P2002' } });
      expect(await actionsOfOperation(operationId)).toHaveLength(1);
      expect(await businessCounts()).toEqual(before);
    });
  });

  describe('explicit canonical product and company creation', () => {
    it.each(canonicalKinds)(
      'creates a %s once without rewriting reviewed evidence or creating dependent business rows',
      async (kind) => {
        const f = await canonicalFixture(kind), before = await businessCounts();
        const dependentCounts = () =>
          run(async () => ({
            contacts: await prisma.crmContact.count({ where: { company: { tenantId } } }),
            channels: await prisma.crmCompanyChannel.count({ where: { tenantId } }),
            supplierLinks: await prisma.catalogSupplierProductLink.count({ where: { product: { tenantId } } }),
            movements: await prisma.logInventoryMovement.count({ where: { tenantId } }),
          }));
        const forbiddenCounts = await dependentCounts();
        const p: any = await prepare(f, f.canonicalCommand);
        const operation = confirmCommand(p), applied: any = await confirm(f, operation);
        expect(applied.status).toBe('applied');
        expect(applied.receipt.canonical.entityType).toBe(kind);
        const after = await businessCounts();
        expect(after).toEqual(plusOne(before, canonKey(kind)));
        expect(await confirm(f, operation)).toEqual(applied);
        expect(await lookup(f, { operationId: operation.operationId })).toEqual(applied);
        expect(await businessCounts()).toEqual(after);
        const id = applied.receipt.canonical.id;
        await run(async () => {
          expect(
            await prisma.emailExtractionEntityProposal.findFirstOrThrow({ where: { tenantId, id: f.proposal.id } }),
          ).toEqual(f.proposal);
          expect(await prisma.emailExtractionReview.findFirstOrThrow({ where: { tenantId, id: f.review.id } })).toEqual(
            f.exactReview,
          );
          expect(await dependentCounts()).toEqual(forbiddenCounts);
          if (kind === 'product')
            expect(await prisma.catalogProduct.findFirst({ where: { tenantId, id } })).toMatchObject({
              internalCode: f.canonicalCommand.operatorInput.internalCode,
              manufacturerPartNumber: 'EXPLICIT-MPN',
              lifecycleStatus: 'candidate',
              costPrice: null,
              msrpPrice: null,
            });
          else
            expect(await prisma.crmCompany.findFirst({ where: { tenantId, id }, include: { roles: true } })).toMatchObject({
              taxId: '000123',
              roles: expect.arrayContaining([
                expect.objectContaining({ companyId: id, roleType: 'customer' }),
                expect.objectContaining({ companyId: id, roleType: 'supplier' }),
              ]),
            });
        });
      },
    );

    it.each(canonicalKinds)(
      'same-key, different-key and cross-user preparations of a %s consume one retained proposal',
      async (kind) => {
        const f = await canonicalFixture(kind);
        const first: any = await prepare(f, f.canonicalCommand);
        expect(await prepare(f, f.canonicalCommand)).toEqual(first);
        const second: any = await prepare(f, { ...f.canonicalCommand, operationId: randomUUID() });
        const other = await addOperator(f);
        const third: any = await prepare(f, { ...f.canonicalCommand, operationId: randomUUID() }, other);
        const before = await businessCounts();
        const outcomes = await Promise.allSettled([
          confirm(f, confirmCommand(first)),
          confirm(f, confirmCommand(second)),
          confirm(f, confirmCommand(third), other),
        ]);
        expect(winners(outcomes)).toHaveLength(1);
        expect(outcomes.filter((result) => result.status === 'rejected')).toHaveLength(2);
        expect(await businessCounts()).toEqual(plusOne(before, canonKey(kind)));
      },
    );

    it.each(
      canonicalKinds.flatMap((kind) =>
        ['withdraw', 'edit', 'refresh', 'role', 'mailbox', 'body'].map((change) => [kind, change] as const),
      ),
    )('%s confirmation is rejected after a %s change, with no native or success audit write', async (kind, change) => {
      const f = await canonicalFixture(kind), p: any = await prepare(f, f.canonicalCommand);
      if (change === 'withdraw' || change === 'edit') {
        const state = f.exactReview.currentStateJson as any;
        const payload = f.proposal.payloadJson as any;
        await run(() =>
          reviews.updateReview(f.thread.id, f.message.id, actor, {
            operationId: randomUUID(),
            command: 'proposal',
            action: change,
            expectedGeneration: 1,
            expectedSourceHash: f.command.expectedSourceHash,
            expectedRevision: f.exactReview.revision,
            proposalId: f.proposal.id,
            expectedProposalRevision: f.proposal.revision,
            expectedTargetRevision: kind === 'product' ? state.items[0]!.revision : state.counterparty.revision,
            expectedSenderHash: senderMetadataHash(f.message.senderText),
            reason: 'Operator changed proposal',
            ...(change === 'edit'
              ? {
                  payload: {
                    ...payload,
                    value: { ...payload.value, ...(kind === 'product' ? { name: 'Edited' } : { displayName: 'Edited' }) },
                  },
                }
              : {}),
          }),
        );
      }
      if (change === 'refresh') await moveJob(f, 'processing');
      if (change === 'role') await dropPermission(`${canonKey(kind)}.write`);
      if (change === 'mailbox') await revokeMailbox(f);
      if (change === 'body') await changeBody(f, 'Changed body');
      const before = await businessCounts();
      await expect(confirm(f, confirmCommand(p))).rejects.toThrow();
      expect(await businessCounts()).toEqual(before);
      await expectUnapplied(p.actionId);
    });

    it.each(
      canonicalKinds.flatMap((kind) =>
        ['native', 'audit', 'receipt', 'late-bytes'].map((failure) => [kind, failure] as const),
      ),
    )(
      '%s creation rolls back on a %s failure: native row, roles, audit, receipt and warm cache',
      async (kind, failure) => {
        const f = await canonicalFixture(kind, failure === 'late-bytes'), p: any = await prepare(f, f.canonicalCommand);
        const cached = await canonList(kind);
        const before = await businessCounts();
        let nativeSeen = false, auditSeen = false, nativeId = '';
        const hooks: Hooks = {
          [kind === 'product' ? 'catalogProduct' : 'crmCompany']: {
            upsert: async ({ original }, ...args) => {
              const result = await original(...args);
              nativeSeen = true;
              nativeId = result.id;
              if (failure === 'native' && kind === 'product') throw new Error('Synthetic native persistence failure');
              return result;
            },
          },
          emailExtractionAction: {
            update: async ({ db, original }, ...args) => {
              if (failure === 'receipt') {
                auditSeen =
                  (await db.authAuditEvent.count({
                    where: { tenantId, action: `${kind}.created`, entityId: nativeId },
                  })) === 1;
                throw new Error('Synthetic receipt failure');
              }
              const result = await original(...args);
              if (failure === 'late-bytes') fs.writeFileSync(f.file!, Buffer.from('late byte drift'));
              return result;
            },
          },
        };
        if (kind === 'company')
          hooks.crmCompanyRole = {
            createMany: async ({ original }, ...args) => {
              const result = await original(...args);
              if (failure === 'native') throw new Error('Synthetic native roles failure');
              return result;
            },
          };
        if (failure === 'audit')
          jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (input, _id, tx) => {
            nativeSeen =
              kind === 'product'
                ? (await tx.catalogProduct.count({ where: { tenantId, id: input.entityId! } })) === 1
                : (await tx.crmCompany.count({ where: { tenantId, id: input.entityId! } })) === 1;
            throw new Error('Synthetic durable audit failure');
          });
        try {
          await expect(confirm(f, confirmCommand(p), actor, hookedService(hooks))).rejects.toThrow();
          expect(nativeSeen).toBe(true);
          if (failure === 'receipt') expect(auditSeen).toBe(true);
          expect(await businessCounts()).toEqual(before);
          expect(await canonList(kind)).toEqual(cached);
          await expectUnapplied(p.actionId);
        } finally {
          if (f.file) fs.writeFileSync(f.file, f.bytes);
        }
      },
    );

    it.each(canonicalKinds)(
      '%s survives a failure between commit and publication, a restart, generation drift and exact replay with no second effect',
      async (kind) => {
        const f = await canonicalFixture(kind),
          p: any = await prepare(f, f.canonicalCommand),
          operation = confirmCommand(p);
        await run(() =>
          kind === 'product'
            ? products.getProductWorkspace(f.product.id)
            : companies.listCompanies(undefined, undefined, actor),
        );
        const publication =
          kind === 'product'
            ? jest.spyOn(products, 'publishCommittedProduct')
            : jest.spyOn(companies, 'publishCommittedCompany');
        publication.mockImplementationOnce(() => {
          throw new Error('Synthetic publication failure after commit');
        });
        const before = await businessCounts();
        await expect(confirm(f, operation)).rejects.toMatchObject({
          response: { acknowledgement: 'unknown', operationId: operation.operationId },
        });
        const after = await businessCounts();
        expect(after).toEqual(plusOne(before, canonKey(kind)));
        const stored = await actionRow(p.actionId);
        const canonicalId = (stored.receiptJson as any).canonical.id;
        const ordinary = await canonList(kind);
        expect(ordinary.some((row: any) => row.id === canonicalId)).toBe(true);
        const applied: any = await confirm(f, operation);
        if (kind === 'product')
          expect((await run(() => products.getProductWorkspace(applied.receipt.canonical.id))).product.id).toBe(
            applied.receipt.canonical.id,
          );
        await moveJob(f, 'failed');
        const restarted = actionsService({
          products: new ProductsService(prisma, audit, tenant),
          companies: new CompaniesService(prisma, audit, tenant),
          rfqs: makeRfqs(),
        });
        expect(await confirm(f, operation, actor, restarted)).toEqual(applied);
        expect(await lookup(f, { actionId: p.actionId })).toEqual(applied);
        await expect(confirm(f, { ...operation, operationId: randomUUID() })).rejects.toThrow();
        expect(await businessCounts()).toEqual(after);
      },
    );

    it('reports a native duplicate internal code honestly and does not automatically select a product', async () => {
      const f = await canonicalFixture('product');
      f.canonicalCommand.operatorInput.internalCode = `DUP-${randomUUID()}`.toUpperCase();
      await run(() =>
        prisma.catalogProduct.create({
          data: {
            tenantId,
            internalCode: f.canonicalCommand.operatorInput.internalCode,
            defaultName: 'Already exists',
            baseUomCode: 'pcs',
          },
        }),
      );
      const p: any = await prepare(f, f.canonicalCommand), before = await businessCounts();
      await expect(confirm(f, confirmCommand(p))).rejects.toMatchObject({
        response: { code: 'EMAIL_ACTION_NATIVE_UNIQUENESS_CONFLICT' },
      });
      expect(await businessCounts()).toEqual(before);
    });

    it.each(canonicalKinds)(
      'a refreshed %s proposal has a new identity and requires its own explicit prepare and confirm',
      async (kind) => {
        const f = await canonicalFixture(kind),
          p: any = await prepare(f, f.canonicalCommand),
          operation = confirmCommand(p);
        const historical: any = await confirm(f, operation);
        const updated = await startGenerationTwo(f);
        const base = { expectedGeneration: 2, expectedSourceHash: f.command.expectedSourceHash };
        await run(() =>
          reviews.updateReview(f.thread.id, f.message.id, actor, {
            ...base,
            operationId: randomUUID(),
            expectedRevision: 0,
            command: 'proposal',
            action: 'create',
            expectedTargetRevision: 0,
            itemId: kind === 'product' ? updated.job.items[0]!.id : null,
            expectedSenderHash: senderMetadataHash(f.message.senderText),
            payload: f.proposal.payloadJson,
            reason: 'Explicit new generation proposal',
          }),
        );
        const proposal = await run(() =>
          prisma.emailExtractionEntityProposal.findFirstOrThrow({
            where: { tenantId, reviewId: updated.review.id, kind, status: 'proposed' },
          }),
        );
        expect(proposal.id).not.toBe(f.proposal.id);
        if (kind === 'product')
          await run(() =>
            reviews.updateReview(f.thread.id, f.message.id, actor, {
              ...base,
              operationId: randomUUID(),
              expectedRevision: 1,
              command: 'item',
              action: 'accept',
              itemId: updated.job.items[0]!.id,
              expectedItemRevision: 1,
              productChoice: { kind: 'proposal', proposalId: proposal.id },
            }),
          );
        const review = await run(() =>
          prisma.emailExtractionReview.findFirstOrThrow({ where: { tenantId, id: updated.review.id } }),
        );
        const state = review.currentStateJson as any;
        const current = {
          ...f.canonicalCommand,
          ...base,
          operationId: randomUUID(),
          reviewId: review.id,
          expectedReviewRevision: review.revision,
          expectedOriginalHash: review.originalSnapshotHash,
          expectedCounterpartyRevision: state.counterparty.revision,
          proposal: { id: proposal.id, expectedRevision: proposal.revision },
          items:
            kind === 'product'
              ? [{ originalItemId: updated.job.items[0]!.id, expectedRevision: state.items[0]!.revision }]
              : [],
          operatorInput:
            kind === 'product'
              ? { ...f.canonicalCommand.operatorInput, internalCode: '' }
              : f.canonicalCommand.operatorInput,
        };
        const before = await businessCounts();
        expect(await confirm(f, operation)).toEqual(historical);
        await expect(prepare(f, { ...f.canonicalCommand, operationId: randomUUID() })).rejects.toThrow();
        const fresh: any = await prepare(f, current);
        expect(fresh.eligibility).toMatchObject({ eligible: true });
        expect(await businessCounts()).toEqual(before);
        const applied: any = await confirm(f, confirmCommand(fresh));
        expect(applied.receipt.canonical.id).not.toBe(historical.receipt.canonical.id);
        expect(await businessCounts()).toEqual(plusOne(before, canonKey(kind)));
      },
    );

    it('current company visibility and mailbox authority redact applied receipts under changed roles', async () => {
      const f = await canonicalFixture('company'),
        p: any = await prepare(f, f.canonicalCommand),
        operation = confirmCommand(p);
      await confirm(f, operation);
      await run(async () => {
        await prisma.authRole.upsert({
          where: { tenantId_code: { tenantId, code: 'sales_manager' } },
          update: {},
          create: {
            tenantId,
            code: 'sales_manager',
            displayName: 'Restricted',
            description: 'Synthetic role',
            permissionsJson: permissions,
          },
        });
        await prisma.authUser.updateMany({ where: { tenantId, id: actor.id }, data: { rolesJson: ['sales_manager'] } });
      });
      const restricted = { ...actor, roles: ['sales_manager'] };
      try {
        expect(await lookup(f, { actionId: p.actionId }, restricted)).toEqual(WITHHELD);
        expect(await confirm(f, operation, restricted)).toEqual(WITHHELD);
        await revokeMailbox(f);
        await expect(lookup(f, { actionId: p.actionId }, restricted)).rejects.toThrow();
        await expect(confirm(f, operation, restricted)).rejects.toThrow();
      } finally {
        await run(() =>
          prisma.authUser.updateMany({ where: { tenantId, id: actor.id }, data: { rolesJson: [role] } }),
        );
      }
    });
  });

  async function appendFixture(attached = false) {
    const f = await fixture(false, attached);
    const target = await run(() =>
      prisma.salesRfq.create({
        data: {
          tenantId,
          rfqNo: `ADD-${randomUUID()}`,
          status: 'sourcing',
          requesterCompanyId: f.company.id,
          requesterCompanyName: f.company.displayName,
          responsibleUserName: actor.displayName,
          receivedAt: new Date(),
          assignedPurchaserName: 'Keep purchaser',
          linkedQuotationsJson: [{ id: 'keep-quotation', quotationNo: 'KEEP', status: 'draft', currentRevisionNo: 1 }],
          lines: { create: { lineNo: 1, requestedText: 'Retained line', quantity: 7, uomCode: 'pcs' } },
        },
        include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] } },
      }),
    );
    const cycle = await run(() =>
      prisma.procDemandGroup.create({
        data: {
          tenantId,
          label: 'Keep active cycle',
          sourceRfqId: target.id,
          sourceRfqIdsJson: [target.id],
          status: 'open',
        },
      }),
    );
    const command: ExtractionActionPrepare = {
      ...f.command,
      kind: 'rfq.add',
      operatorInput: {},
      target: addTarget(target),
    };
    return { ...f, target, cycle, command };
  }
  const rfqLineCount = (rfqId: string) => run(() => prisma.salesRfqLine.count({ where: { rfqId } }));

  describe('RFQ create and add', () => {
    it('create commits exact catalog, quantity, UOM and line IDs with controlled capture, task, handoff and source receipt', async () => {
      const f = await fixture();
      const owner = await addOwner('Reviewed RFQ owner');
      const command = { ...f.command, operatorInput: { ...f.command.operatorInput, responsibleUserId: owner.id } };
      const p: any = await prepare(f, command),
        operation = confirmCommand(p),
        applied: any = await confirm(f, operation);
      const id = applied.receipt.canonical.id;
      const rows = await run(async () => ({
        rfq: await prisma.salesRfq.findFirstOrThrow({
          where: { tenantId, id },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        }),
        capture: await prisma.captureRecord.findFirstOrThrow({
          where: { tenantId, primaryEntityId: id },
          include: { operationalLinks: true },
        }),
        handoffs: await prisma.handoff.findMany({ where: { tenantId, entityId: id } }),
        audit: await prisma.authAuditEvent.findFirstOrThrow({ where: { tenantId, id: applied.receipt.auditEventId } }),
      }));
      expect(rows.rfq.lines.map((line) => line.id)).toEqual(applied.receipt.lineIds);
      expect(rows.rfq.lines).toHaveLength(2);
      expect(new Set(rows.rfq.lines.map((line) => line.id)).size).toBe(2);
      for (const line of rows.rfq.lines)
        expect([line.productId, line.quantity.toString(), line.uomCode]).toEqual([f.product.id, '2.5', 'pcs']);
      expect(rows.capture.operationalLinks).toEqual(
        expect.arrayContaining([expect.objectContaining({ entityType: 'rfq', role: 'primary', entityId: rows.rfq.id })]),
      );
      const task = await taskRow(rows.capture.controlledTaskId!);
      expect(task).toMatchObject({
        rfqId: rows.rfq.id,
        assigneeId: owner.id,
        responsibleRoleCode: role,
        nextAction: command.operatorInput.nextAction,
      });
      expect(rows.handoffs).toEqual([
        expect.objectContaining({ controlledTaskId: task.id, toUserId: owner.id, status: 'pending' }),
      ]);
      expect(rows.audit.detailJson).toMatchObject({
        source: { threadId: f.thread.id, messageId: f.message.id },
        originalItemIds: f.items.map((item) => item.id),
      });
      expect(await confirm(f, operation)).toEqual(applied);
      expect((await run(() => makeRfqs().getRfqWorkspace(rows.rfq.id))).lines.map((line) => line.id)).toEqual(
        applied.receipt.lineIds,
      );
    });

    it('add keeps existing line, cycle and routing IDs and appends distinct same-product mentions exactly once', async () => {
      const f = await appendFixture(),
        p: any = await prepare(f),
        operation = confirmCommand(p),
        applied: any = await confirm(f, operation);
      const saved = await rfqWithLines(f.target.id);
      expect(saved.lines[0]).toEqual(f.target.lines[0]);
      expect(saved.lines.map((line) => line.id)).toEqual(applied.receipt.lineIds);
      expect(applied.receipt.addedLineIds).toHaveLength(2);
      expect(saved).toMatchObject({
        status: 'sourcing',
        assignedPurchaserName: 'Keep purchaser',
        linkedQuotationsJson: f.target.linkedQuotationsJson,
      });
      expect(await run(() => prisma.procDemandGroup.findFirstOrThrow({ where: { tenantId, id: f.cycle.id } }))).toEqual(
        f.cycle,
      );
      const before = await businessCounts();
      expect(await confirm(f, operation)).toEqual(applied);
      expect(await businessCounts()).toEqual(before);
    });

    it.each(['line-content', 'header', 'closed', 'customer', 'contact', 'product', 'company', 'capture'] as const)(
      'current %s drift rejects before any RFQ effect',
      async (change) => {
        const f = change === 'capture' ? await fixture() : await appendFixture();
        const p: any = await prepare(f);
        const target = (f as any).target;
        await run(async () => {
          if (change === 'line-content')
            await prisma.salesRfqLine.update({
              where: { id: target.lines[0]!.id },
              data: { requestedText: 'Same count new content' },
            });
          if (change === 'header' || change === 'closed')
            await prisma.salesRfq.update({
              where: { id: target.id },
              data: change === 'closed' ? { status: 'closed' } : { notes: 'Header changed' },
            });
          if (change === 'customer') {
            const company = await prisma.crmCompany.create({
              data: { tenantId, legalName: 'Other customer', displayName: 'Other customer' },
            });
            await prisma.salesRfq.update({ where: { id: target.id }, data: { requesterCompanyId: company.id } });
          }
          if (change === 'contact') {
            const contact = await prisma.crmContact.create({
              data: { companyId: f.company.id, fullName: 'Other contact' },
            });
            await prisma.salesRfq.update({ where: { id: target.id }, data: { requesterContactId: contact.id } });
          }
          if (change === 'product')
            await prisma.catalogProduct.updateMany({ where: { tenantId, id: f.product.id }, data: { isActive: false } });
          if (change === 'company')
            await prisma.crmCompany.updateMany({ where: { tenantId, id: f.company.id }, data: { isActive: false } });
          if (change === 'capture')
            await prisma.captureRecord.updateMany({
              where: { tenantId, primaryEntityId: f.thread.id },
              data: { controlledTaskId: null },
            });
        });
        const before = await businessCounts();
        await expect(confirm(f, confirmCommand(p))).rejects.toThrow();
        expect(await businessCounts()).toEqual(before);
        await expectUnapplied(p.actionId);
      },
    );

    it('overlap conflicts atomically, the exact set recovers the first receipt, and distinct mentions stay separate', async () => {
      const f = await appendFixture();
      const exact: any = await prepare(f),
        duplicate: any = await prepare(f, { ...f.command, operationId: randomUUID() });
      const partial: any = await prepare(f, { ...f.command, operationId: randomUUID(), items: [f.command.items[0]] });
      const applied: any = await confirm(f, confirmCommand(exact)), before = await businessCounts();
      expect(await confirm(f, confirmCommand(duplicate))).toMatchObject({ receipt: applied.receipt });
      await expect(confirm(f, confirmCommand(partial))).rejects.toMatchObject(CONSUMED);
      expect(await businessCounts()).toEqual(before);
      expect(await rfqLineCount(f.target.id)).toBe(3);
    });

    it.each(['review', 'refresh', 'role', 'mailbox', 'body'] as const)(
      'a current %s change after prepare is rejected without effect, receipt or audit',
      async (change) => {
        const f = await fixture(), p: any = await prepare(f);
        if (change === 'review')
          await acceptItem(f, f.items[0]!.id, 1, f.review.revision, { facts: { quantity: '8' }, reason: 'Reviewed correction' });
        if (change === 'refresh') await moveJob(f, 'failed');
        if (change === 'role') await dropPermission('rfq.write');
        if (change === 'mailbox') await revokeMailbox(f);
        if (change === 'body')
          await run(() => prisma.salesIntakeMessage.update({ where: { id: f.message.id }, data: { bodyText: 'Changed source' } }));
        const before = await businessCounts();
        await expect(confirm(f, confirmCommand(p))).rejects.toThrow();
        expect(await businessCounts()).toEqual(before);
        await expectUnapplied(p.actionId);
      },
    );

    it.each(['rfq.create', 'rfq.add'] as const)(
      'late byte drift rolls back %s native rows, task, capture, handoff, audit and receipt',
      async (kind) => {
        const f = kind === 'rfq.create' ? await fixture(false, true) : await appendFixture(true);
        let command: any = f.command;
        if (kind === 'rfq.create') {
          const owner = await addOwner('Late RFQ owner');
          command = { ...f.command, operatorInput: { ...f.command.operatorInput, responsibleUserId: owner.id } };
        }
        const p: any = await prepare(f, command), before = await businessCounts();
        const captureBefore = await captureOf(f);
        const taskBefore = await taskRow(captureBefore.controlledTaskId!);
        let nativeSeen = false, receiptSeen = false;
        const faulty = hookedService({
          emailExtractionAction: {
            update: async ({ db, original }, ...args) => {
              const result = await original(...args);
              receiptSeen = true;
              const receipt = result.receiptJson as any;
              nativeSeen =
                (await db.salesRfqLine.count({ where: { rfqId: receipt.canonical.id } })) ===
                (kind === 'rfq.create' ? 2 : 3);
              expect(await db.authAuditEvent.count({ where: { tenantId, id: receipt.auditEventId } })).toBe(1);
              if (kind === 'rfq.create')
                expect(await db.handoff.count({ where: { tenantId, entityId: receipt.canonical.id } })).toBe(1);
              fs.writeFileSync(f.file!, Buffer.from('late source byte drift'));
              return result;
            },
          },
        });
        try {
          await expect(confirm(f, confirmCommand(p), actor, faulty)).rejects.toThrow();
          expect(nativeSeen && receiptSeen).toBe(true);
          expect(await businessCounts()).toEqual(before);
          expect(await captureOf(f)).toEqual(captureBefore);
          expect(await taskRow(taskBefore.id)).toEqual(taskBefore);
          await expectUnapplied(p.actionId);
          if (kind === 'rfq.add') expect(await rfqLineCount((f as any).target.id)).toBe(1);
        } finally {
          fs.writeFileSync(f.file!, f.bytes);
        }
      },
    );

    it.each(['rfq.create', 'rfq.add'] as const)(
      '%s recovery after a lost publication keeps IDs and protects newer RFQ and thread edits across a restart',
      async (kind) => {
        const f = kind === 'rfq.create' ? await fixture() : await appendFixture();
        const p: any = await prepare(f), operation = confirmCommand(p);
        jest.spyOn(rfqs, 'publishCommittedRfq').mockImplementationOnce(() => {
          throw new Error('Lost publication after commit');
        });
        await expect(confirm(f, operation)).rejects.toMatchObject({ response: { acknowledgement: 'unknown' } });
        const receipt = (await actionRow(p.actionId)).receiptJson as any;
        await run(async () => {
          await prisma.salesRfq.update({
            where: { id: receipt.canonical.id },
            data: { notes: 'Newer ordinary edit', assignedPurchaserName: 'Newer purchaser' },
          });
          await prisma.salesIntakeThread.updateMany({
            where: { tenantId, id: f.thread.id },
            data: { subject: 'Newer thread subject' },
          });
        });
        const before = await businessCounts(), restartedRfqs = makeRfqs();
        const restarted = actionsService({ rfqs: restartedRfqs });
        const applied: any = await confirm(f, operation, actor, restarted);
        expect(applied.receipt).toEqual(receipt);
        const current = await run(() => restartedRfqs.getRfqWorkspace(receipt.canonical.id));
        expect(current.lines.map((line) => line.id)).toEqual(receipt.lineIds);
        expect(current.rfq).toMatchObject({ notes: 'Newer ordinary edit', assignedPurchaser: 'Newer purchaser' });
        expect(await threadRow(f)).toMatchObject({ subject: 'Newer thread subject' });
        await moveJob(f, 'failed');
        expect(await confirm(f, operation, actor, restarted)).toEqual(applied);
        expect(await businessCounts()).toEqual(before);
      },
    );

    it('a concurrent overlapping reviewed set commits one whole effect and rejects the loser', async () => {
      const f = await appendFixture(),
        a: any = await prepare(f),
        b: any = await prepare(f, { ...f.command, operationId: randomUUID(), items: [f.command.items[0]] });
      const before = await businessCounts();
      const results = await Promise.allSettled([confirm(f, confirmCommand(a)), confirm(f, confirmCommand(b))]);
      expect(winners(results)).toHaveLength(1);
      expect((loser(results) as PromiseRejectedResult).reason).toMatchObject(CONSUMED);
      const after = await businessCounts();
      expect(after.audits).toBe(before.audits + 1);
      const applied: any = (winners(results)[0] as PromiseFulfilledResult<any>).value;
      expect(await rfqLineCount(f.target.id)).toBe(applied.receipt.lineIds.length);
    });

    it('reviewed quantity and price edits keep consumed anchors; a fresh generation requires and permits a new intent', async () => {
      const f = await appendFixture();
      const first: any = await prepare(f, { ...f.command, items: [f.command.items[0]] }),
        operation = confirmCommand(first),
        historical: any = await confirm(f, operation);
      const changedReview = await acceptItem(f, f.items[0]!.id, 1, f.review.revision, {
        facts: { quantity: '4', unitPrice: '12.123456' },
        reason: 'Explicit corrected quantity/price',
      });
      const basis = addTarget(await rfqWithLines(f.target.id));
      const corrected: any = await prepare(f, {
        ...f.command,
        operationId: randomUUID(),
        expectedReviewRevision: changedReview.revision,
        items: [{ originalItemId: f.items[0]!.id, expectedRevision: 2 }],
        target: basis,
      });
      await expect(confirm(f, confirmCommand(corrected))).rejects.toMatchObject(CONSUMED);
      const updated = await startGenerationTwo(f);
      const ready = await reviewGeneration(
        f, updated.job.items, updated.review.revision, 2, f.company.id, 'Explicit refreshed customer',
      );
      const fresh: any = await prepare(f, {
        ...f.command,
        operationId: randomUUID(),
        reviewId: updated.review.id,
        expectedGeneration: 2,
        expectedReviewRevision: ready.revision,
        expectedOriginalHash: updated.review.originalSnapshotHash,
        items: updated.job.items.map((item) => ({ originalItemId: item.id, expectedRevision: 1 })),
        target: basis,
      });
      expect(await confirm(f, operation)).toEqual(historical);
      const applied: any = await confirm(f, confirmCommand(fresh));
      expect(applied.receipt.addedLineIds).toHaveLength(2);
      expect(applied.receipt.originalItemIds).toEqual(updated.job.items.map((item) => item.id));
      expect(await rfqLineCount(f.target.id)).toBe(4);
    });
  });

  describe('RFQ source ancestry and the ordinary intake path', () => {
    it.each(['task', 'capture'] as const)(
      'ordinary native intake accepts its actual %s source link and persisted createdAt',
      async (kind) => {
        const f = await fixture();
        const capture = await captureOf(f);
        await linkThread(f, kind, kind === 'task' ? capture.controlledTaskId : capture.id);
        const result = await run(() => makeRfqs().confirmThreadIntake(f.thread.id, nativeIntake(f), actor));
        expect(result.rfq.receivedAt).toBe(f.thread.createdAt.toISOString());
        expect(await run(() => prisma.salesRfq.count({ where: { tenantId, sourceThreadId: f.thread.id } }))).toBe(1);
        expect(await taskRow(capture.controlledTaskId!)).toMatchObject({ rfqId: result.rfq.id, sourceId: f.message.id });
      },
    );

    it('controlled prepare and confirm accept the actual capture link as well as the native task link', async () => {
      const f = await fixture();
      const capture = await captureOf(f);
      await linkThread(f, 'capture', capture.id);
      const prepared: any = await prepare(f), applied: any = await confirm(f, confirmCommand(prepared));
      expect(applied.receipt.canonical.entityType).toBe('rfq');
      expect(await taskRow(capture.controlledTaskId!)).toMatchObject({
        rfqId: applied.receipt.canonical.id,
        sourceId: f.message.id,
      });
    });

    it.each(['task', 'capture', 'quotation', 'other-primary', 'source-drift'] as const)(
      'wrong %s source ancestry denies ordinary and controlled creation atomically',
      async (kind) => {
        const f = await fixture(), other = await fixture();
        const capture = await captureOf(f), unrelated = await captureOf(other);
        if (kind === 'other-primary' || kind === 'source-drift')
          await run(async () => {
            await prisma.captureRecord.updateMany({
              where: { tenantId, id: capture.id },
              data: {
                primaryEntityType: kind === 'other-primary' ? 'quotation' : 'inbox_thread',
                primaryEntityId: other.thread.id,
              },
            });
            if (kind === 'source-drift')
              await prisma.captureOperationalLink.deleteMany({
                where: { tenantId, captureId: capture.id, entityType: 'inbox_thread', entityId: f.thread.id },
              });
          });
        else await linkThread(f, kind, kind === 'capture' ? unrelated.id : unrelated.controlledTaskId);
        const before = await businessCounts();
        await expect(run(() => makeRfqs().confirmThreadIntake(f.thread.id, nativeIntake(f), actor))).rejects.toThrow();
        await expect(prepare(f)).rejects.toThrow();
        expect(await businessCounts()).toEqual(before);
        expect(await actionsOfReview(f.review.id)).toBe(0);
        expect(await taskRow(capture.controlledTaskId!)).toMatchObject({ rfqId: null });
      },
    );

    it('task-link drift after prepare rejects confirm before any native write', async () => {
      const f = await fixture(), other = await fixture(), p: any = await prepare(f);
      await linkThread(f, 'task', (await captureOf(other)).controlledTaskId);
      const before = await businessCounts();
      await expect(confirm(f, confirmCommand(p))).rejects.toMatchObject({
        response: { code: 'EMAIL_ACTION_SOURCE_ALREADY_LINKED' },
      });
      expect(await businessCounts()).toEqual(before);
      await expectUnapplied(p.actionId);
    });

    it.each(['ordinary-first', 'conversion-first'] as const)(
      'distinct controlled_existing sources sharing one task serialize before number allocation: %s',
      async (direction) => {
        const ordinarySource = await fixture(), controlledSource = await fixture();
        const captureActor = {
          actorType: 'human' as const,
          actorId: actor.id,
          actorName: actor.displayName,
          actorRoleCode: role,
        };
        const captureService = new CaptureService(prisma, tenant, {} as never);
        const captures = [await captureOf(ordinarySource), await captureOf(controlledSource)];
        const sharedTaskId = captures[0]!.controlledTaskId!, manualSourceId = randomUUID();
        await run(async () => {
          await prisma.task.updateMany({
            where: { tenantId, id: sharedTaskId },
            data: {
              responsibleRoleCode: role,
              nextAction: 'Review existing controlled work',
              sourceType: 'manual',
              sourceId: manualSourceId,
            },
          });
          for (const [index, f] of [ordinarySource, controlledSource].entries()) {
            // Real native reuse: the existing task source is intentionally unrelated to either thread/message.
            await captureService.ensureControlled(
              captures[index]!.id,
              { existingTaskId: sharedTaskId, disposition: 'controlled_existing' } as any,
              captureActor,
            );
            await linkThread(f, 'task', sharedTaskId);
          }
        });
        const prepared: any = await prepare(controlledSource),
          operation = confirmCommand(prepared),
          before = await businessCounts();
        const originalTx = prisma.$transaction.bind(prisma);
        const gate = deferred(), held = deferred(), contender = deferred();
        let transactionCount = 0, blockedPid = 0;
        const spy = jest.spyOn(prisma, '$transaction').mockImplementation(((work: any, ...options: any[]) => {
          const firstTransaction = ++transactionCount === 1;
          let observedTask = false;
          return originalTx(
            async (tx: any) =>
              work(
                new Proxy(tx, {
                  get(client, key) {
                    const value = Reflect.get(client, key);
                    if (key === '$queryRaw')
                      return async (...args: any[]) => {
                        const sql = Array.isArray(args[0]) ? args[0].join('?') : String(args[0]?.sql ?? args[0]);
                        const taskWrite = sql.includes('FROM tasks') && sql.includes('FOR UPDATE') && !observedTask;
                        if (taskWrite) {
                          observedTask = true;
                          if (!firstTransaction) {
                            const [pid] = await value.call(client, Prisma.sql`SELECT pg_backend_pid() AS pid`);
                            blockedPid = pid!.pid;
                            contender.resolve();
                          }
                        }
                        const result = await value.apply(client, args);
                        if (taskWrite && firstTransaction) {
                          held.resolve();
                          await gate.promise;
                        }
                        return result;
                      };
                    return typeof value === 'function' ? value.bind(client) : value;
                  },
                }),
              ),
            ...options,
          );
        }) as any);
        const startOrdinary = () =>
          run(() => makeRfqs().confirmThreadIntake(ordinarySource.thread.id, nativeIntake(ordinarySource), actor));
        const startControlled = () => confirm(controlledSource, operation);
        let results: Array<Awaited<ReturnType<typeof settled>>> = [];
        try {
          const first = settled<unknown>(direction === 'ordinary-first' ? startOrdinary() : startControlled());
          await held.promise;
          const second = settled<unknown>(direction === 'ordinary-first' ? startControlled() : startOrdinary());
          try {
            await contender.promise;
            await expectLockWait(blockedPid);
          } finally {
            gate.resolve();
          }
          results = await Promise.all([first, second]);
        } finally {
          gate.resolve();
          spy.mockRestore();
        }
        expect(results[0]!.status).toBe('fulfilled');
        for (const result of results)
          if (result.status === 'rejected') {
            expect(result.reason).toMatchObject({ status: 409, response: { code: 'EMAIL_ACTION_PREVIEW_CHANGED' } });
            expect(String(result.reason)).not.toMatch(/40P01|deadlock/i);
          }
        if (results[1]!.status === 'rejected') {
          expect(direction).toBe('ordinary-first');
          expect(await businessCounts()).toEqual(plusOne(before, 'rfqs'));
          expect(
            await run(() => prisma.salesRfq.count({ where: { tenantId, sourceThreadId: controlledSource.thread.id } })),
          ).toBe(0);
          expect(await captureOf(controlledSource)).toMatchObject({
            primaryEntityType: 'inbox_thread',
            primaryEntityId: controlledSource.thread.id,
          });
          await expectUnapplied(prepared.actionId);
          // The changed task requires another explicit intent, preserving the immutable preview fence.
          const fresh: any = await prepare(controlledSource, { ...controlledSource.command, operationId: randomUUID() });
          await confirm(controlledSource, confirmCommand(fresh));
        }
        expect(await businessCounts()).toEqual({ ...before, rfqs: before.rfqs + 2, audits: before.audits + 2 });
        const saved = await run(() =>
          prisma.salesRfq.findMany({
            where: { tenantId, sourceThreadId: { in: [ordinarySource.thread.id, controlledSource.thread.id] } },
          }),
        );
        expect(saved).toHaveLength(2);
        expect(new Set(saved.map((row) => row.sourceThreadId)).size).toBe(2);
        for (const [index, f] of [ordinarySource, controlledSource].entries()) {
          const canonical = saved.find((row) => row.sourceThreadId === f.thread.id)!;
          expect(await threadRow(f)).toMatchObject({ linkedRfqId: canonical.id });
          expect(
            await run(() => prisma.captureRecord.findFirstOrThrow({ where: { tenantId, id: captures[index]!.id } })),
          ).toMatchObject({ controlledTaskId: sharedTaskId, primaryEntityType: 'rfq', primaryEntityId: canonical.id });
        }
        const task = await taskRow(sharedTaskId);
        expect(task).toMatchObject({ sourceType: 'manual', sourceId: manualSourceId });
        expect(saved.map((row) => row.id)).toContain(task.rfqId);
      },
    );

    it.each(['ordinary-first', 'conversion-first'] as const)(
      'the source and number barrier serializes ordinary intake and controlled confirm without deadlock: %s',
      async (direction) => {
        const f = await fixture(), prepared: any = await prepare(f), operation = confirmCommand(prepared);
        const gate = deferred(), held = deferred(), contender = deferred();
        let blockedPid = 0;
        const recordContender = async (tx: Prisma.TransactionClient) => {
          const [pid] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
          blockedPid = pid!.pid;
          contender.resolve();
        };
        const ordinaryAccess = Object.create(access) as EmailConnectorAccessService;
        ordinaryAccess.requireThreadCapabilities = async (
          ...args: Parameters<EmailConnectorAccessService['requireThreadCapabilities']>
        ) => {
          if (args[3] && direction === 'conversion-first') await recordContender(args[3]);
          await access.requireThreadCapabilities(...args);
          if (args[3] && direction === 'ordinary-first') {
            held.resolve();
            await gate.promise;
          }
        };
        const conversionReviews = new Proxy(reviews, {
          get(target, key) {
            if (key === 'fenceActionSource')
              return async (...args: Parameters<InboxExtractionReviewService['fenceActionSource']>) => {
                if (direction === 'ordinary-first') await recordContender(args[0]);
                const fence = await target.fenceActionSource(...args);
                if (direction === 'conversion-first') {
                  held.resolve();
                  await gate.promise;
                }
                return fence;
              };
            const value = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const ordinary = makeRfqs(ordinaryAccess);
        const conversion = actionsService({ reviews: conversionReviews, rfqs: makeRfqs() });
        const startOrdinary = () => run(() => ordinary.confirmThreadIntake(f.thread.id, nativeIntake(f), actor));
        const startConversion = () => confirm(f, operation, actor, conversion);
        const first = settled<unknown>(direction === 'ordinary-first' ? startOrdinary() : startConversion());
        await held.promise;
        const second = settled<unknown>(direction === 'ordinary-first' ? startConversion() : startOrdinary());
        try {
          await contender.promise;
          await expectLockWait(blockedPid);
        } finally {
          gate.resolve();
        }
        const results = await Promise.all([first, second]);
        expect(results[0]!.status).toBe('fulfilled');
        for (const result of results)
          if (result.status === 'rejected') {
            expect(result.reason).toMatchObject({ status: 409 });
            expect(String(result.reason)).not.toMatch(/deadlock/i);
          }
        const rfq = await run(() => prisma.salesRfq.findFirstOrThrow({ where: { tenantId, sourceThreadId: f.thread.id } }));
        expect(await run(() => prisma.salesRfq.count({ where: { tenantId, sourceThreadId: f.thread.id } }))).toBe(1);
        const capture = await run(() => prisma.captureRecord.findFirstOrThrow({ where: { tenantId, primaryEntityId: rfq.id } }));
        expect(await taskRow(capture.controlledTaskId!)).toMatchObject({ rfqId: rfq.id });
        expect(await threadRow(f)).toMatchObject({ linkedRfqId: rfq.id });
      },
    );
  });

  async function quotationFixture(withAttachment = false, linked = false) {
    const f = await fixture(false, withAttachment);
    const native = await run(async () => {
      await prisma.tenant.update({ where: { id: tenantId }, data: { country: 'IL' } });
      const vat = await prisma.vatRule.create({
        data: {
          tenantId,
          countryCode: 'IL',
          ruleType: 'standard',
          rate: 0.18,
          label: 'Reviewed action VAT',
          isActive: true,
          isDefault: false,
        },
      });
      await prisma.crmCompany.update({ where: { id: f.company.id }, data: { countryCode: 'IL', vatRuleId: vat.id } });
      await prisma.catalogProduct.update({ where: { id: f.product.id }, data: { costPrice: 80, costCurrencyCode: 'EUR' } });
      const owner = await prisma.authUser.create({
        data: {
          tenantId,
          login: `quotation-owner-${randomUUID()}`,
          displayName: 'Native quotation recipient',
          rolesJson: [role],
        },
      });
      const rfq = linked
        ? await prisma.salesRfq.create({
            data: {
              tenantId,
              rfqNo: `LINK-${randomUUID()}`,
              status: 'sourcing',
              requesterCompanyId: f.company.id,
              requesterCompanyName: f.company.displayName,
              responsibleUserName: actor.displayName,
              receivedAt: new Date(),
              linkedQuotationsJson: [],
              timelineJson: [],
            },
          })
        : null;
      return { owner, rfq, vat };
    });
    const command: Extract<ExtractionActionPrepare, { kind: 'quotation.create' }> = {
      ...f.command,
      kind: 'quotation.create',
      operatorInput: {
        responsibleUserId: native.owner.id,
        currencyCode: 'EUR',
        validUntil: '2030-12-31',
        incoterm: 'EXW',
        paymentTerms: 'Net 30',
        notes: 'Explicit reviewed draft',
        linkedRfqId: native.rfq?.id ?? null,
        sellingPrices: f.command.items.map((item) => ({
          originalItemId: item.originalItemId,
          unitPrice: '100.25',
          reason: 'Explicit customer selling price',
        })),
      },
    };
    return { ...f, ...native, quotationCommand: command };
  }
  const quotationCount = () => run(() => prisma.salesQuotation.count({ where: { tenantId } }));
  const quotationWorkspace = (id: string, service = quotations) =>
    run(() => service.getQuotationWorkspace(id, actor));

  describe('quotation create and add', () => {
    it('create keeps exact reviewed mentions, explicit prices, native VAT and approval, and the mandatory handoff with a linked RFQ', async () => {
      const f = await quotationFixture(false, true), before = await businessCounts();
      const p: any = await prepare(f, f.quotationCommand);
      expect(p.prepared.effects.pricing).toMatchObject({
        subtotal: 'EUR 501.26',
        vatAmount: 'EUR 90.23',
        grandTotal: 'EUR 591.49',
        approvalRequired: false,
      });
      const durable: any = await lookup(f, { operationId: f.quotationCommand.operationId });
      expect(durable.preparedHash).toBe(p.preparedHash);
      expect(durable.prepared.effects.pricing).toEqual(p.prepared.effects.pricing);
      expect(await businessCounts()).toEqual(before);
      const applied: any = await confirm(f, confirmCommand(p));
      expect(await lookup(f, { operationId: f.quotationCommand.operationId })).toMatchObject({
        status: 'applied',
        receipt: applied.receipt,
      });
      const workspace = await quotationWorkspace(applied.receipt.canonical.id);
      const lines = workspace.currentRevision.lines;
      expect(lines).toHaveLength(2);
      expect(lines.map((line) => line.id)).toEqual(applied.receipt.lineIds);
      expect(new Set(applied.receipt.lineIds).size).toBe(2);
      expect(
        lines.every(
          (line) =>
            line.productId === f.product.id &&
            line.unitPrice === 'EUR 100.25' &&
            line.overrideReason === 'Explicit customer selling price',
        ),
      ).toBe(true);
      expect(workspace.quotation).toMatchObject({ status: 'draft', linkedRfqId: f.rfq!.id, approvalRequired: false });
      expect(
        await run(() =>
          prisma.handoff.count({
            where: { tenantId, entityId: workspace.quotation.id, toUserId: f.owner.id, status: 'pending' },
          }),
        ),
      ).toBe(1);
      expect(
        await run(() => prisma.authAuditEvent.findFirstOrThrow({ where: { tenantId, id: applied.receipt.auditEventId } })),
      ).toMatchObject({ action: 'quotation.created' });
      const rfq = await run(() => prisma.salesRfq.findFirstOrThrow({ where: { tenantId, id: f.rfq!.id } }));
      expect(rfq.status).toBe('sourcing');
      expect(rfq.linkedQuotationsJson).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: workspace.quotation.id })]),
      );
    });

    it.each(['cost', 'vat', 'margin', 'rfq', 'permission'] as const)(
      'a changed %s basis or authority blocks confirmation without a native effect',
      async (change) => {
        const f = await quotationFixture(false, true), p: any = await prepare(f, f.quotationCommand);
        const before = await quotationCount();
        const margin = { tenantId_key: { tenantId, key: 'min_margin_pct' } };
        await run(async () => {
          if (change === 'cost')
            await prisma.catalogProduct.update({ where: { id: f.product.id }, data: { costPrice: 81 } });
          if (change === 'vat') await prisma.vatRule.update({ where: { id: f.vat.id }, data: { rate: 0.19 } });
          if (change === 'margin')
            await prisma.systemSettings.upsert({
              where: margin,
              create: { tenantId, key: 'min_margin_pct', value: '30' },
              update: { value: '30' },
            });
          if (change === 'rfq') await prisma.salesRfq.update({ where: { id: f.rfq!.id }, data: { status: 'closed' } });
          if (change === 'permission') await dropPermission('quotation.manage');
        });
        try {
          await expect(confirm(f, confirmCommand(p))).rejects.toMatchObject({
            status: change === 'permission' ? 403 : 409,
          });
          expect(await quotationCount()).toBe(before);
          await expectUnapplied(p.actionId);
        } finally {
          if (change === 'margin')
            await run(() => prisma.systemSettings.update({ where: margin, data: { value: '10' } }));
        }
      },
    );

    it.each(['write', 'link', 'handoff', 'audit'] as const)(
      'a native %s failure rolls quotation, RFQ link and receipt back together',
      async (failure) => {
        const f = await quotationFixture(false, true), p: any = await prepare(f, f.quotationCommand);
        const count = await quotationCount();
        const before = await businessCounts();
        let service = actions;
        if (failure === 'write') {
          const refuse: Hook = async () => {
            throw new Error('native write failure');
          };
          service = hookedService({ salesQuotation: { create: refuse, updateMany: refuse } });
        }
        if (failure === 'handoff')
          jest.spyOn(HandoffsService.prototype, 'createHandoff').mockRejectedValueOnce(new Error('handoff failure'));
        if (failure === 'link')
          jest.spyOn(rfqs, 'persistManualQuotationLinkTx').mockRejectedValueOnce(new Error('native link failure'));
        if (failure === 'audit')
          jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('audit failure'));
        await expect(confirm(f, confirmCommand(p), actor, service)).rejects.toThrow();
        jest.restoreAllMocks();
        expect(await quotationCount()).toBe(count);
        expect(await businessCounts()).toEqual(before);
        expect(await run(() => prisma.salesRfq.findFirstOrThrow({ where: { tenantId, id: f.rfq!.id } }))).toMatchObject({
          linkedQuotationsJson: [],
        });
        await expectUnapplied(p.actionId);
      },
    );

    it('a late source failure after the durable receipt rolls all native writes back', async () => {
      const f = await quotationFixture(true, true),
        p: any = await prepare(f, f.quotationCommand),
        before = await businessCounts();
      const count = await quotationCount();
      let receiptSeen = false;
      const faulty = hookedService({
        emailExtractionAction: {
          update: async ({ db, original }, ...args) => {
            const result = await original(...args);
            receiptSeen = true;
            expect(await db.salesQuotation.count({ where: { tenantId, id: result.receiptJson.canonical.id } })).toBe(1);
            fs.writeFileSync(f.file!, Buffer.from('late quotation source change'));
            return result;
          },
        },
      });
      try {
        await expect(confirm(f, confirmCommand(p), actor, faulty)).rejects.toThrow();
      } finally {
        fs.writeFileSync(f.file!, f.bytes);
      }
      expect(receiptSeen).toBe(true);
      expect(await quotationCount()).toBe(count);
      expect(await businessCounts()).toEqual(before);
    });

    it('a lost publication recovers by exact replay across a restart, keeping IDs and newer edits with no second handoff', async () => {
      const f = await quotationFixture(), p: any = await prepare(f, f.quotationCommand), operation = confirmCommand(p);
      jest.spyOn(quotations, 'publishCommittedQuotation').mockImplementationOnce(() => {
        throw new Error('Lost native publication');
      });
      await expect(confirm(f, operation)).rejects.toMatchObject({ response: { acknowledgement: 'unknown' } });
      const receipt = (await actionRow(p.actionId)).receiptJson as any;
      // Ordinary reads recover the committed document before publication/replay.
      expect((await quotationWorkspace(receipt.canonical.id)).currentRevision.lines.map((line) => line.id)).toEqual(
        receipt.lineIds,
      );
      await run(() =>
        prisma.salesQuotation.update({ where: { id: receipt.canonical.id }, data: { notes: 'Newer ordinary edit' } }),
      );
      const before = await businessCounts(),
        restartedRfqs = makeRfqs(),
        restartedQuotations = makeQuotations(restartedRfqs);
      const restarted = actionsService({ rfqs: restartedRfqs, quotations: restartedQuotations });
      expect(await confirm(f, operation, actor, restarted)).toMatchObject({ receipt });
      expect((await quotationWorkspace(receipt.canonical.id, restartedQuotations)).quotation.notes).toBe(
        'Newer ordinary edit',
      );
      await moveJob(f, 'failed');
      expect(await confirm(f, operation, actor, restarted)).toMatchObject({ receipt });
      expect(await businessCounts()).toEqual(before);
      expect(await run(() => prisma.handoff.count({ where: { tenantId, entityId: receipt.canonical.id } }))).toBe(1);
    });

    it('parallel exact reviewed-set confirmations recover the first receipt and a partial overlap conflicts', async () => {
      const f = await quotationFixture(),
        a: any = await prepare(f, f.quotationCommand),
        b: any = await prepare(f, { ...f.quotationCommand, operationId: randomUUID() }),
        partial: any = await prepare(f, {
          ...f.quotationCommand,
          operationId: randomUUID(),
          items: [f.command.items[0]],
          operatorInput: {
            ...f.quotationCommand.operatorInput,
            sellingPrices: [f.quotationCommand.operatorInput.sellingPrices[0]],
          },
        });
      const before = await quotationCount();
      const [left, right]: any[] = await Promise.all([confirm(f, confirmCommand(a)), confirm(f, confirmCommand(b))]);
      expect(left.receipt).toEqual(right.receipt);
      expect(await quotationCount()).toBe(before + 1);
      await expect(confirm(f, confirmCommand(partial))).rejects.toMatchObject(CONSUMED);
    });

    it('add binds the exact native revision, keeps mixed layout and consumes append anchors independently from create', async () => {
      const f = await quotationFixture(),
        prepared: any = await prepare(f, f.quotationCommand),
        created: any = await confirm(f, confirmCommand(prepared));
      const id = created.receipt.canonical.id;
      const revision = (await quotationWorkspace(id)).currentRevision;
      revision.layoutRows = [
        { id: 'keep-section', type: 'section', text: 'Keep exact section' },
        ...revision.lines.map((line) => ({ type: 'product' as const, lineId: line.id })),
        { id: 'keep-note', type: 'note', text: 'Keep exact note' },
      ];
      await run(() =>
        prisma.salesQuotation.update({
          where: { id },
          data: { revisionsJson: [revision] as unknown as Prisma.InputJsonValue },
        }),
      );
      const current = await quotationWorkspace(id);
      const command: Extract<ExtractionActionPrepare, { kind: 'quotation.add' }> = {
        ...f.command,
        kind: 'quotation.add',
        operationId: randomUUID(),
        target: {
          id,
          revisionId: current.currentRevision.revisionId,
          revisionNo: current.currentRevision.revisionNo,
          baseSnapshotHash: current.currentRevisionSnapshotHash,
        },
        operatorInput: { currencyCode: 'EUR', sellingPrices: f.quotationCommand.operatorInput.sellingPrices },
      };
      const a: any = await prepare(f, command), b: any = await prepare(f, { ...command, operationId: randomUUID() });
      const applied: any = await confirm(f, confirmCommand(a));
      expect(applied.receipt.addedLineIds).toHaveLength(2);
      expect(applied.receipt.lineIds.slice(0, 2)).toEqual(created.receipt.lineIds);
      const after = await quotationWorkspace(id);
      expect(after.currentRevision.lines.slice(0, 2)).toEqual(current.currentRevision.lines);
      expect(after.currentRevision.layoutRows!.slice(0, 4)).toEqual(current.currentRevision.layoutRows);
      expect(await confirm(f, confirmCommand(b))).toMatchObject({ receipt: applied.receipt });
      expect((await quotationWorkspace(id)).currentRevision.lines).toHaveLength(4);
      await expect(prepare(f, { ...command, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });
    });

    it('a receipt failure after the native write rolls back quotation, handoff, audit and consumption', async () => {
      const f = await quotationFixture(),
        p: any = await prepare(f, f.quotationCommand),
        before = await businessCounts();
      const count = await quotationCount();
      let nativeSeen = false;
      const faulty = hookedService({
        emailExtractionAction: {
          update: async ({ db }) => {
            nativeSeen = (await db.salesQuotation.count({ where: { tenantId } })) === count + 1;
            throw new Error('Synthetic receipt persistence failure');
          },
        },
      });
      await expect(confirm(f, confirmCommand(p), actor, faulty)).rejects.toThrow();
      expect(nativeSeen).toBe(true);
      expect(await quotationCount()).toBe(count);
      expect(await businessCounts()).toEqual(before);
      await expectUnapplied(p.actionId);
    });
  });

  async function salesOrderFixture(withAttachment = false) {
    const f = await fixture(false, withAttachment);
    const salesOrderCommand: Extract<ExtractionActionPrepare, { kind: 'sales_order.create' }> = {
      ...f.command,
      kind: 'sales_order.create',
      operatorInput: {
        responsibleUserId: actor.id,
        currencyCode: 'EUR',
        sourceType: 'contract',
        sourceReference: `SO-${randomUUID()}`,
        sourceIssuedAt: '2026-10-23',
        promisedDate: '2026-11-01',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        notes: 'Reviewed draft',
        approvalContext: { decision: 'approved', reason: 'Initial customer commitment A' },
        sellingPrices: f.command.items.map((item) => ({
          originalItemId: item.originalItemId,
          unitPrice: '100.25',
          reason: 'Customer selling price',
        })),
      },
    };
    return { ...f, salesOrderCommand };
  }
  async function appendSalesOrderCommand(f: Awaited<ReturnType<typeof salesOrderFixture>>, id: string) {
    const workspace = await orderWorkspace(id);
    return {
      ...f.command,
      kind: 'sales_order.add' as const,
      operationId: randomUUID(),
      target: workspace.order.reviewedAppendTarget!,
      operatorInput: {
        currencyCode: 'EUR',
        sellingPrices: f.salesOrderCommand.operatorInput.sellingPrices,
        approvalContext: { decision: 'not_required' as const, reason: 'Separate delta decision B' },
      },
    };
  }
  const orderWorkspace = (id: string, service = salesOrders) => run(() => service.getSalesOrderWorkspace(id));
  const soEffects = () =>
    run(async () => ({
      orders: await prisma.salesOrder.count({ where: { tenantId } }),
      nativeOperations: await prisma.salesOrderDirectOperation.count({ where: { tenantId } }),
      demands: await prisma.procDemandGroup.count({ where: { tenantId } }),
      balances: await prisma.finBalanceEntry.count({ where: { tenantId } }),
      shipments: await prisma.logShipment.count({ where: { tenantId } }),
    }));

  describe('sales order create and add', () => {
    it('create and exact replay keep native IDs and scopes without operational effects', async () => {
      const f = await salesOrderFixture(), before = await soEffects();
      const p: any = await prepare(f, f.salesOrderCommand), operation = confirmCommand(p);
      expect(await soEffects()).toEqual(before);
      const result: any = await confirm(f, operation);
      expect(await confirm(f, operation)).toMatchObject({ receipt: result.receipt });
      const workspace = await orderWorkspace(result.receipt.canonical.id);
      expect(workspace.order.status).toBe('draft');
      expect(workspace.lines.map((line) => line.id)).toEqual(result.receipt.lineIds);
      expect(workspace.lines.every((line) => line.productId === f.product.id && line.unitPrice === 'EUR 100.25')).toBe(
        true,
      );
      expect(workspace.order.commitmentSnapshot?.authorizationScopes).toEqual(result.receipt.authorizationScopes);
      expect(result.receipt.authorizationScopes).toEqual([
        expect.objectContaining({
          kind: 'initial',
          actorUserId: actor.id,
          reason: 'Initial customer commitment A',
          lineIds: result.receipt.lineIds,
        }),
      ]);
      expect(await soEffects()).toEqual({
        ...before,
        orders: before.orders + 1,
        nativeOperations: before.nativeOperations + 1,
      });
    });

    it('add keeps initial approval and lines; a concurrent exact set returns one delta receipt that real confirmation covers', async () => {
      const f = await salesOrderFixture(), p: any = await prepare(f, f.salesOrderCommand);
      const created: any = await confirm(f, confirmCommand(p)), id = created.receipt.canonical.id;
      const original = await orderWorkspace(id);
      const actorB = await addOperator(f, 'Delta approver B');
      const input = await appendSalesOrderCommand(f, id),
        a: any = await prepare(f, input, actorB),
        b: any = await prepare(f, { ...input, operationId: randomUUID() }, actorB);
      const outcomes: any[] = await Promise.all([
        confirm(f, confirmCommand(a), actorB),
        confirm(f, confirmCommand(b), actorB),
      ]);
      expect(outcomes[0]!.receipt).toEqual(outcomes[1]!.receipt);
      const after = await orderWorkspace(id);
      expect(after.lines.slice(0, original.lines.length)).toEqual(original.lines);
      expect(after.lines).toHaveLength(original.lines.length * 2);
      expect(after.order.approvalContext?.reason).toBe('Initial customer commitment A');
      expect(after.order.commitmentSnapshot?.authorizationScopes).toEqual([
        original.order.commitmentSnapshot!.authorizationScopes![0],
        expect.objectContaining({
          kind: 'append',
          actorUserId: actorB.id,
          decision: 'not_required',
          reason: 'Separate delta decision B',
        }),
      ]);
      await expect(prepare(f, { ...input, operationId: randomUUID() })).rejects.toMatchObject({ status: 409 });

      // A line changed behind the approved scopes must block the real native confirmation.
      const stored = await run(() => prisma.salesOrder.findUniqueOrThrow({ where: { id } }));
      const lines = stored.linesJson as any[];
      const tampered = [{ ...lines[0], quantity: Number(lines[0]!.quantity) + 1 }, ...lines.slice(1)];
      await run(() => prisma.salesOrder.update({ where: { id }, data: { linesJson: tampered } }));
      const effectsBeforeTamperedConfirm = await soEffects();
      await expect(run(() => salesOrders.confirmOrder(id, actor))).rejects.toThrow('approval');
      expect(await soEffects()).toEqual(effectsBeforeTamperedConfirm);
      await run(() => prisma.salesOrder.update({ where: { id }, data: { linesJson: lines } }));

      // The real native confirmation, not only a scope check, must cover both actors' lines.
      const confirmed = await run(() => salesOrders.confirmOrder(id, actor));
      expect(confirmed.order.status).toBe('confirmed');
      expect(confirmed.order.commitmentSnapshot?.authorizationScopes).toEqual(outcomes[0]!.receipt.authorizationScopes);
      const demand = await run(() =>
        prisma.procDemandGroup.findUniqueOrThrow({ where: { sourceSalesOrderId: id }, include: { items: true } }),
      );
      expect(demand.items.map((item) => item.sourceId).sort()).toEqual(confirmed.lines.map((line) => line.id).sort());
      const balance = await run(() => prisma.finBalanceEntry.findUniqueOrThrow({ where: { sourceSalesOrderId: id } }));
      expect(Number(balance.originalAmount)).toBe(Number(confirmed.order.totalAmount.split(' ')[1]));
    });

    it('a lost publication is visible in ordinary reads and after restart; the old receipt survives a generation change', async () => {
      const f = await salesOrderFixture(),
        p: any = await prepare(f, f.salesOrderCommand),
        operation = confirmCommand(p);
      jest.spyOn(salesOrders, 'publishCommittedReviewedSalesOrder').mockImplementationOnce(() => {
        throw new Error('Lost publication');
      });
      await expect(confirm(f, operation)).rejects.toMatchObject({ response: { acknowledgement: 'unknown' } });
      const receipt: any = (await actionRow(p.actionId)).receiptJson;
      expect((await orderWorkspace(receipt.canonical.id)).lines.map((line) => line.id)).toEqual(receipt.lineIds);
      const restartedOrders = makeSalesOrders();
      const restarted = actionsService({ salesOrders: restartedOrders });
      expect((await orderWorkspace(receipt.canonical.id, restartedOrders)).lines.map((line) => line.id)).toEqual(
        receipt.lineIds,
      );
      await run(() =>
        prisma.emailExtractionJob.updateMany({
          where: { tenantId, id: f.job.id },
          data: { generation: 2, status: 'failed' },
        }),
      );
      expect(await confirm(f, operation, actor, restarted)).toMatchObject({ receipt });
    });

    it.each(['permission', 'target', 'customer', 'source'])(
      'a %s drift rejects add before any mutation',
      async (change) => {
        const f = await salesOrderFixture(),
          p: any = await prepare(f, f.salesOrderCommand),
          created: any = await confirm(f, confirmCommand(p));
        const input = await appendSalesOrderCommand(f, created.receipt.canonical.id), a: any = await prepare(f, input);
        await run(async () => {
          if (change === 'permission') await dropPermission('sales_order.manage');
          if (change === 'target')
            await prisma.salesOrder.update({ where: { id: input.target.id }, data: { promisedDate: '2027-01-01' } });
          if (change === 'customer')
            await prisma.crmCompany.update({ where: { id: f.company.id }, data: { isActive: false } });
          if (change === 'source')
            await prisma.emailExtractionJob.updateMany({ where: { tenantId, id: f.job.id }, data: { generation: 2 } });
        });
        const orderRow = () => run(() => prisma.salesOrder.findUniqueOrThrow({ where: { id: input.target.id } }));
        const before = await orderRow();
        await expect(confirm(f, confirmCommand(a))).rejects.toThrow();
        expect(await orderRow()).toEqual(before);
      },
    );

    it.each(['audit', 'receipt', 'bytes'])(
      'a %s failure rolls native order, operation, audit and receipt back together',
      async (failure) => {
        const f = await salesOrderFixture(failure === 'bytes'), p: any = await prepare(f, f.salesOrderCommand);
        const before = await soEffects(), business = await businessCounts();
        if (failure === 'audit')
          jest.spyOn(audit, 'recordEventDurably').mockRejectedValueOnce(new Error('Audit failure'));
        let nativeSeen = false;
        const faulty = hookedService({
          emailExtractionAction: {
            update: async ({ db, original }, ...args) => {
              nativeSeen = (await db.salesOrder.count({ where: { tenantId } })) === before.orders + 1;
              if (failure === 'receipt') throw new Error('Receipt failure');
              if (failure === 'bytes') fs.writeFileSync(f.file!, Buffer.from('changed after native write'));
              return original(...args);
            },
          },
        });
        await expect(confirm(f, confirmCommand(p), actor, faulty)).rejects.toThrow();
        if (failure !== 'audit') expect(nativeSeen).toBe(true);
        expect(await soEffects()).toEqual(before);
        expect(await businessCounts()).toEqual(business);
        await expectUnapplied(p.actionId);
      },
    );

    it('the migration keeps populated intents and retention retirement while rejecting malformed sales-order anchors', async () => {
      const f = await fixture(), p: any = await prepare(f);
      const allActions = () =>
        run(() => prisma.emailExtractionAction.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }));
      const before = await allActions();
      const sql = fs.readFileSync(
        path.resolve(process.cwd(), 'prisma/migrations/20261023040000_email_extraction_supplier_price_actions/migration.sql'),
        'utf8',
      );
      const functionStart = sql.indexOf('CREATE OR REPLACE FUNCTION');
      await run(() =>
        prisma.$transaction(async (tx) => {
          for (const statement of sql
            .slice(0, functionStart)
            .replace(/^\s*--.*$/gm, '')
            .split(';')
            .filter((s) => s.trim()))
            await tx.$executeRawUnsafe(statement);
          await tx.$executeRawUnsafe(sql.slice(functionStart));
        }),
      );
      expect(await allActions()).toEqual(before);
      const original = await run(() => prisma.emailExtractionAction.findUniqueOrThrow({ where: { id: p.actionId } }));
      const salesOrderCopy = (anchors: object[]) => ({
        ...original,
        id: randomUUID(),
        prepareOperationId: randomUUID(),
        kind: 'sales_order.create',
        consumptionAnchorsJson: anchors,
        preparedJson: original.preparedJson as Prisma.InputJsonValue,
        receiptJson: Prisma.DbNull,
      });
      const anchor = { reviewId: f.review.id, family: 'sales_order' };
      for (const anchors of [
        [{ ...anchor, originalItemId: randomUUID(), targetScope: 'new-document' }],
        [{ ...anchor, originalItemId: f.items[0]!.id, targetScope: 'new-canon' }],
      ])
        await expect(
          run(() => prisma.emailExtractionAction.create({ data: salesOrderCopy(anchors) as any })),
        ).rejects.toThrow();
      const expired = await run(() =>
        prisma.emailExtractionAction.create({
          data: {
            ...salesOrderCopy([{ ...anchor, originalItemId: f.items[0]!.id, targetScope: 'new-document' }]),
            createdAt: new Date('2020-01-01T00:00:00Z'),
            expiresAt: new Date('2020-01-01T00:15:00Z'),
          } as any,
        }),
      );
      const minimized = { preparedJson: { retention: 'retention-minimized/v1' } };
      await run(() => prisma.emailExtractionAction.update({ where: { id: expired.id }, data: minimized }));
      expect(await run(() => prisma.emailExtractionAction.findUniqueOrThrow({ where: { id: expired.id } }))).toEqual({
        ...expired,
        ...minimized,
      });
      await expect(
        run(() =>
          prisma.emailExtractionAction.update({
            where: { id: expired.id },
            data: { preparedJson: original.preparedJson as Prisma.InputJsonValue },
          }),
        ),
      ).rejects.toThrow('immutable');
      await expect(
        run(() => prisma.emailExtractionAction.update({ where: { id: original.id }, data: minimized })),
      ).rejects.toThrow('immutable');
    });
  });

  async function supplierPriceFixture() {
    const f = await fixture();
    const link = await run(async () => {
      await prisma.refCurrency.upsert({
        where: { code: 'EUR' },
        create: { code: 'EUR', name: 'Euro', symbol: '€' },
        update: {},
      });
      await prisma.crmCompanyRole.create({ data: { companyId: f.company.id, roleType: 'supplier' } });
      return prisma.catalogSupplierProductLink.create({
        data: {
          productId: f.product.id,
          supplierCompanyId: f.company.id,
          lastKnownPrice: '9.123456',
          lastPriceCurrencyCode: 'EUR',
          notes: 'Preserve me',
          supplierProductCode: 'KEEP',
          moq: 4,
        },
      });
    });
    const review = await acceptItem(f, f.items[0]!.id, 1, f.review.revision, {
      facts: { quantity: null, unit: null, unitPrice: '12.123456', currencyCode: 'EUR' },
      reason: 'Supplier purchase price confirmed',
    });
    const command: ExtractionActionPrepare = {
      ...f.command,
      kind: 'supplier_price.update',
      operationId: randomUUID(),
      expectedReviewRevision: review.revision,
      items: [{ originalItemId: f.items[0]!.id, expectedRevision: 2 }],
      target: { id: link.id, updatedAt: link.updatedAt.toISOString(), lastKnownPrice: '9.123456', currencyCode: 'EUR' },
      operatorInput: { priceRole: 'supplier_purchase', reason: 'Reviewed supplier price only' },
    };
    return { ...f, command, link };
  }
  const supplierBusinessCounts = () =>
    run(async () => ({
      offers: await prisma.procSupplierOffer.count({ where: { tenantId } }),
      inquiries: await prisma.procSupplierInquiry.count({ where: { tenantId } }),
      orders: await prisma.procPurchaseOrder.count({ where: { tenantId } }),
      product: await prisma.catalogProduct.findMany({ where: { tenantId }, orderBy: { id: 'asc' } }),
    }));
  const supplierLink = (id: string) => run(() => prisma.catalogSupplierProductLink.findUnique({ where: { id } }));

  describe('supplier price update', () => {
    it('applies one exact price without quantity, UOM or business effects and recovers a lost acknowledgement', async () => {
      const f = await supplierPriceFixture(), before = await supplierBusinessCounts();
      const p: any = await prepare(f), operation = confirmCommand(p);
      const publication = jest.spyOn(products, 'publishCommittedProduct').mockImplementationOnce(() => {
        throw new Error('Synthetic lost publication');
      });
      await expect(confirm(f, operation)).rejects.toMatchObject({ response: { acknowledgement: 'unknown' } });
      publication.mockRestore();
      const applied: any = await confirm(f, operation);
      expect(applied).toMatchObject({
        status: 'applied',
        receipt: {
          canonical: { entityType: 'supplier_product_link', id: f.link.id },
          before: { price: '9.123456', currencyCode: 'EUR' },
          after: { price: '12.123456', currencyCode: 'EUR' },
        },
      });
      expect(await confirm(f, operation)).toEqual(applied);
      expect(await lookup(f, { operationId: operation.operationId })).toEqual(applied);
      expect(await supplierBusinessCounts()).toEqual(before);
      const saved = (await supplierLink(f.link.id))!;
      expect({ ...saved, lastKnownPrice: f.link.lastKnownPrice, updatedAt: f.link.updatedAt }).toEqual(f.link);
      expect(saved.lastKnownPrice?.toString()).toBe('12.123456');
      expect(
        await run(() =>
          prisma.authAuditEvent.count({
            where: { tenantId, action: 'supplier_link.price_updated', entityId: f.link.id },
          }),
        ),
      ).toBe(1);
    });

    it.each(['prepare', 'confirm'] as const)(
      'refuses a source owned by the supplier response workflow at %s',
      async (phase) => {
        const f = await supplierPriceFixture(), p: any = phase === 'confirm' ? await prepare(f) : null;
        await run(() =>
          prisma.salesIntakeThread.update({
            where: { id: f.thread.id },
            data: { linkedEntityType: 'supplier_inquiry', linkedEntityId: randomUUID() },
          }),
        );
        await expect(phase === 'confirm' ? confirm(f, confirmCommand(p)) : prepare(f)).rejects.toMatchObject({
          status: 400,
          response: {
            code: 'EMAIL_ACTION_INELIGIBLE',
            issues: [{ field: 'source', code: 'SUPPLIER_RESPONSE_WORKFLOW_REQUIRED' }],
          },
        });
        expect(await supplierLink(f.link.id)).toEqual(f.link);
      },
    );

    it('withholds the receipt and denies new writes after supplier pricing permission is revoked', async () => {
      const f = await supplierPriceFixture(), p: any = await prepare(f);
      await dropPermission('pricing.supplier_terms.read');
      await expect(confirm(f, confirmCommand(p))).rejects.toMatchObject({
        status: 403,
        response: { code: 'MISSING_PERMISSION', missingPermissions: ['pricing.supplier_terms.read'] },
      });
      expect(await lookup(f)).toMatchObject({ status: 'withheld' });
      expect(await supplierLink(f.link.id)).toEqual(f.link);
    });

    it('rejects when the ordinary link was edited after prepare, and keeps the winning price', async () => {
      const f = await supplierPriceFixture(), p: any = await prepare(f);
      await run(() =>
        products.updateSupplierLink(
          f.product.id,
          f.company.id,
          {
            supplierCompanyId: f.company.id,
            supplierProductCode: 'NEW',
            moq: 8,
            qtyMultiple: 1,
            leadTimeDays: 5,
            preferred: false,
            lastKnownPrice: 'EUR 13.123456',
          },
          actor,
        ),
      );
      await expect(confirm(f, confirmCommand(p))).rejects.toMatchObject({
        status: 409,
        message: 'Supplier product link changed',
      });
      const saved = (await supplierLink(f.link.id))!;
      expect(saved.lastKnownPrice?.toString()).toBe('13.123456');
      expect(saved.notes).toBe('Preserve me');
      await expectUnapplied(p.actionId);
    });

    it('rolls native price and audit back when the durable receipt cannot be saved', async () => {
      const f = await supplierPriceFixture(), p: any = await prepare(f);
      const before = await run(() => prisma.authAuditEvent.count({ where: { tenantId } }));
      let nativeSeen = false;
      const faulty = hookedService({
        emailExtractionAction: {
          update: async ({ db }) => {
            const saved = await db.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } });
            expect(saved.lastKnownPrice?.toString()).toBe('12.123456');
            expect(
              await db.authAuditEvent.count({
                where: { tenantId, action: 'supplier_link.price_updated', entityId: f.link.id },
              }),
            ).toBe(1);
            nativeSeen = true;
            throw new Error('Synthetic receipt save failed');
          },
        },
      });
      await expect(confirm(f, confirmCommand(p), actor, faulty)).rejects.toMatchObject({
        status: 503,
        response: { code: 'EMAIL_ACTION_PERSISTENCE_UNAVAILABLE', acknowledgement: 'unknown' },
      });
      expect(nativeSeen).toBe(true);
      expect(await supplierLink(f.link.id)).toEqual(f.link);
      expect(await run(() => prisma.authAuditEvent.count({ where: { tenantId } }))).toBe(before);
      await expectUnapplied(p.actionId);
    });
  });
});
