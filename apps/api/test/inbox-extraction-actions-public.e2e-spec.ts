import { inboxExtractionActionResponseSchema, inboxExtractionActionErrorSchema } from '../src/auth/inbox-extraction-actions-api-contract';
import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DeploymentProfileService } from '../src/common/deployment-profile.service';
import { AuthGuard } from '../src/auth/auth.guard';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import { AuthService } from '../src/auth/auth.service';
import { signToken } from '../src/auth/auth.token';
import { PublicInboxController } from '../src/public-api/public-inbox.controller';
import { AuthController } from '../src/auth/auth.controller';
import { ClaimCodeService } from '../src/auth/claim-code.service';
import { TurnstileService } from '../src/security/turnstile.service';
import { InboxService } from '../src/inbox/inbox.service';
import { InboxOutcomeService } from '../src/inbox/inbox-outcome.service';
import { InboxExtractionService } from '../src/inbox/inbox-extraction.service';
import { spawn } from 'node:child_process';
import { hashMcpOAuthSecret, mcpResourceUrl } from '../src/auth/mcp-oauth.constants';
import { parseExtractionActionPrepare } from '../src/inbox/extraction/inbox-extraction-actions.contract';
import { RetentionPrivatePayloadsService } from '../src/retention-policy/retention-private-payloads.service';
import { RETENTION_POLICY_VERSION } from '../src/retention-policy/retention-category-policy';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser, PermissionCode } from '../src/auth/auth.types';
import { PrismaService } from '../src/database/prisma.service';
import { TenantContextService } from '../src/common/tenant-context.service';
import { RequestContextService } from '../src/common/request-context.service';
import { AuditService } from '../src/users/audit.service';
import { AttachmentsService } from '../src/attachments/attachments.service';
import { EmailConnectorAccessService } from '../src/email/email-connector-access.service';
import { EmailExtractionSettingsService } from '../src/settings/email-extraction-settings.service';
import { InboxExtractionSourceService } from '../src/inbox/extraction/inbox-extraction-source.service';
import { InboxExtractionReviewService } from '../src/inbox/inbox-extraction-review.service';
import { InboxExtractionActionsService } from '../src/inbox/inbox-extraction-actions.service';
import { ProductsService } from '../src/products/products.service';
import { CompaniesService } from '../src/companies/companies.service';
import { RfqsService } from '../src/rfqs/rfqs.service';
import { SalesOrdersService } from '../src/sales-orders/sales-orders.service';
import { QuotationsService } from '../src/quotations/quotations.service';
import { PricingService } from '../src/pricing/pricing.service';
import { CurrenciesService } from '../src/currencies/currencies.service';
import { CaptureService } from '../src/capture/capture.service';
import { HandoffsService } from '../src/handoffs/handoffs.service';
import type { ReviewedRfqIntakeCommand } from '../src/rfqs/rfqs.types';
import {
  buildExtractionReviewBaseline,
  canonicalReviewJson,
} from '../src/inbox/extraction/inbox-extraction-review-snapshot';
import { senderMetadataHash } from '../src/inbox/extraction/inbox-candidates-receipt';
import type { ExtractionActionPrepare } from '../src/inbox/extraction/inbox-extraction-actions.contract';
import * as fs from 'node:fs';
import * as path from 'node:path';

jest.mock('../src/procurement/supplier-document-extraction.service', () => ({
  SupplierDocumentExtractionService: class {},
}));
jest.mock('../src/ai/ai-client.factory', () => ({ AiClientFactory: class {} }));
jest.mock('../src/inbox/inbox.service', () => ({ InboxService: class {} }));

const describePg =
  process.env.FEAT066_INBOX_EXTRACTION_ACTIONS_PUBLIC_E2E === 'true'
    ? describe
    : describe.skip;
const digest = (value: unknown) =>
  createHash('sha256')
    .update(canonicalReviewJson(JSON.parse(JSON.stringify(value))))
    .digest('hex');
jest.setTimeout(120_000);

const mcpScript = `
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRemoteMcpApp } from './src/http.ts';
let raw = ''; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw), nativeFetch = globalThis.fetch;
let writes = 0;
globalThis.fetch = async (url, init) => {
  const writing = String(url).startsWith(input.baseUrl + '/api/v1/') && init?.method === 'POST';
  if (writing) writes++;
  const response = await nativeFetch(url, init);
  if (writing && input.loseAcknowledgement) { await response.arrayBuffer(); throw new TypeError('Synthetic lost acknowledgement after native response'); }
  return response;
};
// Native HTTP transport, native registry and default OAuth validation against /auth/me.
const app = createRemoteMcpApp({ apiBaseUrl: input.baseUrl, resourceUrl: 'http://127.0.0.1/mcp' });
const listener = app.listen(0, '127.0.0.1');
await new Promise(resolve => listener.once('listening', resolve));
const caller = new Client({ name: 'u8-native', version: '1' });
try {
  await caller.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:' + listener.address().port + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + input.token } } }));
  const result = await caller.callTool({ name: input.name, arguments: input.arguments });
  process.stdout.write(JSON.stringify({ result, writes }));
} finally { await caller.close(); await new Promise(resolve => listener.close(resolve)); }
`;

