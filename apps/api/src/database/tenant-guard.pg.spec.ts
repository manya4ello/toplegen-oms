import { Test, TestingModule } from '@nestjs/testing';
import { CommonModule } from '../common/common.module';
import { TenantContextService } from '../common/tenant-context.service';
import { DatabaseModule } from './database.module';
import { PrismaService } from './prisma.service';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.TENANT_GUARD_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('global tenant guard PostgreSQL contract', () => {
  const original = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_AUTO_CONNECT: process.env.DATABASE_AUTO_CONNECT,
    TENANT_GUARD_GLOBAL: process.env.TENANT_GUARD_GLOBAL,
  };
  let module: TestingModule;
  let prisma: PrismaService;
  let tenantContext: TenantContextService;

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.TENANT_GUARD_GLOBAL = 'true';
    module = await Test.createTestingModule({
      imports: [CommonModule, DatabaseModule],
    }).compile();
    prisma = module.get(PrismaService);
    tenantContext = module.get(TenantContextService);
    await prisma.connectIfConfigured();
  });

  afterAll(async () => {
    await module?.close();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('routes a real model query through the tenant extension', async () => {
    const tenantId = 'tenant-guard-postgres-proof';
    const count = await tenantContext.run(
      tenantId,
      async () => await prisma.authUser.count(),
    );

    expect(count).toBe(0);
    expect(prisma.lastGuardInjection).toEqual({
      model: 'AuthUser',
      operation: 'count',
      tenantId,
    });
  });

  it('intercepts a real query on the extended client itself', async () => {
    const tenantId = 'tenant-guard-extension-proof';
    const count = await tenantContext.run(
      tenantId,
      async () => await prisma.$tenant.authUser.count(),
    );

    expect(count).toBe(0);
    expect(prisma.lastGuardInjection).toEqual({
      model: 'AuthUser',
      operation: 'count',
      tenantId,
    });
  });

  it('scopes review originals, revisions and proposals for two tenants, including create injection', async () => {
    const tenantIds = [randomUUID(), randomUUID()];
    const reviewIds: string[] = [];
    for (const tenantId of tenantIds) {
      const thread = await prisma.salesIntakeThread.create({
        data: { tenantId, sourceType: 'email', status: 'new' },
      });
      const message = await prisma.salesIntakeMessage.create({
        data: {
          threadId: thread.id,
          direction: 'incoming',
          bodyText: 'synthetic',
          receivedAt: new Date(),
        },
      });
      const job = await prisma.emailExtractionJob.create({
        data: {
          tenantId,
          threadId: thread.id,
          messageId: message.id,
          requestedByUserId: randomUUID(),
          sourceContentHash: 'a'.repeat(64),
          promptVersion: 'synthetic',
          inputCharCount: 9,
        },
      });
      await tenantContext.run(tenantId, async () => {
        const review = await prisma.emailExtractionReview.create({
          data: {
            jobId: job.id,
            generation: 0,
            sourceSchemaVersion: null,
            sourceContentHash: 'a'.repeat(64),
            originalSnapshotHash: 'b'.repeat(64),
            originalSnapshotJson: { items: [] },
            currentStateJson: { items: [] },
            completedAt: null,
          } as never,
        });
        reviewIds.push(review.id);
        expect(prisma.lastGuardInjection).toEqual({
          model: 'EmailExtractionReview',
          operation: 'create',
          tenantId,
        });
        await prisma.emailExtractionEntityProposal.create({
          data: {
            reviewId: review.id,
            kind: 'company',
            payloadJson: { displayName: 'Synthetic' },
          } as never,
        });
        expect(prisma.lastGuardInjection).toEqual({
          model: 'EmailExtractionEntityProposal',
          operation: 'create',
          tenantId,
        });
        await prisma.emailExtractionReviewRevision.create({
          data: {
            reviewId: review.id,
            revision: 1,
            operationId: randomUUID(),
            requestHash: 'c'.repeat(64),
            actorId: randomUUID(),
            actorPrincipalType: 'human',
            targetType: 'counterparty',
            beforeJson: Prisma.JsonNull,
            afterJson: { kind: 'unresolved' },
            changedCategoriesJson: ['counterparty'],
          } as never,
        });
        expect(prisma.lastGuardInjection).toEqual({
          model: 'EmailExtractionReviewRevision',
          operation: 'create',
          tenantId,
        });
      });
    }
    for (const [index, tenantId] of tenantIds.entries())
      await tenantContext.run(tenantId, async () => {
        const originals = await prisma.emailExtractionReview.findMany();
        expect(originals.map((row) => row.id)).toEqual([reviewIds[index]]);
        expect(prisma.lastGuardInjection).toEqual({
          model: 'EmailExtractionReview',
          operation: 'findMany',
          tenantId,
        });
        expect(await prisma.emailExtractionReviewRevision.count()).toBe(1);
        expect(prisma.lastGuardInjection).toEqual({
          model: 'EmailExtractionReviewRevision',
          operation: 'count',
          tenantId,
        });
        expect(await prisma.emailExtractionEntityProposal.count()).toBe(1);
        expect(prisma.lastGuardInjection).toEqual({
          model: 'EmailExtractionEntityProposal',
          operation: 'count',
          tenantId,
        });
        expect(
          await prisma.emailExtractionReview.findFirst({
            where: { id: reviewIds[1 - index] },
          }),
        ).toBeNull();
      });
    await prisma.emailExtractionJob.deleteMany({
      where: { tenantId: { in: tenantIds } },
    });
  });
});
