import {
  reviewStateSchema,
  type ExtractionReviewState,
} from './extraction/inbox-extraction-review.types';
import type {
  EmailExtractionReviewRevision,
  EmailExtractionEntityProposal,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { InboxExtractionReviewService } from './inbox-extraction-review.service';
import { buildExtractionReviewBaseline } from './extraction/inbox-extraction-review-snapshot';
import { senderMetadataHash } from './extraction/inbox-candidates-receipt';
import type { AuthUser } from '../auth/auth.types';

jest.mock('./extraction/inbox-extraction-source.service', () => ({
  INBOX_SOURCE_SCHEMA_VERSION: 2,
  InboxExtractionSourceService: class {},
}));
jest.mock('../attachments/attachments.service', () => ({
  AttachmentsService: class {},
}));
jest.mock('../email/email-connector-access.service', () => ({
  EmailConnectorAccessService: class {},
}));
jest.mock('../settings/email-extraction-settings.service', () => ({
  EmailExtractionSettingsService: class {},
}));

function harness(count = 4) {
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId: 'review-unit',
    login: 'review-unit',
    displayName: 'Review',
    roles: ['review-unit'],
    permissions: ['inbox.read', 'products.read', 'inbox.write'],
  };
  const ids = {
    jobId: randomUUID(),
    threadId: randomUUID(),
    messageId: randomUUID(),
  };
  const sourceHash = 'a'.repeat(64),
    bodyHash = 'b'.repeat(64);
  const matching = {
    schemaVersion: 1,
    matcherVersion: 'inbox-candidates-v1',
    policy: null,
    policyStatus: 'unavailable',
    sender: {
      schemaVersion: 1,
      senderHash: senderMetadataHash('sender@example.com'),
      status: 'not_evaluated',
      reason: 'companies_permission_required',
    },
    rerank: { status: 'not_requested', reason: null },
  };
  const sourceReceipt = {
    sourceSchemaVersion: 2,
    policyVersion: 'synthetic',
    sourceHash,
    generation: 1,
    bodyHash,
    descriptor: {
      hash: null,
      count: null,
      status: null,
      sealed: false,
      declaredTotalSize: null,
    },
    manifests: [],
    sourceCoverage: {
      status: 'unknown',
      declaredAttachmentCount: null,
      representedAttachmentCount: 0,
      unrepresentedAttachmentCount: null,
      sources: [],
    },
    outcome: 'ready',
    inputCharCount: 3,
    inputTruncated: false,
    matching,
  };
  const job = {
    id: ids.jobId,
    tenantId: actor.tenantId,
    threadId: ids.threadId,
    messageId: ids.messageId,
    status: 'completed',
    generation: 1,
    sourceContentHash: sourceHash,
    sourceSchemaVersion: 2,
    completedAt: new Date(),
    promptVersion: 'synthetic',
    inputCharCount: 3,
    inputTruncated: false,
    providerCode: 'synthetic',
    model: null,
    providerResponseId: null,
    inputTokenCount: null,
    outputTokenCount: null,
    sourceSnapshotJson: sourceReceipt,
    items: Array.from({ length: count }, (_, ordinal) => ({
      id: randomUUID(),
      tenantId: actor.tenantId,
      jobId: ids.jobId,
      ordinal,
      rawText: 'SKU',
      sku: 'SKU',
      mpn: null,
      brand: null,
      description: null,
      quantity: new Prisma.Decimal(2),
      unit: null,
      unitPrice: null,
      currencyCode: null,
      confidence: new Prisma.Decimal('0.8'),
      matchStatus: 'ambiguous',
      matchedProductId: null,
      sourceEvidenceJson: {
        sourceId: 'body',
        windowId: 'body:w0',
        quote: 'SKU',
        start: 0,
        end: 3,
        segments: [],
      },
      matchCandidatesJson: {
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
    })),
  };
  const baseline = buildExtractionReviewBaseline(job as never);
  let review = {
    id: randomUUID(),
    tenantId: actor.tenantId,
    jobId: job.id,
    generation: 1,
    sourceSchemaVersion: 2,
    sourceContentHash: sourceHash,
    revision: 0,
    completedAt: job.completedAt,
    ...baseline,
    currentStateJson: reviewStateSchema.parse(baseline.currentStateJson),
  };
  let revisions: EmailExtractionReviewRevision[] = [],
    proposals: EmailExtractionEntityProposal[] = [];
  let permissions = [...actor.permissions];
  let currentRoles = [...actor.roles];
  const snapshot = {
    ...ids,
    tenantId: actor.tenantId,
    sourceHash,
    bodyHash,
    sourceSchemaVersion: 2,
    manifests: [],
    message: { senderText: 'sender@example.com' },
  };
  const audit = {
    recordEventDurably: jest.fn(() => Promise.resolve({ id: randomUUID() })),
    rememberEvent: jest.fn(),
  };
  const sources = { captureSnapshot: jest.fn(() => Promise.resolve(snapshot)) };
  const access = { requireThreadCapability: jest.fn() };
  const tx = {
    $queryRaw: jest.fn((sql: TemplateStringsArray | Prisma.Sql) => {
      const text = 'raw' in sql ? sql.join('') : sql.sql;
      if (text.includes('FROM auth_users'))
        return Promise.resolve([
          {
            rolesJson: currentRoles,
            isActive: true,
            principalType: 'human',
            login: actor.login,
            portalCompanyId: null,
            portalRole: null,
          },
        ]);
      if (text.includes('FROM auth_roles'))
        return Promise.resolve([
          { code: actor.roles[0], permissionsJson: permissions },
        ]);
      if (text.includes('sales_intake_messages'))
        return Promise.resolve([{ id: ids.messageId }]);
      if (text.includes('FROM email_extraction_jobs'))
        return Promise.resolve([{ id: ids.jobId }]);
      if (text.includes('clock_timestamp'))
        return Promise.resolve([{ now: new Date() }]);
      return Promise.resolve([]);
    }),
    emailExtractionJob: { findFirst: jest.fn(() => Promise.resolve(job)) },
    emailExtractionReview: {
      findFirst: jest.fn(({ where }: { where: { generation?: number } }) =>
        Promise.resolve(
          where.generation !== undefined &&
            where.generation !== review.generation
            ? null
            : review,
        ),
      ),
      findMany: jest.fn(
        ({
          where,
          take,
        }: {
          where: { generation?: { lt: number } };
          take: number;
        }) =>
          Promise.resolve(
            [review]
              .filter(
                (r) =>
                  where.generation === undefined ||
                  r.generation < where.generation.lt,
              )
              .slice(0, take),
          ),
      ),
      updateMany: jest.fn(
        ({ data }: { data: { currentStateJson: ExtractionReviewState } }) => {
          review = {
            ...review,
            revision: review.revision + 1,
            currentStateJson: data.currentStateJson,
          };
          return Promise.resolve({ count: 1 });
        },
      ),
    },
    emailExtractionReviewRevision: {
      findFirst: jest.fn(({ where }: { where: { operationId: string } }) =>
        Promise.resolve(
          revisions.find((r) => r.operationId === where.operationId) ?? null,
        ),
      ),
      findMany: jest.fn(
        ({
          where,
          take,
        }: {
          where: { revision?: { lt: number } };
          take: number;
        }) =>
          Promise.resolve(
            revisions
              .filter(
                (r) =>
                  where.revision === undefined ||
                  r.revision < where.revision.lt,
              )
              .sort((a, b) => b.revision - a.revision)
              .slice(0, take),
          ),
      ),
      create: jest.fn(({ data }: { data: EmailExtractionReviewRevision }) => {
        revisions.push(data);
        return Promise.resolve(data);
      }),
    },
    emailExtractionEntityProposal: {
      findMany: jest.fn(() => Promise.resolve(proposals)),
      findFirst: jest.fn(
        ({ where }: { where: { id?: string; status?: string } }) =>
          Promise.resolve(
            proposals.find(
              (p) =>
                (!where.id || p.id === where.id) &&
                (!where.status || p.status === where.status),
            ) ?? null,
          ),
      ),
      create: jest.fn(({ data }: { data: EmailExtractionEntityProposal }) => {
        const value = { ...data, revision: 1, status: 'proposed' };
        proposals.push(value);
        return Promise.resolve(value);
      }),
      update: jest.fn(
        ({
          where,
          data,
        }: {
          where: { tenantId_id: { id: string } };
          data: Partial<EmailExtractionEntityProposal>;
        }) => {
          const index = proposals.findIndex(
            (p) => p.id === where.tenantId_id.id,
          );
          proposals[index] = {
            ...proposals[index]!,
            ...data,
            revision: proposals[index]!.revision + 1,
          };
          return Promise.resolve(proposals[index]);
        },
      ),
    },
    catalogProduct: { findFirst: jest.fn(() => Promise.resolve(null)) },
    crmCompany: {
      findFirst: jest
        .fn<
          Promise<{
            id: string;
            displayName: string;
            managerUserId: string;
          } | null>,
          [{ where: { managerUserId?: string } }]
        >()
        .mockResolvedValue(null),
    },
    crmContact: { findFirst: jest.fn(() => Promise.resolve(null)) },
    crmCompanyChannel: { findMany: jest.fn(() => Promise.resolve([])) },
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn(
      async (fn: (client: typeof tx) => Promise<unknown>) => {
        const old = structuredClone({ review, revisions, proposals });
        try {
          return await fn(tx);
        } catch (error) {
          ({ review, revisions, proposals } = old);
          throw error;
        }
      },
    ),
  };
  const attachments = {
    fenceInboundIntakeSources: jest.fn(),
    readVerifiedInboundIntakeSource: jest.fn(),
  };
  const service = new InboxExtractionReviewService(
    prisma as never,
    sources as never,
    access as never,
    attachments as never,
    audit as never,
    { getPolicy: jest.fn(() => Promise.resolve(null)) } as never,
  );
  const command = (ordinal = 0, extra: Record<string, unknown> = {}) =>
    Object.fromEntries(
      Object.entries({
        operationId: randomUUID(),
        expectedGeneration: 1,
        expectedSourceHash: sourceHash,
        expectedRevision: review.revision,
        command: 'item',
        itemId: job.items[ordinal]!.id,
        expectedItemRevision: review.currentStateJson.items[ordinal]!.revision,
        action: 'accept',
        productChoice: { kind: 'unresolved' },
        ...extra,
      }).filter(([, value]) => value !== undefined),
    );
  const update = (value: unknown, who = actor) =>
    service.updateReview(ids.threadId, ids.messageId, who, value);
  const read = (query = {}) =>
    service.getReview(ids.threadId, ids.messageId, actor, query);
  const readReady = async (query = {}) => {
    const result = await read(query);
    if (!('state' in result)) throw new Error('Expected a completed review');
    return result;
  };
  return {
    readReady,
    actor,
    ids,
    job,
    snapshot,
    audit,
    tx,
    prisma,
    service,
    command,
    update,
    read,
    attachments,
    sources,
    access,
    current: () => ({ review, revisions, proposals }),
    reseal: () =>
      Object.assign(review, buildExtractionReviewBaseline(job as never)),
    grantCompany: () => {
      actor.permissions.push('companies.read');
      permissions.push('companies.read');
    },
    setCurrentRoles: (roles: string[]) => {
      currentRoles = roles;
    },
    revoke: () => {
      permissions = permissions.filter((p) => p !== 'inbox.write');
    },
  };
}

describe('manual review service boundary (transaction adapter, not PostgreSQL proof)', () => {
  it('projects the retained snapshot hash used by action preparation, not the source hash', async () => {
    const h = harness();
    const result = await h.readReady();
    expect(result.originalSnapshotHash).toBe(
      h.current().review.originalSnapshotHash,
    );
    expect(result.originalSnapshotHash).not.toBe(result.sourceHash);
    expect(result).not.toHaveProperty('originalSnapshotJson');
    expect(result).not.toHaveProperty('currentStateJson');
  });
  it('pins a retained action source in its caller transaction without nesting or changing review', async () => {
    const h = harness();
    const before = structuredClone(h.current());
    const fence = await h.service.fenceActionSource(
      h.tx as never,
      h.ids.threadId,
      h.ids.messageId,
      h.actor,
      h.current().review.id,
      true,
    );
    await h.service.assertActionSourceCurrent(fence, {
      expectedGeneration: 1,
      expectedSourceHash: h.snapshot.sourceHash,
      expectedOriginalHash: h.current().review.originalSnapshotHash,
      expectedReviewRevision: 0,
    });
    expect(fence.tx).toBe(h.tx);
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.current()).toEqual(before);
    expect(h.access.requireThreadCapability).toHaveBeenCalledWith(
      expect.objectContaining({ id: h.actor.id }),
      h.ids.threadId,
      'manage',
      h.tx,
    );
    await expect(
      h.service.assertActionSourceCurrent(fence, {
        expectedGeneration: 2,
        expectedSourceHash: h.snapshot.sourceHash,
        expectedOriginalHash: h.current().review.originalSnapshotHash,
        expectedReviewRevision: 0,
      }),
    ).rejects.toThrow();
  });

  it('saves exact nullable corrections, latest quality and immutable originals', async () => {
    const h = harness();
    const original = structuredClone(h.current().review.originalSnapshotJson);
    await h.update(h.command(0));
    await h.update(
      h.command(1, {
        facts: {
          quantity: '3',
          description: null,
          unitPrice: '999999999999.123456',
        },
      }),
    );
    await h.update(
      h.command(2, {
        action: 'reject',
        reason: 'False mention',
        productChoice: undefined,
      }),
    );
    const result = await h.readReady();
    expect(result.quality).toMatchObject({
      extracted: 4,
      confirmed: 1,
      corrected: 1,
      rejected: 1,
      unreviewed: 1,
      reviewed: 3,
      coverage: 0.75,
      correctionRate: 1 / 3,
      factFieldCorrections: 1,
    });
    expect(h.current().review.originalSnapshotJson).toEqual(original);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(3);
    await h.update(
      h.command(1, {
        action: 'reopen',
        reason: 'Recheck',
        productChoice: undefined,
      }),
    );
    expect((await h.readReady()).quality).toMatchObject({
      reviewed: 2,
      corrected: 0,
      unreviewed: 2,
    });
  });
  it('returns null denominators for empty generations', async () => {
    const result = await harness(0).readReady();
    expect(result.quality).toMatchObject({
      extracted: 0,
      coverage: null,
      correctionRate: null,
    });
  });
  it('replays exactly once and reports absent operations without asserting rollback', async () => {
    const h = harness();
    const command = h.command();
    await h.update(command);
    const replay = await h.update(command);
    expect(replay.operation).toMatchObject({
      status: 'committed',
      generation: 1,
    });
    expect(h.current().revisions).toHaveLength(1);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    await expect(
      h.update({ ...command, facts: { quantity: '4' } }),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_REVIEW_OPERATION_REUSED' },
    });
    expect(
      (await h.read({ operationId: randomUUID() })).operation,
    ).toMatchObject({ status: 'not_observed' });
  });
  it.each(['aggregate', 'item', 'generation', 'source', 'foreign'])(
    'rejects %s mismatch before writes',
    async (fence) => {
      const h = harness();
      const changes: Record<string, unknown> =
        fence === 'aggregate'
          ? { expectedRevision: 1 }
          : fence === 'item'
            ? { expectedItemRevision: 1 }
            : fence === 'generation'
              ? { expectedGeneration: 2 }
              : fence === 'source'
                ? { expectedSourceHash: 'c'.repeat(64) }
                : { itemId: randomUUID() };
      await expect(h.update(h.command(0, changes))).rejects.toBeInstanceOf(
        HttpException,
      );
      expect(h.current().revisions).toHaveLength(0);
      expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
    },
  );
  it('rechecks current role permissions and denies portal/service callers', async () => {
    const h = harness();
    h.revoke();
    await expect(h.update(h.command())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      h.update(h.command(), { ...h.actor, portalRole: 'buyer' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(h.current().review.revision).toBe(0);
  });
  it('keeps company sections and history absent for product-only actors', async () => {
    const h = harness();
    const state = h.current().review.currentStateJson;
    state.counterparty.revision = 7;
    const result = await h.readReady();
    expect(result.state?.counterparty).toMatchObject({ status: 'withheld' });
    expect(result.counterpartyRevision).toBe(7);
    expect(result.state?.counterparty).not.toHaveProperty('choice');
    expect(result.state?.counterparty).not.toHaveProperty('revision');
    expect(h.actor.permissions).not.toContain('companies.read');
    expect(result.quality).not.toHaveProperty('counterpartyInterventions');
  });
  it('rolls state/revision/proposal back when durable audit fails and retains recovery UUID', async () => {
    const h = harness();
    const command = h.command();
    h.audit.recordEventDurably.mockRejectedValueOnce(
      new Error('synthetic audit failure'),
    );
    await expect(h.update(command)).rejects.toMatchObject({
      response: {
        code: 'EMAIL_REVIEW_PERSISTENCE_UNAVAILABLE',
        operationId: command.operationId,
        acknowledgement: 'unknown',
      },
    });
    expect(h.current().review.revision).toBe(0);
    expect(h.current().revisions).toHaveLength(0);
    expect(h.audit.rememberEvent).not.toHaveBeenCalled();
  });
  it('fails closed when persistence is unavailable', async () => {
    const h = harness();
    h.prisma.connectionEnabled = false;
    await expect(h.read()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('retains stable product proposal IDs through edit/withdraw/re-propose', async () => {
    const h = harness();
    const payload = {
      kind: 'product',
      value: {
        name: 'New SKU',
        sku: null,
        mpn: null,
        brand: null,
        description: null,
        unit: null,
      },
    };
    const base = () => ({
      operationId: randomUUID(),
      expectedGeneration: 1,
      expectedSourceHash: h.snapshot.sourceHash,
      expectedRevision: h.current().review.revision,
      command: 'proposal',
      expectedTargetRevision:
        h.current().review.currentStateJson.items[0]!.revision,
    });
    await h.update({
      ...base(),
      action: 'create',
      itemId: h.job.items[0]!.id,
      payload,
    });
    const proposal = h.current().proposals[0]!;
    await h.update({
      ...base(),
      action: 'edit',
      proposalId: proposal.id,
      expectedProposalRevision: 1,
      payload: { ...payload, value: { ...payload.value, name: 'Revised' } },
    });
    await h.update({
      ...base(),
      action: 'withdraw',
      proposalId: proposal.id,
      expectedProposalRevision: 2,
      reason: 'Duplicate',
    });
    await h.update({
      ...base(),
      action: 'create',
      itemId: h.job.items[0]!.id,
      payload,
    });
    expect(h.current().proposals.map((p) => p.id)).toEqual([
      proposal.id,
      expect.any(String),
    ]);
    expect(h.current().proposals[1]!.id).not.toBe(proposal.id);
    expect(h.current().proposals[0]).toMatchObject({
      revision: 3,
      status: 'withdrawn',
    });
  });
  const payloadFor = (kind: 'product' | 'company') =>
    kind === 'product'
      ? {
          kind,
          value: {
            name: 'Proposed',
            sku: null,
            mpn: null,
            brand: null,
            description: null,
            unit: null,
          },
        }
      : {
          kind,
          value: {
            displayName: 'Proposed',
            senderEmail: null,
            senderDomain: null,
          },
        };
  const proposalCommand = (
    h: ReturnType<typeof harness>,
    kind: 'product' | 'company',
    extra: Record<string, unknown>,
  ) => ({
    operationId: randomUUID(),
    expectedGeneration: 1,
    expectedSourceHash: h.snapshot.sourceHash,
    expectedRevision: h.current().review.revision,
    command: 'proposal',
    expectedTargetRevision:
      kind === 'product'
        ? h.current().review.currentStateJson.items[0]!.revision
        : h.current().review.currentStateJson.counterparty.revision,
    ...(kind === 'company'
      ? { expectedSenderHash: senderMetadataHash('sender@example.com') }
      : {}),
    ...extra,
  });
  const uniqueSender = (
    h: ReturnType<typeof harness>,
    companyId = randomUUID(),
  ) => {
    Object.assign(h.job.sourceSnapshotJson.matching, {
      sender: {
        schemaVersion: 1,
        senderHash: senderMetadataHash('sender@example.com'),
        status: 'matched',
        reason: null,
        method: 'exact',
        truncated: false,
        retrievedRows: 1,
        candidates: [
          {
            companyId,
            companyDisplayName: 'Saved sender',
            contactId: null,
            contactName: null,
            email: 'sender@example.com',
            matchedBy: ['company_email'],
          },
        ],
      },
    });
    h.reseal();
  };
  it('requires a reason before a company proposal overrides a unique saved sender', async () => {
    const h = harness();
    h.grantCompany();
    uniqueSender(h);
    await expect(
      h.update(
        proposalCommand(h, 'company', {
          action: 'create',
          itemId: null,
          payload: payloadFor('company'),
        }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_REVIEW_REASON_REQUIRED' },
    });
    expect(h.current().proposals).toHaveLength(0);
    expect(h.current().revisions).toHaveLength(0);
    expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
  });
  it.each(['product', 'company'] as const)(
    'retains %s proposal rationale in target, immutable history and replay receipt',
    async (kind) => {
      const h = harness();
      if (kind === 'company') h.grantCompany();
      const reason = 'Explicit replacement rationale';
      const cmd = proposalCommand(h, kind, {
        action: 'create',
        itemId: kind === 'product' ? h.job.items[0]!.id : null,
        payload: payloadFor(kind),
        reason,
      });
      await h.update(cmd);
      const target =
        kind === 'product'
          ? h.current().review.currentStateJson.items[0]!
          : h.current().review.currentStateJson.counterparty;
      expect(target.reason).toBe(reason);
      const result = await h.readReady({ operationId: cmd.operationId });
      expect(result.history?.[0]).toMatchObject({ after: { reason } });
      expect(result.operation).toMatchObject({
        status: 'committed',
        receipt: { after: { reason } },
      });
      expect((await h.update(cmd)).operation).toMatchObject({
        receipt: { after: { reason } },
      });
    },
  );
  it.each([
    ['product', 'edit'],
    ['product', 'withdraw'],
    ['company', 'edit'],
    ['company', 'withdraw'],
  ] as const)(
    'preserves an independent %s selection when an obsolete proposal is %s',
    async (kind, action) => {
      const h = harness();
      const canonicalId = randomUUID();
      if (kind === 'company') {
        h.grantCompany();
        uniqueSender(h, canonicalId);
      } else {
        h.job.items[0]!.matchStatus = 'matched';
        h.job.items[0]!.matchedProductId = canonicalId as never;
        h.reseal();
      }
      h.tx.catalogProduct.findFirst.mockResolvedValue({
        id: canonicalId,
        defaultName: 'Canonical',
        internalCode: null,
      } as never);
      h.tx.crmCompany.findFirst.mockResolvedValue({
        id: canonicalId,
        displayName: 'Canonical',
      } as never);
      await h.update(
        proposalCommand(h, kind, {
          action: 'create',
          itemId: kind === 'product' ? h.job.items[0]!.id : null,
          payload: payloadFor(kind),
          reason: 'Initial proposal rationale',
        }),
      );
      const proposalId = h.current().proposals[0]!.id;
      const choice =
        kind === 'product'
          ? { kind: 'catalog', productId: canonicalId, selection: 'manual' }
          : {
              kind: 'company',
              companyId: canonicalId,
              contactId: null,
              selection: 'manual',
            };
      if (kind === 'product')
        await h.update(
          h.command(0, { productChoice: choice, reason: 'Independent choice' }),
        );
      else
        await h.update({
          operationId: randomUUID(),
          expectedGeneration: 1,
          expectedSourceHash: h.snapshot.sourceHash,
          expectedRevision: h.current().review.revision,
          command: 'counterparty',
          expectedCounterpartyRevision:
            h.current().review.currentStateJson.counterparty.revision,
          expectedSenderHash: senderMetadataHash('sender@example.com'),
          choice,
          reason: 'Independent choice',
        });
      await h.update(
        proposalCommand(h, kind, {
          action,
          proposalId,
          expectedProposalRevision: 1,
          ...(action === 'edit'
            ? { payload: payloadFor(kind) }
            : { reason: 'Retire obsolete proposal' }),
        }),
      );
      const target =
        kind === 'product'
          ? h.current().review.currentStateJson.items[0]!
          : h.current().review.currentStateJson.counterparty;
      expect(
        'productChoice' in target ? target.productChoice : target.choice,
      ).toEqual(choice);
      expect(target.reason).toBe('Independent choice');
    },
  );
  it.each(['processing', 'failed', 'legacy-ineligible'])(
    'discovers retained generations while current result is %s',
    async (status) => {
      const h = harness();
      h.job.generation = 4;
      h.job.status = status === 'legacy-ineligible' ? 'completed' : status;
      if (status === 'legacy-ineligible')
        h.job.sourceContentHash = 'e'.repeat(64);
      h.tx.emailExtractionReview.findMany.mockImplementation(
        ({ where, take }) =>
          Promise.resolve(
            [3, 2, 1]
              .filter(
                (g) =>
                  where.generation === undefined || g < where.generation.lt,
              )
              .slice(0, take)
              .map((generation) => ({ ...h.current().review, generation })),
          ),
      );
      const first = await h.read({ limit: '1' });
      expect(first.generations).toEqual([
        expect.objectContaining({ generation: 3, historical: true }),
      ]);
      expect(first.nextGenerationCursor).toBe(3);
      const next = await h.read({ limit: '1', beforeGeneration: '3' });
      expect(next.generations).toEqual([
        expect.objectContaining({ generation: 2 }),
      ]);
      expect(next.nextGenerationCursor).toBe(2);
      expect(h.tx.emailExtractionReview.updateMany).not.toHaveBeenCalled();
      expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
    },
  );
  it('recovers a committed retained-generation operation when current generation failed without baseline', async () => {
    const h = harness();
    const cmd = h.command();
    await h.update(cmd);
    h.job.generation = 2;
    h.job.status = 'failed';
    const result = await h.read({ operationId: cmd.operationId });
    expect(result.operation).toMatchObject({
      status: 'committed',
      generation: 1,
      historical: true,
      receipt: { operationId: cmd.operationId },
    });
    expect(result.generations).toEqual([
      expect.objectContaining({ generation: 1 }),
    ]);
    expect(h.current().revisions).toHaveLength(1);
    expect(h.audit.recordEventDurably).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['role', 'unresolved'],
    ['role', 'create'],
    ['role', 'edit'],
    ['role', 'withdraw'],
    ['manager', 'unresolved'],
    ['manager', 'create'],
    ['manager', 'edit'],
    ['manager', 'withdraw'],
  ] as const)(
    'denies prepared company %s/%s mutation of a now-hidden current choice but permits product edits',
    async (revocation, action) => {
      const h = harness();
      h.grantCompany();
      const company = {
        id: randomUUID(),
        displayName: 'HIDDEN-CURRENT-COMPANY',
        managerUserId: revocation === 'manager' ? h.actor.id : randomUUID(),
      };
      if (revocation === 'manager')
        h.setCurrentRoles([...h.actor.roles, 'sales_manager']);
      h.tx.crmCompany.findFirst.mockImplementation(
        ({ where }: { where: { managerUserId?: string } }) =>
          Promise.resolve(
            where.managerUserId && where.managerUserId !== company.managerUserId
              ? null
              : (company as never),
          ),
      );
      if (action === 'edit' || action === 'withdraw')
        await h.update(
          proposalCommand(h, 'company', {
            action: 'create',
            itemId: null,
            payload: payloadFor('company'),
            reason: 'Prior proposal',
          }),
        );
      await h.update({
        operationId: randomUUID(),
        expectedGeneration: 1,
        expectedSourceHash: h.snapshot.sourceHash,
        expectedRevision: h.current().review.revision,
        command: 'counterparty',
        expectedCounterpartyRevision:
          h.current().review.currentStateJson.counterparty.revision,
        expectedSenderHash: senderMetadataHash('sender@example.com'),
        choice: {
          kind: 'company',
          companyId: company.id,
          contactId: null,
          selection: 'manual',
        },
        reason: 'HIDDEN-CURRENT-NOTE',
      });
      const cmd =
        action === 'unresolved'
          ? {
              operationId: randomUUID(),
              expectedGeneration: 1,
              expectedSourceHash: h.snapshot.sourceHash,
              expectedRevision: h.current().review.revision,
              command: 'counterparty',
              expectedCounterpartyRevision:
                h.current().review.currentStateJson.counterparty.revision,
              expectedSenderHash: senderMetadataHash('sender@example.com'),
              choice: { kind: 'unresolved' },
            }
          : proposalCommand(h, 'company', {
              action,
              ...(action === 'create'
                ? { itemId: null, payload: payloadFor('company') }
                : {
                    proposalId: h.current().proposals[0]!.id,
                    expectedProposalRevision: 1,
                    ...(action === 'edit'
                      ? { payload: payloadFor('company') }
                      : { reason: 'Withdraw prior proposal' }),
                  }),
            });
      const before = structuredClone(h.current());
      if (revocation === 'role')
        h.setCurrentRoles([...h.actor.roles, 'sales_manager']);
      else company.managerUserId = randomUUID();
      expect((await h.readReady()).state.counterparty).toMatchObject({
        status: 'withheld',
      });
      const failure = await h.update(cmd).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(HttpException);
      if (!(failure instanceof HttpException))
        throw new Error('Expected a rejected HTTP operation');
      expect([403, 404]).toContain(failure.getStatus());
      expect(JSON.stringify(failure.getResponse())).not.toContain(company.id);
      expect(JSON.stringify(failure.getResponse())).not.toContain(
        company.displayName,
      );
      expect(h.current()).toEqual(before);
      await h.update(h.command(0, { facts: { quantity: '3' } }));
      expect(h.current().review.currentStateJson.counterparty).toEqual(
        before.review.currentStateJson.counterparty,
      );
    },
  );
});