describePg('FEAT-066 public actions actual credentials and SDK StreamableHTTP and PostgreSQL', () => {
  const tenantId = randomUUID(),
    otherTenant = randomUUID(),
    role = `actions-${randomUUID()}`;
  const permissions: PermissionCode[] = [
    'inbox.read',
    'inbox.write',
    'products.read',
    'companies.read',
    'rfq.read',
    'rfq.write',
    'products.write',
    'companies.write',
    'sales_order.read', 'sales_order.manage', 'quotation.read', 'quotation.manage', 'pricing.cost.read', 'pricing.margin.read', 'pricing.supplier_terms.read',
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
  let products: ProductsService, companies: CompaniesService, audit: AuditService, rfqs: RfqsService, quotations: QuotationsService;
  let salesOrders: SalesOrdersService;
  let access: EmailConnectorAccessService;
  const uploadsRoot = path.resolve(process.cwd(), 'uploads');
  beforeAll(async () => {
    if (
      !process.env.DATABASE_URL ||
      process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL ||
      process.env.DATABASE_AUTO_CONNECT !== 'true'
    )
      throw new Error(
        'Actions PG requires explicit disposable DATABASE_URL=TEST_POSTGRES_URL and auto-connect',
      );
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
    const attachments = new AttachmentsService(
      prisma,
      audit,
      tenant,
      undefined,
      access,
    );
    source = new InboxExtractionSourceService(
      prisma,
      attachments,
      {} as never,
      access,
    );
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
    actions = new InboxExtractionActionsService(prisma, reviews, products, companies, audit, rfqs, quotations, salesOrders);
    fs.mkdirSync(uploadsRoot, { recursive: true });
    directory = fs.mkdtempSync(path.join(uploadsRoot, 'feat066-actions-'));
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (prisma)
      await run(() =>
        prisma.authRole.updateMany({
          where: { tenantId, code: role },
          data: { permissionsJson: permissions },
        }),
      );
  });
  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
    if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = oldSecret;
    if (
      directory &&
      path.resolve(directory).startsWith(uploadsRoot + path.sep) &&
      path.basename(directory).startsWith('feat066-actions-')
    )
      fs.rmSync(directory, { recursive: true, force: true });
  });

  function makeRfqs(capabilityAccess = access) {
    const inbox = {
      requireThreadCapabilities: (id: string, who: AuthUser, caps: any) => capabilityAccess.requireThreadCapabilities(who, id, caps),
      getThreadRecordInternal: async (id: string) => {
        const saved = await prisma.salesIntakeThread.findFirstOrThrow({ where: { tenantId, id }, include: { messages: true } });
        return { ...saved, thread: { ...saved, receivedAt: saved.receivedAt.toISOString() }, messages: saved.messages };
      },
      invalidateCommittedThreadCache: jest.fn(),
      convertToRfq: jest.fn(async () => { throw new Error('Postcommit thread rewrite is forbidden'); }),
    };
    return new RfqsService(inbox as never, prisma, audit, {} as never, tenant,
      new HandoffsService(prisma, tenant, audit), new CaptureService(prisma, tenant, {} as never), capabilityAccess);
  }

  function makeQuotations(nativeRfqs = rfqs) {
    return new QuotationsService(nativeRfqs, prisma, {} as never, audit,
      new PricingService(prisma, audit, { get: () => '10' } as never, tenant), {} as never, tenant,
      new HandoffsService(prisma, tenant, audit), new CurrenciesService(prisma, audit, tenant), {} as never);
  }

  function makeSalesOrders() {
    return new SalesOrdersService(prisma, quotations, audit,
      { refreshOrderMargins: jest.fn() } as never, {} as never, tenant,
      {} as never, new HandoffsService(prisma, tenant, audit));
  }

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
        data: {
          tenantId,
          connectorId: connector.id,
          userId: actor.id,
          canRead: true,
          canManage: true,
        },
      });
      const company = await prisma.crmCompany.create({
        data: {
          tenantId,
          legalName: 'Synthetic customer',
          displayName: 'Synthetic customer',
        },
      });
      const product = await prisma.catalogProduct.create({
        data: {
          tenantId,
          defaultName: 'Synthetic product',
          baseUomCode: 'pcs',
          isActive: true,
        },
      });
      const thread = await prisma.salesIntakeThread.create({
        data: {
          tenantId,
          sourceType: 'email',
          ownerUserId: actor.id,
          status: 'new',
          subject: 'Reviewed SKU',
        },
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
            emailAttachmentDeclaredTotalSize: withAttachment
              ? BigInt(bytes.length)
              : 0n,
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
            data: {
              processingLeaseToken: token,
              processingLeaseUntil: new Date(Date.now() + 60000),
            },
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
      const task = await prisma.$transaction(async tx => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId}, 0::bigint))`);
        const last = await tx.task.findFirst({ where: { tenantId }, orderBy: { taskSeq: 'desc' }, select: { taskSeq: true } });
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
      await prisma.salesIntakeThread.updateMany({ where: { tenantId, id: thread.id },
        data: { linkedEntityType: 'task', linkedEntityId: task.id } });
      const snapshot = await source.captureSnapshot(
        thread.id,
        message.id,
        actor,
      );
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
          sourceSnapshotJson: legacy
            ? Prisma.DbNull
            : (receipt as Prisma.InputJsonObject),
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
                  matching: {
                    schemaVersion: 1,
                    outcome: 'unknown',
                    reason: 'policy_unavailable',
                  },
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
      if (!legacy)
        await prisma.emailExtractionReview.create({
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
      for (const item of saved.items) {
        const state = await reviews.getReview(thread.id, message.id, actor);
        await reviews.updateReview(thread.id, message.id, actor, {
          operationId: randomUUID(),
          expectedGeneration: 1,
          expectedSourceHash: snapshot.sourceHash,
          expectedRevision: state.revision,
          command: 'item',
          itemId: item.id,
          expectedItemRevision: 0,
          action: 'accept',
          productChoice: {
            kind: 'catalog',
            productId: product.id,
            selection: 'manual',
          },
        });
      }
      const current = await reviews.getReview(thread.id, message.id, actor);
      await reviews.updateReview(thread.id, message.id, actor, {
        operationId: randomUUID(),
        expectedGeneration: 1,
        expectedSourceHash: snapshot.sourceHash,
        expectedRevision: current.revision,
        command: 'counterparty',
        expectedCounterpartyRevision: 0,
        expectedSenderHash: senderMetadataHash(message.senderText),
        choice: {
          kind: 'company',
          companyId: company.id,
          contactId: null,
          selection: 'manual',
        },
        reason: 'Operator selected customer',
      });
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
        items: saved.items.map((item) => ({
          originalItemId: item.id,
          expectedRevision: 1,
        })),
        kind: 'rfq.create',
        operatorInput: {
          responsibleUserId: actor.id,
          responsibleRoleCode: role,
          nextAction: 'Source reviewed SKU',
          sourceNotes: 'Explicit operator intake fields',
        },
      };
      return {
        thread,
        message,
        company,
        product,
        job,
        review,
        command,
        grant,
        receipt,
        items: saved.items,
        file,
        bytes,
      };
    });
  }
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  async function quotationFixture(withAttachment = false, linked = false) {
    const f = await fixture(false, withAttachment);
    const native = await run(async () => {
      await prisma.tenant.update({ where: { id: tenantId }, data: { country: 'IL' } });
      const vat = await prisma.vatRule.create({ data: { tenantId, countryCode: 'IL', ruleType: 'standard', rate: 0.18,
        label: 'Reviewed action VAT', isActive: true, isDefault: false } });
      await prisma.crmCompany.update({ where: { id: f.company.id }, data: { countryCode: 'IL', vatRuleId: vat.id } });
      await prisma.catalogProduct.update({ where: { id: f.product.id }, data: { costPrice: 80, costCurrencyCode: 'EUR' } });
      const owner = await prisma.authUser.create({ data: { tenantId, login: `quotation-owner-${randomUUID()}`, displayName: 'Native quotation recipient', rolesJson: [role] } });
      const rfq = linked ? await prisma.salesRfq.create({ data: { tenantId, rfqNo: `U4-LINK-${randomUUID()}`,
        status: 'sourcing', requesterCompanyId: f.company.id, requesterCompanyName: f.company.displayName,
        responsibleUserName: actor.displayName, receivedAt: new Date(), linkedQuotationsJson: [], timelineJson: [] } }) : null;
      return { owner, rfq, vat };
    });
    const command: Extract<ExtractionActionPrepare, { kind: 'quotation.create' }> = { ...f.command, kind: 'quotation.create', operatorInput: {
      responsibleUserId: native.owner.id, currencyCode: 'EUR', validUntil: '2030-12-31', incoterm: 'EXW', paymentTerms: 'Net 30',
      notes: 'Explicit reviewed draft', linkedRfqId: native.rfq?.id ?? null,
      sellingPrices: f.command.items.map(item => ({ originalItemId: item.originalItemId, unitPrice: '100.25', reason: 'Explicit customer selling price' })),
    } };
    return { ...f, ...native, quotationCommand: command };
  }

  const productFields = () => ({ defaultName: 'Explicit reviewed product', baseUom: 'PCS',
    isActive: true, internalCode: `ACT-${randomUUID()}`.toUpperCase(), manufacturerPartNumber: 'EXPLICIT-MPN',
    brand: '', manufacturer: '', category: '', description: 'Operator supplied',
    tracksSerial: false, tracksBatch: false });
  const companyFields = () => ({ legalName: 'Explicit Legal', displayName: 'Explicit Company',
    countryCode: 'IL', taxId: '000123', manager: '', city: '', roles: ['customer', 'supplier'], isActive: true });
  async function canonicalFixture(kind: 'product' | 'company', attached = false) {
    const f = await fixture(false, attached);
    const current = await run(() => reviews.getReview(f.thread.id, f.message.id, actor));
    await run(() => reviews.updateReview(f.thread.id, f.message.id, actor, {
      operationId: randomUUID(), command: 'proposal', action: 'create',
      expectedGeneration: 1, expectedSourceHash: f.command.expectedSourceHash, expectedRevision: current.revision,
      itemId: kind === 'product' ? f.items[0].id : null,
      expectedTargetRevision: 1, expectedSenderHash: senderMetadataHash(f.message.senderText),
      payload: kind === 'product'
        ? { kind, value: { name: 'Proposal only', sku: 'EVIDENCE-SKU', mpn: 'EVIDENCE-MPN', brand: null, description: null, unit: 'pcs' } }
        : { kind, value: { displayName: 'Proposal only', senderEmail: 'sender@example.invalid', senderDomain: 'example.invalid' } },
      reason: 'Operator explicitly proposed canon',
    }));
    const review = await run(() => prisma.emailExtractionReview.findFirstOrThrow({ where: { tenantId, id: f.review.id } }));
    const state = review.currentStateJson as any;
    const proposal = await run(() => prisma.emailExtractionEntityProposal.findFirstOrThrow({ where: { tenantId, reviewId: review.id, kind, status: 'proposed' } }));
    const command: any = { ...f.command, operationId: randomUUID(), kind: `${kind}.create`,
      expectedReviewRevision: review.revision, expectedCounterpartyRevision: state.counterparty.revision,
      items: kind === 'product' ? [{ originalItemId: f.items[0].id, expectedRevision: state.items[0].revision }] : [],
      proposal: { id: proposal.id, expectedRevision: proposal.revision },
      operatorInput: kind === 'product' ? productFields() : companyFields(),
      ...(kind === 'company' ? { expectedSenderHash: senderMetadataHash(f.message.senderText) } : {}) };
    return { ...f, canonicalCommand: command, proposal, exactReview: review };
  }
  async function appendFixture(attached = false) {
    const f = await fixture(false, attached);
    const target = await run(() => prisma.salesRfq.create({ data: { tenantId, rfqNo: `U3-${randomUUID()}`,
      status: 'sourcing', requesterCompanyId: f.company.id, requesterCompanyName: f.company.displayName,
      responsibleUserName: actor.displayName, receivedAt: new Date(), assignedPurchaserName: 'Keep purchaser',
      linkedQuotationsJson: [{ id: 'keep-quotation', quotationNo: 'KEEP', status: 'draft', currentRevisionNo: 1 }],
      lines: { create: { lineNo: 1, requestedText: 'Retained line', quantity: 7, uomCode: 'pcs' } } },
      include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] } } }));
    const cycle = await run(() => prisma.procDemandGroup.create({ data: { tenantId, label: 'Keep active cycle',
      sourceRfqId: target.id, sourceRfqIdsJson: [target.id], status: 'open' } }));
    const command: ExtractionActionPrepare = { ...f.command, kind: 'rfq.add', operatorInput: {}, target: {
      id: target.id, updatedAt: target.updatedAt.toISOString(), lineIds: target.lines.map(line => line.id), linesHash: digest(target.lines) } };
    return { ...f, target, cycle, command };
  }

  async function salesOrderFixture(withAttachment = false) {
    const f = await fixture(false, withAttachment);
    const salesOrderCommand: Extract<ExtractionActionPrepare, { kind: 'sales_order.create' }> = {
      ...f.command, kind: 'sales_order.create', operatorInput: {
        responsibleUserId: actor.id, currencyCode: 'EUR', sourceType: 'contract', sourceReference: `U5-${randomUUID()}`,
        sourceIssuedAt: '2026-10-23', promisedDate: '2026-11-01', paymentTerms: 'Net 30', incoterm: 'EXW', notes: 'Reviewed draft',
        approvalContext: { decision: 'approved', reason: 'Initial customer commitment A' },
        sellingPrices: f.command.items.map(item => ({ originalItemId: item.originalItemId, unitPrice: '100.25', reason: 'Customer selling price' })),
      },
    };
    return { ...f, salesOrderCommand };
  }
  async function appendSalesOrderCommand(f: Awaited<ReturnType<typeof salesOrderFixture>>, id: string) {
    const workspace = await run(() => salesOrders.getSalesOrderWorkspace(id));
    return { ...f.command, kind: 'sales_order.add' as const, operationId: randomUUID(), target: workspace.order.reviewedAppendTarget!,
      operatorInput: { currencyCode: 'EUR', sellingPrices: f.salesOrderCommand.operatorInput.sellingPrices,
        approvalContext: { decision: 'not_required' as const, reason: 'Separate delta decision B' } } };
  }
  async function supplierPriceFixture() {
    const f = await fixture();
    return run(async () => {
      await prisma.refCurrency.upsert({ where: { code: 'EUR' }, create: { code: 'EUR', name: 'Euro', symbol: '€' }, update: {} });
      await prisma.crmCompanyRole.create({ data: { companyId: f.company.id, roleType: 'supplier' } });
      const link = await prisma.catalogSupplierProductLink.create({ data: { productId: f.product.id, supplierCompanyId: f.company.id,
        lastKnownPrice: '9.123456', lastPriceCurrencyCode: 'EUR', notes: 'Preserve me', supplierProductCode: 'KEEP', moq: 4 } });
      const current = await reviews.getReview(f.thread.id, f.message.id, actor);
      await reviews.updateReview(f.thread.id, f.message.id, actor, { operationId: randomUUID(),
        expectedGeneration: 1, expectedSourceHash: f.command.expectedSourceHash, expectedRevision: current.revision,
        command: 'item', action: 'accept', itemId: f.items[0].id, expectedItemRevision: 1,
        facts: { quantity: null, unit: null, unitPrice: '12.123456', currencyCode: 'EUR' },
        productChoice: { kind: 'catalog', productId: f.product.id, selection: 'manual' }, reason: 'Supplier purchase price confirmed' });
      const review = await prisma.emailExtractionReview.findUniqueOrThrow({ where: { id: f.review.id } });
      const command: ExtractionActionPrepare = { ...f.command, kind: 'supplier_price.update', operationId: randomUUID(),
        expectedReviewRevision: review.revision, items: [{ originalItemId: f.items[0].id, expectedRevision: 2 }],
        target: { id: link.id, updatedAt: link.updatedAt.toISOString(), lastKnownPrice: '9.123456', currencyCode: 'EUR' },
        operatorInput: { priceRole: 'supplier_purchase', reason: 'Reviewed supplier price only' } };
      return { ...f, command, link };
    });
  }
  // Real authentication, source fences and native writes. The synthetic source
  // fixture mirrors the accepted PG suite; no provider or live data is used.
  const secret = `synthetic-actions-${randomUUID()}`;
  const oldSecret = process.env.AUTH_SESSION_SECRET;
  let app: INestApplication, auth: AuthService, pat: string, oauth: string;
  beforeAll(async () => {
    process.env.AUTH_SESSION_SECRET = secret;
    const context = new RequestContextService();
    const profile = new DeploymentProfileService({ DEPLOYMENT_PROFILE: 'single_company', NODE_ENV: 'test', SINGLE_COMPANY_TENANT_SLUG: 'actions-http', SINGLE_COMPANY_TENANT_NAME: 'Synthetic' });
    profile.selectTenant(tenantId);
    auth = new AuthService(prisma, audit, {} as never, tenant, {} as never, {} as never, undefined, profile);
    await run(() => auth.reloadFromDb());
    pat = (await run(() => auth.createApiToken(actor, { name: 'Synthetic actions HTTP' }, undefined, { source: 'session', actorUserId: (actor).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 }))).token;
    oauth = `tpl_mcp_at_${randomUUID()}`;
    await run(async () => {
      const clientId = `tpl_mcp_client_${randomUUID()}`;
      await prisma.mcpOAuthClient.create({ data: { clientId, clientName: 'Synthetic U8', redirectUris: ['http://127.0.0.1/callback'] } });
      await prisma.mcpOAuthGrant.create({ data: { clientId, tenantId, userId: actor.id,
        accessTokenHash: hashMcpOAuthSecret(oauth), refreshTokenHash: hashMcpOAuthSecret(randomUUID()), tokenPrefix: oauth.slice(0, 20),
        resource: mcpResourceUrl(), scope: 'mcp:tools', accessExpiresAt: new Date(Date.now() + 3600000), refreshExpiresAt: new Date(Date.now() + 86400000) } });
    });
    const module = await Test.createTestingModule({
      controllers: [PublicInboxController, AuthController],
      providers: [AuthGuard, PermissionsGuard,
        { provide: ClaimCodeService, useValue: {} },
        { provide: TurnstileService, useValue: {} },
        { provide: InboxService, useValue: {} },
        { provide: InboxOutcomeService, useValue: {} },
        { provide: InboxExtractionService, useValue: {} },
        { provide: InboxExtractionReviewService, useValue: reviews },
        { provide: AuthService, useValue: { authenticateBearerToken: auth.authenticateBearerToken.bind(auth) } },
        { provide: RequestContextService, useValue: context },
        { provide: InboxExtractionActionsService, useValue: actions }],
    }).compile();
    app = module.createNestApplication();
    app.use((_req: unknown, _res: unknown, next: () => void) =>
      tenant.run(tenantId, () => context.run({ requestId: randomUUID() }, next)));
    await app.listen(0, '127.0.0.1');
  });
  const url = (f: Fixture) => `/api/v1/inbox/${f.thread.id}/messages/${f.message.id}/extraction/actions`;
  const post = (f: Fixture, route: string, body: unknown, token = pat) =>
    request(app.getHttpServer()).post(`${url(f)}/${route}`).set('Authorization', `Bearer ${token}`).send(body).expect(response => { if (response.status < 300) inboxExtractionActionResponseSchema.parse(response.body); });
  const get = (f: Fixture, query: Record<string, unknown>, token = pat) =>
    request(app.getHttpServer()).get(url(f)).query(query).set('Authorization', `Bearer ${token}`).expect(response => { if (response.status < 300) inboxExtractionActionResponseSchema.parse(response.body); });
  const confirmation = (prepared: any) => ({ actionId: prepared.actionId, preparedHash: prepared.preparedHash,
    operationId: randomUUID(), confirmed: true });

  async function applyHttp(f: Fixture, command: unknown) {
    const p = await post(f, 'prepare', command).expect(201);
    const operation = confirmation(p.body);
    const applied = await post(f, 'confirm', operation).expect(201);
    expect(applied.body.status).toBe('applied');
    expect(inboxExtractionActionResponseSchema.safeParse({ ...applied.body, receipt: { ...applied.body.receipt, unauthorizedSecret: 'must-not-pass' } }).success).toBe(false);
    expect((await get(f, { operationId: operation.operationId }).expect(200)).body).toEqual(applied.body);
    return applied.body;
  }
  it.each(['product', 'company'] as const)('HTTP creates reviewed %s canon through the native writer', async kind => {
    const f = await canonicalFixture(kind);
    const applied = await applyHttp(f, f.canonicalCommand);
    const id = applied.receipt.canonical.id;
    const saved = await run(() => kind === 'product'
      ? prisma.catalogProduct.findFirst({ where: { tenantId, id } })
      : prisma.crmCompany.findFirst({ where: { tenantId, id } }));
    expect(saved?.id).toBe(id);
  });
  it('HTTP appends RFQ lines with retained native line IDs', async () => {
    const f = await appendFixture();
    const applied = await applyHttp(f, f.command);
    expect(applied.receipt.canonical.id).toBe(f.target.id);
    const rows = await run(() => prisma.salesRfqLine.findMany({ where: { rfqId: f.target.id } }));
    expect(rows).toHaveLength(3);
    expect(rows.some(row => row.id === f.target.lines[0].id)).toBe(true);
  });
  it('HTTP creates and appends a quotation using its exact native revision', async () => {
    const f = await quotationFixture();
    const created = await applyHttp(f, f.quotationCommand);
    const id = created.receipt.canonical.id;
    const current = await run(() => quotations.getQuotationWorkspace(id, actor));
    await applyHttp(f, { ...f.command, kind: 'quotation.add', operationId: randomUUID(),
      target: { id, revisionId: current.currentRevision.revisionId, revisionNo: current.currentRevision.revisionNo,
        baseSnapshotHash: current.currentRevisionSnapshotHash },
      operatorInput: { currencyCode: 'EUR', sellingPrices: f.quotationCommand.operatorInput.sellingPrices } });
    expect((await run(() => quotations.getQuotationWorkspace(id, actor))).currentRevision.lines).toHaveLength(4);
  });
  it('HTTP creates and appends a direct sales order with separate approval scopes', async () => {
    const f = await salesOrderFixture();
    const created = await applyHttp(f, f.salesOrderCommand);
    const id = created.receipt.canonical.id;
    const added = await applyHttp(f, await appendSalesOrderCommand(f, id));
    expect(added.receipt.canonical.id).toBe(id);
    expect(added.receipt.addedLineIds).toHaveLength(2);
    expect((await run(() => salesOrders.getSalesOrderWorkspace(id))).lines).toHaveLength(4);
  });
  it('HTTP updates supplier price and hides the receipt after current pricing access is removed', async () => {
    const f = await supplierPriceFixture();
    const applied = await applyHttp(f, f.command);
    expect((await run(() => prisma.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: f.link.id } }))).lastKnownPrice?.toString()).toBe('12.123456');
    await run(() => prisma.authRole.updateMany({ where: { tenantId, code: role },
      data: { permissionsJson: permissions.filter(p => p !== 'pricing.cost.read') } }));
    const hidden = (await get(f, { actionId: applied.actionId }).expect(200)).body;
    expect(hidden.status).toBe('withheld');
    expect(JSON.stringify(hidden)).not.toContain('12.123456');
    await post(f, 'prepare', { ...f.command, operationId: randomUUID() }).expect(403);
  });
  it('signed session prepares once; PAT confirms once and GET recovers the durable result without another POST', async () => {
    const f = await fixture();
    const before = await run(() => prisma.salesRfq.count({ where: { tenantId } }));
    const p = await post(f, 'prepare', f.command, signToken(actor, secret)).expect(201);
    expect(await run(() => prisma.salesRfq.count({ where: { tenantId } }))).toBe(before);
    expect((await get(f, { operationId: f.command.operationId }).expect(200)).body).toEqual(p.body);
    const command = confirmation(p.body);
    // Discard the real response, representing a client that did not retain its acknowledgement.
    await post(f, 'confirm', command).expect(201);
    const recovered = (await get(f, { operationId: command.operationId }).expect(200)).body;
    expect(recovered.status).toBe('applied');
    expect((await get(f, { actionId: p.body.actionId }, signToken(actor, secret)).expect(200)).body).toEqual(recovered);
    expect(await run(() => prisma.salesRfq.count({ where: { tenantId } }))).toBe(before + 1);
    expect((await post(f, 'confirm', command).expect(201)).body).toEqual(recovered);
    expect(await run(() => prisma.salesRfq.count({ where: { tenantId } }))).toBe(before + 1);
    await post(f, 'prepare', { ...f.command, operatorInput: { ...f.command.operatorInput, sourceNotes: 'changed' } }).expect(409).expect(response => { inboxExtractionActionErrorSchema.parse(response.body); });
  });
  it('denies anonymous, portal and foreign credentials before preparing', async () => {
    const f = await fixture();
    await request(app.getHttpServer()).post(`${url(f)}/prepare`).send(f.command).expect(401);
    const payload = Buffer.from(JSON.stringify({ type: 'portal', sub: actor.id, tenantId,
      exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const portal = `${payload}.${createHmac('sha256', `portal:${secret}`).update(payload).digest('base64url')}`;
    await post(f, 'prepare', f.command, portal).expect(401);
    await post(f, 'prepare', f.command, signToken({ ...actor, tenantId: otherTenant }, secret)).expect(401);
    expect(await run(() => prisma.emailExtractionAction.count({ where: { tenantId, reviewId: f.review.id } }))).toBe(0);
  });
  it('rejects missing/ambiguous/malformed selectors and edited confirm payloads without writing', async () => {
    const f = await fixture();
    for (const query of [{}, { actionId: randomUUID(), operationId: randomUUID() }, { operationId: 'bad' }, { actionId: randomUUID(), extra: 'x' }])
      await get(f, query).expect(400);
    await post(f, 'prepare', { ...f.command, operationId: undefined }).expect(400);
    const p = await post(f, 'prepare', f.command).expect(201);
    for (const body of [{ ...confirmation(p.body), confirmed: false }, { ...confirmation(p.body), operatorInput: {} }])
      await post(f, 'confirm', body).expect(400);
    expect((await get(f, { actionId: p.body.actionId }).expect(200)).body.status).toBe('prepared');
  });
  it('rechecks mailbox and current durable roles for writes and historical projections', async () => {
    const f = await fixture();
    const p = await post(f, 'prepare', f.command).expect(201);
    await run(() => prisma.authRole.updateMany({ where: { tenantId, code: role },
      data: { permissionsJson: permissions.filter(p => p !== 'rfq.write') } }));
    await post(f, 'confirm', confirmation(p.body)).expect(403);
    await run(() => prisma.authRole.updateMany({ where: { tenantId, code: role },
      data: { permissionsJson: permissions.filter(p => p !== 'companies.read') } }));
    const hidden = (await get(f, { actionId: p.body.actionId }).expect(200)).body;
    expect(hidden.status).toBe('withheld');
    expect(JSON.stringify(hidden)).not.toContain(f.company.id);
    await run(() => prisma.emailConnectorGrant.updateMany({ where: { id: f.grant.id, tenantId }, data: { isActive: false, canRead: false, canSend: false, canManage: false } }));
    const denied = await get(f, { operationId: randomUUID() });
    expect([403, 404]).toContain(denied.status);
  });
  async function mcp(name: string, args: Record<string, unknown>, loseAcknowledgement = false) {
    const baseUrl = await app.getUrl();
    return new Promise<{ result: { structuredContent?: any; isError?: boolean }; writes: number }>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', mcpScript], {
        cwd: path.resolve(__dirname, '../../../packages/mcp'), env: { ...process.env, TSX_DISABLE_CACHE: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('U8 SDK child timed out')); }, 25000);
      child.stdout.on('data', chunk => { stdout += chunk.toString(); });
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0) reject(new Error(`U8 SDK child failed (${code}): ${stderr}`));
        else { try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); } }
      });
      child.stdin.end(JSON.stringify({ baseUrl, token: oauth, name, arguments: args, loseAcknowledgement }));
    });
  }
  async function applySdk(f: Fixture, action: unknown) {
    const address = { threadId: f.thread.id, messageId: f.message.id };
    const p = await mcp('inbox_extraction_action_prepare', { ...address, confirmed: true, action });
    expect(p.result.isError).not.toBe(true); expect(p.writes).toBe(1);
    const prepared = p.result.structuredContent.result;
    inboxExtractionActionResponseSchema.parse(prepared);
    const confirmationCommand = confirmation(prepared);
    const applied = await mcp('inbox_extraction_action_confirm', { ...address, confirmation: confirmationCommand });
    expect(applied.result.isError).not.toBe(true); expect(applied.writes).toBe(1);
    const recovered = await mcp('inbox_extraction_action_get', { ...address, selector: { operationId: confirmationCommand.operationId } });
    expect(recovered.writes).toBe(0);
    expect(recovered.result.structuredContent.result).toEqual(applied.result.structuredContent.result);
    inboxExtractionActionResponseSchema.parse(applied.result.structuredContent.result);
    return applied.result.structuredContent.result;
  }
  it('actual SDK StreamableHTTP applies all nine kinds through native OAuth/API/PG', async () => {
    for (const kind of ['product', 'company'] as const) {
      const f = await canonicalFixture(kind); const result = await applySdk(f, f.canonicalCommand);
      const row = await run(() => kind === 'product' ? prisma.catalogProduct.findUnique({ where: { id: result.receipt.canonical.id } }) : prisma.crmCompany.findUnique({ where: { id: result.receipt.canonical.id } }));
      expect(row?.id).toBe(result.receipt.canonical.id);
    }
    const f = await fixture(); const rfq = await applySdk(f, f.command);
    expect(await run(() => prisma.salesRfq.count({ where: { tenantId, id: rfq.receipt.canonical.id } }))).toBe(1);
    const append = await appendFixture(); const appended = await applySdk(append, append.command);
    expect(appended.receipt.canonical.id).toBe(append.target.id);
    expect(await run(() => prisma.salesRfqLine.count({ where: { rfqId: append.target.id } }))).toBe(3);
    const q = await quotationFixture(); const quotation = await applySdk(q, q.quotationCommand);
    const qid = quotation.receipt.canonical.id, current = await run(() => quotations.getQuotationWorkspace(qid, actor));
    await applySdk(q, { ...q.command, kind: 'quotation.add', operationId: randomUUID(),
      target: { id: qid, revisionId: current.currentRevision.revisionId, revisionNo: current.currentRevision.revisionNo, baseSnapshotHash: current.currentRevisionSnapshotHash },
      operatorInput: { currencyCode: 'EUR', sellingPrices: q.quotationCommand.operatorInput.sellingPrices } });
    expect((await run(() => quotations.getQuotationWorkspace(qid, actor))).currentRevision.lines).toHaveLength(4);
    const so = await salesOrderFixture(); const order = await applySdk(so, so.salesOrderCommand);
    await applySdk(so, await appendSalesOrderCommand(so, order.receipt.canonical.id));
    expect((await run(() => salesOrders.getSalesOrderWorkspace(order.receipt.canonical.id))).lines).toHaveLength(4);
    const price = await supplierPriceFixture(); await applySdk(price, price.command);
    expect((await run(() => prisma.catalogSupplierProductLink.findUniqueOrThrow({ where: { id: price.link.id } }))).lastKnownPrice?.toString()).toBe('12.123456');
  }, 180000);
  it('SDK loses an actual committed acknowledgement, recovers with GET and never retries automatically', async () => {
    const f = await fixture(), address = { threadId: f.thread.id, messageId: f.message.id };
    const unknown = await mcp('inbox_extraction_action_get', { ...address, selector: { operationId: randomUUID() } });
    expect(unknown.result.structuredContent.result.status).toBe('not_observed');
    const prepared = (await post(f, 'prepare', f.command).expect(201)).body;
    const command = confirmation(prepared);
    const lost = await mcp('inbox_extraction_action_confirm', { ...address, confirmation: command }, true);
    expect(lost.writes).toBe(1); expect(lost.result.isError).toBe(true);
    expect(lost.result.structuredContent.command).toEqual(command);
    const recovered = await mcp('inbox_extraction_action_get', { ...address, selector: { operationId: command.operationId } });
    expect(recovered.writes).toBe(0); expect(recovered.result.structuredContent.result.status).toBe('applied');
    const replay = await mcp('inbox_extraction_action_confirm', { ...address, confirmation: command });
    expect(replay.result.structuredContent.result).toEqual(recovered.result.structuredContent.result);
    const denied = await mcp('inbox_extraction_action_confirm', { ...address, confirmation: { ...command, confirmed: false } });
    expect(denied.result.isError).toBe(true); expect(denied.writes).toBe(0);
    expect(await run(() => prisma.emailExtractionAction.count({ where: { tenantId, reviewId: f.review.id, committedAt: { not: null } } }))).toBe(1);
  });

});
